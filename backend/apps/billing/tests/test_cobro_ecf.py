"""Tarea 3: al completarse un cobro se encola su comprobante (interés y mora; nunca capital)."""
from datetime import datetime, timedelta, timezone as dt_tz
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock
from zoneinfo import ZoneInfo

import pytest
from django.utils import timezone
from moneyed import Money

from apps.billing.models import Invoice
from apps.billing.services import cobro_ecf
from apps.billing.services.cobro_ecf import encolar_comprobante_de_cobro, proximo_envio

pytestmark = pytest.mark.django_db
D = Decimal


def _lineas(invoice):
    return [(i.description, i.unit_price.amount, i.itbis_rate) for i in invoice.items.order_by('line_number')]


def test_cobro_mixto_factura_solo_interes_y_mora(ecf_activo, cobro_con_lineas):
    pago = cobro_con_lineas('4000.00', '1200.00', '300.00')

    invoice = encolar_comprobante_de_cobro(pago)

    numero = pago.loan.loan_number
    assert invoice.status == 'queued' and invoice.origin == 'cobro'
    assert invoice.payment == pago and invoice.loan == pago.loan and invoice.customer == pago.loan.customer
    assert _lineas(invoice) == [
        (f'Intereses préstamo {numero}', D('1200.00'), '0'),
        (f'Mora préstamo {numero}', D('300.00'), '0'),
    ]
    assert invoice.total.amount == D('1500.00')
    assert invoice.subtotal.amount == D('1500.00')
    assert invoice.total_itbis.amount == D('0.00')
    assert invoice.payment_method == '01'
    assert invoice.emisor_razon_social == ecf_activo.business_name


def test_abono_solo_a_capital_no_crea_comprobante(ecf_activo, cobro_con_lineas):
    assert encolar_comprobante_de_cobro(cobro_con_lineas('5000.00', '0.00', '0.00')) is None
    assert Invoice.objects.count() == 0


def test_solo_mora_una_linea(ecf_activo, cobro_con_lineas):
    invoice = encolar_comprobante_de_cobro(cobro_con_lineas('0.00', '0.00', '250.00'))

    assert _lineas(invoice) == [(f'Mora préstamo {invoice.loan.loan_number}', D('250.00'), '0')]
    assert invoice.total.amount == D('250.00')


def test_prestamo_sin_cronograma_usa_totales_del_pago(ecf_activo, cobro):
    assert not cobro.allocations.exists()

    invoice = encolar_comprobante_de_cobro(cobro)

    assert _lineas(invoice) == [(f'Intereses préstamo {cobro.loan.loan_number}', D('100.00'), '0')]
    assert invoice.total.amount == D('100.00')


def test_lo_condonado_no_se_factura(ecf_activo, auth_client, active_loan):
    """Saldar por la API condona el interés de las cuotas futuras: la factura no lo incluye."""
    from apps.loans.services.payment_allocation import atajos, open_installments, politica_del_prestamo

    from dateutil.relativedelta import relativedelta

    active_loan.early_payoff_min_installments = 0  # sin mínimo: saldar condona todo el interés futuro
    active_loan.save(update_fields=['early_payoff_min_installments'])
    hoy = timezone.localdate()
    for cuota in active_loan.payment_schedules.order_by('installment_number'):  # cuotas por vencer
        cuota.due_date = hoy + relativedelta(months=cuota.installment_number)
        cuota.save(update_fields=['due_date'])
    cuotas = open_installments(active_loan, timezone.localdate())
    interes_pendiente = sum((c.interes for c in cuotas), D('0'))
    saldar = atajos(cuotas, politica_del_prestamo(active_loan))['saldar']

    response = _alta(auth_client, active_loan, monto=str(saldar))

    assert response.status_code == 201, response.content
    invoice = Invoice.objects.get(payment_id=response.data['id'])
    pago = invoice.payment
    condonado = sum((ln.interest_waived.amount for ln in pago.allocations.all()), D('0'))
    assert condonado > 0
    assert invoice.total.amount == pago.interest_paid.amount + pago.late_fee_paid.amount
    assert invoice.total.amount == interes_pendiente - condonado


def test_cliente_con_rnc_es_e31_y_demas_e32(ecf_activo, cobro_factory, customer_factory, loan_factory):
    from apps.loans.views import LoanViewSet

    def prestamo(**datos):
        loan = loan_factory(customer=customer_factory(**datos))
        loan.status = 'active'
        loan.save()
        LoanViewSet()._generate_payment_schedule(loan)
        return loan

    con_rnc = encolar_comprobante_de_cobro(
        cobro_factory(loan=prestamo(id_type='rnc', id_number='131000002', first_name='Empresa'))
    )
    con_cedula = encolar_comprobante_de_cobro(
        cobro_factory(loan=prestamo(id_type='cedula', id_number='001-1234567-8'))
    )
    con_pasaporte = encolar_comprobante_de_cobro(
        cobro_factory(loan=prestamo(id_type='passport', id_number='X123'))
    )

    assert (con_rnc.ecf_type, con_rnc.comprador_rnc) == ('31', '131000002')
    assert (con_cedula.ecf_type, con_cedula.comprador_rnc) == ('32', '00112345678')
    assert (con_pasaporte.ecf_type, con_pasaporte.comprador_rnc) == ('32', '')


