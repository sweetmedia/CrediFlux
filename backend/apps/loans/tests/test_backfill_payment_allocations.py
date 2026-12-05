"""F3b-1 · Task 4: respaldo de pagos viejos (sin líneas) con su reparto."""
from datetime import timedelta
from decimal import Decimal
from io import StringIO

import pytest
from dateutil.relativedelta import relativedelta
from django.core.management import call_command
from django.utils import timezone
from moneyed import Money

D = Decimal


@pytest.fixture
def prestamo(loan_factory):
    from apps.loans.views import LoanViewSet

    hoy = timezone.localdate()
    primera = hoy - relativedelta(months=3) - timedelta(days=10)
    loan = loan_factory(
        principal_amount=Money(D('45000.00'), 'DOP'),
        interest_rate=D('3.00'),
        interest_type='flat',
        term_months=12,
        disbursement_date=primera - relativedelta(months=1),
        first_payment_date=primera,
    )
    loan.status = 'active'
    loan.save()
    LoanViewSet()._generate_payment_schedule(loan)
    loan.refresh_from_db()
    return loan


def _viejo(loan, monto, dias_atras):
    """Pago creado por el ORM: sin líneas, como los anteriores al reparto."""
    from apps.loans.models import LoanPayment

    return LoanPayment.objects.create(
        loan=loan,
        amount=Money(D(monto), 'DOP'),
        payment_method='cash',
        payment_date=timezone.localdate() - timedelta(days=dias_atras),
        status='completed',
    )


def _correr(tenant, *extra):
    out = StringIO()
    call_command('backfill_payment_allocations', f'--schema={tenant.schema_name}', *extra, stdout=out)
    return out.getvalue()


def test_respaldo_crea_lineas_y_es_idempotente(tenant_schema, prestamo):
    from apps.loans.models import PaymentAllocation

    a = _viejo(prestamo, '5100.00', 20)
    b = _viejo(prestamo, '5100.00', 5)
    assert PaymentAllocation.objects.filter(payment__loan=prestamo).count() == 0

    salida = _correr(tenant_schema)
    assert '2 pagos, 1 préstamos' in salida

    a.refresh_from_db()
    b.refresh_from_db()
    assert [x.schedule.installment_number for x in a.allocations.all()] == [1]
    assert [x.schedule.installment_number for x in b.allocations.all()] == [2]
    assert a.principal_paid == Money(D('3750.00'), 'DOP')
    assert b.interest_paid == Money(D('1350.00'), 'DOP')
    prestamo.refresh_from_db()
    for n in (1, 2):
        cuota = prestamo.payment_schedules.get(installment_number=n)
        assert cuota.status == 'paid'
        assert cuota.paid_amount == Money(D('5100.00'), 'DOP')
    assert prestamo.outstanding_balance == Money(D('5100.00') * 10, 'DOP')

    total = PaymentAllocation.objects.count()
    salida = _correr(tenant_schema)
    assert '0 pagos, 0 préstamos' in salida
    assert PaymentAllocation.objects.count() == total


def test_dry_run_no_escribe(tenant_schema, prestamo):
    from apps.loans.models import PaymentAllocation

    pago = _viejo(prestamo, '5100.00', 5)
    salida = _correr(tenant_schema, '--dry-run')

    assert '1 pagos, 1 préstamos' in salida
    assert PaymentAllocation.objects.filter(payment=pago).count() == 0
    pago.refresh_from_db()
    assert pago.principal_paid == Money(D('0.00'), 'DOP')
    assert prestamo.payment_schedules.get(installment_number=1).paid_amount == Money(D('0.00'), 'DOP')


def test_pago_que_excede_va_a_abono_sin_fallar(tenant_schema, prestamo):
    # Saldar a su fecha = 12 cuotas; el pago viejo pidió más.
    pago = _viejo(prestamo, '99999.00', 1)
    salida = _correr(tenant_schema)

    assert '1 pagos, 1 préstamos, 1 con diferencia' in salida
    pago.refresh_from_db()
    assert pago.allocations.count() > 0
    assert pago.principal_paid == Money(D('45000.00'), 'DOP')
    prestamo.refresh_from_db()
    assert prestamo.status == 'paid'
    assert prestamo.outstanding_balance == Money(D('0.00'), 'DOP')


