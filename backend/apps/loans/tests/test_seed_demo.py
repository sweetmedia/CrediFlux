"""La siembra del demo cuadra: pagos, cuotas y saldos salen de los servicios reales."""
import io
from datetime import date
from decimal import Decimal

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from apps.audit.models import AuditLog
from apps.loans.management.commands.seed_demo_data import DEMO_CUSTOMERS, DEMO_LOANS
from apps.loans.models import Customer, Loan, LoanPayment
from apps.loans.models_contracts import Contract
from apps.loans.services.payment_allocation import PoliticaReparto, atajos, open_installments
from apps.tenants.models import Tenant
from apps.tenants.timezones import use_tenant_timezone

# Préstamos de muestra que se desembolsan y cuántos pagos lleva la cartera sembrada.
PAGOS_SEMBRADOS = 28

CERO = Decimal('0.00')


@pytest.fixture
def media_tmp(settings, tmp_path):
    settings.MEDIA_ROOT = tmp_path
    return tmp_path


def _sembrar(**kwargs):
    call_command('seed_demo_data', stdout=io.StringIO(), **kwargs)


def assert_cuadra():
    """Las reglas de un demo coherente, préstamo por préstamo."""
    for loan in Loan.objects.all():
        pagos = list(loan.payments.filter(status='completed'))
        cuotas = list(loan.payment_schedules.all())
        etiqueta = f'{loan.loan_number} ({loan.status})'

        # Lo pagado del préstamo es la suma de sus pagos.
        assert loan.total_paid.amount == sum((p.amount.amount for p in pagos), CERO), etiqueta

        # Cada pago se reparte entero en capital + interés + mora.
        for p in pagos:
            partes = p.principal_paid.amount + p.interest_paid.amount + p.late_fee_paid.amount
            assert partes == p.amount.amount, f'{etiqueta} pago {p.payment_number}'

        # Lo aplicado a las cuotas es exactamente lo pagado (sin la mora): ninguna cuota pagada
        # sin un pago que la cubra.
        aplicado = sum((c.paid_amount.amount for c in cuotas), CERO)
        sin_mora = sum((p.amount.amount - p.late_fee_paid.amount for p in pagos), CERO)
        assert aplicado == sin_mora, etiqueta
        for c in cuotas:
            if c.status == 'paid':
                assert c.paid_amount.amount >= c.total_amount.amount, f'{etiqueta} cuota {c.installment_number}'
                assert c.paid_date is not None
                assert any(p.payment_date <= c.paid_date for p in pagos), f'{etiqueta} cuota {c.installment_number}'

        # El saldo es lo que falta del cronograma.
        if cuotas:
            falta = sum((max(c.total_amount.amount - c.paid_amount.amount, CERO) for c in cuotas), CERO)
            assert loan.outstanding_balance.amount == falta, etiqueta

        if loan.status == 'paid':
            assert loan.outstanding_balance.amount == CERO, etiqueta
            assert cuotas and all(c.status == 'paid' for c in cuotas), etiqueta

        # Sin desembolso no hay cuotas ni pagos; con desembolso, cuotas y fecha.
        if loan.status in ('pending', 'approved', 'rejected'):
            assert not cuotas and not pagos, etiqueta
        else:
            assert cuotas and loan.disbursement_date, etiqueta
            assert all(p.payment_date >= loan.disbursement_date for p in pagos), etiqueta

        # Sin contrato no hay préstamo.
        assert Contract.objects.filter(loan=loan).exists(), etiqueta


@pytest.mark.django_db
def test_seed_demo_cuadra(tenant_schema, admin_user, media_tmp):
    _sembrar()

    assert Customer.objects.count() == len(DEMO_CUSTOMERS)
    # El país viaja como código ISO, igual que el formulario.
    assert set(Customer.objects.values_list('country', flat=True)) == {'DO'}
    assert Loan.objects.count() == len(DEMO_LOANS)
    assert LoanPayment.objects.filter(status='completed').count() == PAGOS_SEMBRADOS
    estados = set(Loan.objects.values_list('status', flat=True))
    assert {'pending', 'approved', 'active', 'paid'} <= estados
    assert LoanPayment.objects.filter(status='completed').exists()
    # Hay al menos un préstamo con cuotas vencidas (la mora del demo) y uno al día.
    assert Loan.objects.filter(status='active', payment_schedules__status='overdue').exists()
    assert Loan.objects.filter(status='active').exclude(payment_schedules__status='overdue').exists()

    assert_cuadra()