def test_emision_apagada_no_crea(ecf_activo, cobro):
    ecf_activo.ecf_auto_emision = False

    assert encolar_comprobante_de_cobro(cobro) is None
    assert Invoice.objects.count() == 0


def test_pago_en_usd_no_crea(ecf_activo, cobro_con_lineas):
    pago = cobro_con_lineas('900.00', '100.00', '0.00', currency='USD')

    assert encolar_comprobante_de_cobro(pago) is None
    assert Invoice.objects.count() == 0


def test_pago_no_completado_no_crea(ecf_activo, cobro_factory):
    assert encolar_comprobante_de_cobro(cobro_factory(status='pending')) is None


def test_llamar_dos_veces_devuelve_el_mismo(ecf_activo, cobro):
    primero = encolar_comprobante_de_cobro(cobro)
    segundo = encolar_comprobante_de_cobro(cobro)

    assert primero.pk == segundo.pk
    assert Invoice.objects.count() == 1


def test_completado_antes_de_ecf_auto_desde_no_crea(ecf_activo, cobro):
    ecf_activo.ecf_auto_desde = timezone.now() + timedelta(hours=1)

    assert encolar_comprobante_de_cobro(cobro) is None
    assert Invoice.objects.count() == 0


def test_fechado_ayer_pero_completado_tras_activar_si_crea(ecf_activo, cobro_factory):
    ayer = timezone.localdate() - timedelta(days=1)
    pago = cobro_factory(payment_date=ayer)

    assert encolar_comprobante_de_cobro(pago) is not None


def _tenant(modo='inmediato', hora='23:00', zona='America/Santo_Domingo'):
    from datetime import time
    h, m = (int(x) for x in hora.split(':'))
    return SimpleNamespace(ecf_modo_emision=modo, ecf_hora_cierre=time(h, m), timezone=zona)


def test_proximo_envio_inmediato_es_ahora():
    ahora = datetime(2026, 12, 10, 15, 0, tzinfo=dt_tz.utc)
    assert proximo_envio(_tenant(), ahora) == ahora


def test_proximo_envio_cierre_hoy_si_no_ha_pasado():
    zona = ZoneInfo('America/Santo_Domingo')
    ahora = datetime(2026, 12, 10, 15, 0, tzinfo=zona)
    esperado = datetime(2026, 12, 10, 23, 0, tzinfo=zona)
    assert proximo_envio(_tenant('cierre_dia'), ahora) == esperado


def test_proximo_envio_cierre_manana_si_ya_paso():
    zona = ZoneInfo('America/Santo_Domingo')
    ahora = datetime(2026, 12, 10, 23, 30, tzinfo=zona)
    esperado = datetime(2026, 12, 11, 23, 0, tzinfo=zona)
    assert proximo_envio(_tenant('cierre_dia'), ahora) == esperado
    # Justo a la hora de cierre ya no cuenta: estrictamente posterior.
    assert proximo_envio(_tenant('cierre_dia'), datetime(2026, 12, 10, 23, 0, tzinfo=zona)) == esperado


def test_proximo_envio_respeta_zona_del_tenant():
    # 10-dic 21:00 UTC = 16:00 en Nueva York (EST, UTC-5): el cierre de las 23:00 locales es hoy 04:00 UTC del 11.
    ahora = datetime(2026, 12, 10, 21, 0, tzinfo=dt_tz.utc)
    esperado = datetime(2026, 12, 11, 4, 0, tzinfo=dt_tz.utc)
    assert proximo_envio(_tenant('cierre_dia', zona='America/New_York'), ahora) == esperado


def test_cierre_del_dia_fija_next_attempt_at(ecf_activo, cobro):
    ecf_activo.ecf_modo_emision = 'cierre_dia'

    invoice = encolar_comprobante_de_cobro(cobro)

    assert invoice.next_attempt_at > timezone.now()


# --- Alta por la API y confirmación: misma transacción del cobro ---------------------------------


def _alta(client, loan, monto='1000.00'):
    return client.post('/api/loans/payments/', {
        'loan': str(loan.id), 'amount': monto, 'amount_currency': 'DOP',
        'payment_method': 'cash', 'payment_date': str(timezone.localdate()),
    }, format='json')


def test_crear_pago_por_api_encola(ecf_activo, auth_client, active_loan):
    response = _alta(auth_client, active_loan)

    assert response.status_code == 201, response.content
    invoice = Invoice.objects.get(payment_id=response.data['id'])
    assert invoice.status == 'queued' and invoice.origin == 'cobro'
    assert invoice.total.amount > 0
    assert invoice.total.amount < D('1000.00')  # el capital no se factura