def _con_montos(loan, monto, dias_atras, capital, interes='0.00', schedule=None):
    """Pago viejo con su reparto de antes (sin líneas) ya escrito en sus montos."""
    from apps.loans.models import LoanPayment

    return LoanPayment.objects.create(
        loan=loan,
        amount=Money(D(monto), 'DOP'),
        principal_paid=Money(D(capital), 'DOP'),
        interest_paid=Money(D(interes), 'DOP'),
        payment_method='cash',
        payment_date=timezone.localdate() - timedelta(days=dias_atras),
        status='completed',
        schedule=schedule,
    )


def test_prestamo_sin_cronograma_no_se_toca(tenant_schema, loan_factory):
    loan = loan_factory()
    loan.status = 'active'
    loan.save()
    assert not loan.payment_schedules.exists()
    pago = _con_montos(loan, '10500.00', 3, capital='10000.00', interes='500.00')
    loan.refresh_from_db()
    assert loan.status == 'paid'
    assert loan.outstanding_balance == Money(D('0.00'), 'DOP')

    for _ in range(2):
        salida = _correr(tenant_schema)
        assert '0 pagos, 0 préstamos, 0 con diferencia, 0 sin cuotas abiertas' in salida
        pago.refresh_from_db()
        loan.refresh_from_db()
        assert pago.principal_paid == Money(D('10000.00'), 'DOP')
        assert pago.interest_paid == Money(D('500.00'), 'DOP')
        assert loan.status == 'paid'
        assert loan.outstanding_balance == Money(D('0.00'), 'DOP')


def test_prestamo_castigado_entero_no_se_toca(tenant_schema, prestamo):
    prestamo.payment_schedules.update(status='written_off')
    pago = _con_montos(prestamo, '5100.00', 3, capital='3750.00', interes='1350.00')

    salida = _correr(tenant_schema)

    assert '0 pagos, 0 préstamos' in salida
    pago.refresh_from_db()
    assert pago.principal_paid == Money(D('3750.00'), 'DOP')
    assert pago.allocations.count() == 0


def test_pago_de_mas_en_prestamo_saldado_no_se_pone_en_cero(tenant_schema, prestamo):
    saldo = _viejo(prestamo, '99999.00', 2)
    cuota12 = prestamo.payment_schedules.get(installment_number=12)
    sobra = _con_montos(prestamo, '500.00', 1, capital='500.00', schedule=cuota12)

    salida = _correr(tenant_schema)

    assert '1 pagos, 1 préstamos, 1 con diferencia, 1 sin cuotas abiertas' in salida
    saldo.refresh_from_db()
    assert saldo.allocations.count() > 0
    sobra.refresh_from_db()
    assert sobra.allocations.count() == 0
    assert sobra.principal_paid == Money(D('500.00'), 'DOP')
    assert sobra.schedule_id == cuota12.id
    prestamo.refresh_from_db()
    assert prestamo.status == 'paid'
    assert prestamo.outstanding_balance == Money(D('0.00'), 'DOP')


def test_saldo_viejo_no_aplica_el_minimo_de_cuotas(tenant_schema, prestamo):
    """Un saldo anterior a la cláusula del mínimo se repite como entonces: salda y condona."""
    from apps.loans.services.payment_allocation import PoliticaReparto, atajos, open_installments
    from apps.tenants.models import Tenant

    assert Tenant.objects.get(pk=tenant_schema.pk).early_payoff_min_installments == 6
    fecha = timezone.localdate() - timedelta(days=1)
    saldar_de_entonces = atajos(open_installments(prestamo, fecha), PoliticaReparto())['saldar']
    pago = _viejo(prestamo, saldar_de_entonces, 1)

    salida = _correr(tenant_schema)

    assert '1 pagos, 1 préstamos' in salida
    pago.refresh_from_db()
    assert sum(ln.interest_waived.amount for ln in pago.allocations.all()) > D('0')
    prestamo.refresh_from_db()
    assert prestamo.status == 'paid'
    assert prestamo.outstanding_balance == Money(D('0.00'), 'DOP')