@pytest.mark.django_db
def test_seed_demo_no_duplica_y_reset_vuelve_a_sembrar(tenant_schema, admin_user, media_tmp):
    _sembrar()
    prestamos = Loan.objects.count()
    _sembrar()
    assert Loan.objects.count() == prestamos

    _sembrar(reset=True, no_input=True, no_es_produccion=True)  # el tenant de pruebas no es «demo»
    assert Loan.objects.count() == prestamos
    assert_cuadra()


@pytest.mark.django_db
def test_reset_fuera_del_demo_se_niega_sin_borrar(tenant_schema, admin_user, media_tmp):
    _sembrar()
    antes = (Customer.objects.count(), Loan.objects.count(), LoanPayment.objects.count())
    assert tenant_schema.schema_name != 'demo'
    with pytest.raises(CommandError, match='sólo se permite en el tenant «demo»'):
        _sembrar(reset=True, no_input=True)
    assert (Customer.objects.count(), Loan.objects.count(), LoanPayment.objects.count()) == antes


@pytest.mark.django_db
def test_bitacora_de_la_siembra_lleva_al_dueno(tenant_schema, admin_user, media_tmp):
    previas = set(AuditLog.objects.values_list('pk', flat=True))
    _sembrar()
    filas = AuditLog.objects.filter(tenant=tenant_schema).exclude(pk__in=previas)
    assert filas.exists()
    assert not filas.filter(user__isnull=True).exists()
    assert set(filas.values_list('user_id', flat=True)) == {admin_user.pk}


@pytest.mark.django_db
def test_seed_demo_pagos_con_lineas(tenant_schema, admin_user, media_tmp):
    """Todo pago del demo pasa por el reparto: tiene líneas y suman su monto (sin backfill)."""
    _sembrar()
    pagos = LoanPayment.objects.filter(status='completed')
    assert pagos.count() == PAGOS_SEMBRADOS
    for p in pagos:
        lineas = list(p.allocations.all())
        assert lineas, p.payment_number
        total = sum(
            (ln.late_fee_paid.amount + ln.interest_paid.amount + ln.principal_paid.amount for ln in lineas),
            CERO,
        )
        assert total == p.amount.amount, p.payment_number


@pytest.mark.django_db
def test_seed_demo_prestamo_en_mora_como_el_prototipo(tenant_schema, admin_user, media_tmp):
    """El préstamo de «Registrar pago»: 45,000 flat 3 %, cuotas 1–2 pagadas, 3–4 vencidas con
    mora de 500 → al día 11,200, cuota más vieja 5,600, saldar 46,600
    (42,550 + el interés de 6–8 por el mínimo de 6 cuotas al saldar)."""
    _sembrar(no_es_produccion=True)  # el tenant de pruebas no es «demo»

    tenant = Tenant.objects.get(pk=tenant_schema.pk)
    assert (tenant.late_fee_type, tenant.late_fee_frequency, tenant.grace_period_days) == ('fixed', 'one_time', 5)
    assert tenant.late_fee_fixed_amount.amount == Decimal('500.00')

    loan = Loan.objects.get(customer__email='carlos.diaz@demo.com')
    assert loan.status == 'active'
    cuotas = list(loan.payment_schedules.order_by('installment_number'))
    assert len(cuotas) == 12
    assert {(c.principal_amount.amount, c.interest_amount.amount) for c in cuotas} == {
        (Decimal('3750.00'), Decimal('1350.00'))
    }
    assert [c.status for c in cuotas[:4]] == ['paid', 'paid', 'overdue', 'overdue']

    with use_tenant_timezone(tenant):
        abiertas = open_installments(loan, timezone.localdate())
    assert [c.numero for c in abiertas if c.vencida] == [3, 4]
    assert [c.mora for c in abiertas if c.vencida] == [Decimal('500.00')] * 2
    assert atajos(abiertas, PoliticaReparto.de_tenant(tenant)) == {
        'al_dia': Decimal('11200.00'),
        'cuota_mas_vieja': Decimal('5600.00'),
        'saldar': Decimal('46600.00'),  # 42,550 + interés de 6–8 (mínimo de 6 cuotas al saldar)
    }
    assert_cuadra()


@pytest.mark.django_db
def test_seed_demo_no_toca_la_mora_de_otra_financiera(tenant_schema, admin_user, media_tmp):
    """Sin --no-es-produccion (y fuera del demo) la política de mora de la financiera no cambia."""
    antes = Tenant.objects.values_list('late_fee_type', 'late_fee_frequency', 'grace_period_days').get(
        pk=tenant_schema.pk
    )
    _sembrar()
    despues = Tenant.objects.values_list('late_fee_type', 'late_fee_frequency', 'grace_period_days').get(
        pk=tenant_schema.pk
    )
    assert despues == antes