def test_crear_pago_con_emision_apagada_no_encola(auth_client, active_loan):
    assert _alta(auth_client, active_loan).status_code == 201
    assert Invoice.objects.count() == 0


def test_confirmar_pago_pendiente_encola(ecf_activo, auth_client, cobro_factory):
    pendiente = cobro_factory(status='pending')
    assert Invoice.objects.count() == 0

    response = auth_client.post(f'/api/loans/payments/{pendiente.id}/confirm/', {}, format='json')

    assert response.status_code == 200, response.content
    invoice = Invoice.objects.get(payment=pendiente)
    assert invoice.status == 'queued' and invoice.origin == 'cobro'


def test_fallo_al_encolar_no_tumba_el_cobro(ecf_activo, auth_client, active_loan):
    """C1: lo fiscal nunca hace fallar el cobro; la conciliación lo lista como cobro sin comprobante."""
    from apps.billing.services.conciliacion import cobros_sin_comprobante
    from apps.loans.models import LoanPayment

    with mock.patch.object(cobro_ecf, 'encolar_comprobante_de_cobro', side_effect=RuntimeError('boom')):
        response = _alta(auth_client, active_loan)

    assert response.status_code == 201, response.content
    pago = LoanPayment.objects.get(pk=response.data['id'])
    assert pago.status == 'completed'
    assert Invoice.objects.count() == 0
    assert pago in cobros_sin_comprobante(ecf_activo)


def test_fallo_al_encolar_no_tumba_la_confirmacion(ecf_activo, auth_client, cobro_factory):
    pendiente = cobro_factory(status='pending')

    with mock.patch.object(cobro_ecf, 'encolar_comprobante_de_cobro', side_effect=RuntimeError('boom')):
        response = auth_client.post(f'/api/loans/payments/{pendiente.id}/confirm/', {}, format='json')

    assert response.status_code == 200, response.content
    pendiente.refresh_from_db()
    assert pendiente.status == 'completed'
    assert Invoice.objects.count() == 0


def test_error_de_base_de_datos_al_encolar_no_tumba_el_cobro(ecf_activo, auth_client, active_loan):
    """Un DataError real (p. ej. un campo demasiado largo) tampoco aborta la transacción del cobro."""
    from django.db import DataError

    from apps.loans.models import LoanPayment

    with mock.patch.object(Invoice.objects, 'create', side_effect=DataError('value too long')):
        response = _alta(auth_client, active_loan)

    assert response.status_code == 201, response.content
    assert LoanPayment.objects.get(pk=response.data['id']).status == 'completed'


@pytest.fixture
def rnc_con_guiones(ecf_activo):
    original = ecf_activo.tax_id
    ecf_activo.tax_id = '1-31-12345-6'
    ecf_activo.save(update_fields=['tax_id'])
    yield ecf_activo
    ecf_activo.tax_id = original
    ecf_activo.save(update_fields=['tax_id'])


def test_rnc_del_tenant_con_guiones_se_guarda_en_digitos(rnc_con_guiones, auth_client, active_loan):
    response = _alta(auth_client, active_loan)

    assert response.status_code == 201, response.content
    invoice = Invoice.objects.get(payment_id=response.data['id'])
    assert invoice.status == 'queued'
    assert invoice.emisor_rnc == '131123456'


def test_identificacion_y_nombre_del_comprador_se_recortan(ecf_activo, cobro_factory, customer_factory, loan_factory):
    from apps.loans.views import LoanViewSet

    loan = loan_factory(customer=customer_factory(
        id_type='cedula', id_number='001-1234567-8999', first_name='N' * 100, middle_name='M' * 100, last_name='A' * 100))
    loan.status = 'active'
    loan.save()
    LoanViewSet()._generate_payment_schedule(loan)

    invoice = encolar_comprobante_de_cobro(cobro_factory(loan=loan))

    assert invoice.comprador_rnc == '00112345678'
    assert len(invoice.comprador_razon_social) == 255


def test_solo_digitos_es_la_unica_fuente():
    from apps.billing.services import solo_digitos

    assert solo_digitos('1-31-12345-6') == '131123456'
    assert solo_digitos(None) == ''
    assert solo_digitos(131000002) == '131000002'


def test_metadata_lleva_origen_prestamo_y_recibo(ecf_activo, cobro):
    from apps.billing.services.nexconnect.mapping import build_invoice_payload

    invoice = encolar_comprobante_de_cobro(cobro)

    assert build_invoice_payload(invoice)['metadata'] == {
        'crediflux_invoice_id': str(invoice.id),
        'origen': 'crediflux',
        'prestamo': cobro.loan.loan_number,
        'recibo': cobro.payment_number,
    }