@pytest.mark.django_db
def test_seed_demo_dashboard_con_datos(tenant_schema, auth_client, media_tmp):
    """Con el demo sembrado, los dos dashboards tienen qué mostrar: cola de gestiones, PAR30,
    promesas de hoy y rotas de ayer, mora sin gestión, una solicitud y seis meses cobrados."""
    _sembrar(no_es_produccion=True)

    gerencia = auth_client.get('/api/loans/dashboard/manager/')
    assert gerencia.status_code == 200, gerencia.data
    g = gerencia.json()
    assert Decimal(g['par']['30']['pct']) > 0
    assert g['solicitudes']['cantidad'] >= 1
    assert g['mora_sin_gestion']['cantidad'] >= 1
    assert g['promesas'] == {'hoy': 2, 'rotas_ayer': 1}
    # Los seis meses anteriores al actual tienen cobros (el gráfico tiene barras).
    meses = g['programado_vs_cobrado']
    assert len(meses) == 12 and meses[-1]['parcial']
    assert all(Decimal(m['cobrado']) > 0 for m in meses[-7:-1]), [m['cobrado'] for m in meses]

    cobranza = auth_client.get('/api/loans/dashboard/collections/')
    assert cobranza.status_code == 200, cobranza.data
    c = cobranza.json()
    assert c['cola']['total'] > 0 and c['cola']['filas']
    motivos = [f['motivo'] for f in c['cola']['filas']]
    assert motivos[:2] == ['Promesa vence hoy'] * 2
    assert 'Promesa rota ayer' in motivos
    # Una cuota mensual vence hoy; del 29 al 31 puede haber caído en el último día de un mes corto.
    hoy = date.fromisoformat(c['periodo']['inicio'])
    assert ('Cuota de hoy' in motivos and c['cuotas_hoy']['cuotas'] >= 1) or hoy.day > 28
    assert c['alertas']['promesas_hoy']['cantidad'] == 2
    assert c['alertas']['rotas_ayer']['cantidad'] == 1
    assert c['alertas']['sin_gestion']['cantidad'] >= 1
    assert c['alertas']['escalados']['cantidad'] >= 1

    # Gestiones con resultados variados, hechas por un usuario de la financiera.
    from apps.loans.models import CollectionContact
    gestiones = CollectionContact.objects.all()
    assert len(set(gestiones.values_list('outcome', flat=True))) >= 4
    assert not gestiones.filter(contacted_by__isnull=True).exists()
    assert set(gestiones.values_list('contacted_by__tenant', flat=True)) == {tenant_schema.pk}


@pytest.mark.django_db
def test_seed_demo_equipo_cobrador_y_rol_propio(tenant_schema, admin_user, media_tmp):
    """El demo trae un cobrador (3 préstamos en mora a su nombre, 1 sin cobrador) y un rol propio;
    una financiera real no recibe nada de eso."""
    from apps.users.models import Role, User

    _sembrar()  # sin --no-es-produccion y fuera de «demo»: nada de equipo de muestra
    assert not User.objects.filter(email='cobrador@demo.com').exists()
    assert not Role.objects.filter(tenant=tenant_schema, key='supervisor-de-zona').exists()

    _sembrar(reset=True, no_input=True, no_es_produccion=True)
    cobrador = User.objects.get(email='cobrador@demo.com')
    assert (cobrador.tenant_id, cobrador.role, cobrador.is_active) == (tenant_schema.pk, 'collector', True)
    assert cobrador.has_usable_password()  # aleatoria, no se imprime
    rol = Role.objects.get(tenant=tenant_schema, key='supervisor-de-zona')
    assert rol.name == 'Supervisor de zona' and not rol.is_system and rol.permissions

    en_mora = Loan.objects.filter(status='active', payment_schedules__status='overdue').distinct()
    assert en_mora.count() == 4
    assert en_mora.filter(collector=cobrador).count() == 3
    assert list(en_mora.filter(collector__isnull=True).values_list('customer__email', flat=True)) == [
        'francisca.espinal@demo.com'
    ]

    # Otra siembra no duplica ni al usuario ni al rol.
    _sembrar(reset=True, no_input=True, no_es_produccion=True)
    assert User.objects.filter(email='cobrador@demo.com').count() == 1
    assert Role.objects.filter(tenant=tenant_schema, key='supervisor-de-zona').count() == 1
    assert Loan.objects.filter(collector=cobrador).count() == 3
