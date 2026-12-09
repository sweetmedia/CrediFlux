"""Textos del backend (WhatsApp, contratos, PDFs, errores, búsqueda) en la moneda del objeto."""

import copy
from datetime import date
from decimal import Decimal
from unittest import mock

import pytest
from moneyed import Money
from reportlab import rl_config

from apps.tenants.currency import nombre_moneda_letras
from apps.tenants.models import Tenant

pytestmark = pytest.mark.django_db
D = Decimal


@pytest.fixture
def financiera(tenant_schema):
    """DOP por defecto + USD con mora fija de US$ 25 (y de RD$ 500 en DOP); se restaura al terminar."""
    t = tenant_schema
    campos = [f.attname for f in Tenant._meta.concrete_fields]
    antes = {c: copy.deepcopy(getattr(t, c)) for c in campos}
    t.default_currency = 'DOP'
    t.allow_multiple_currencies = True
    t.supported_currencies = ['USD']
    t.late_fee_type = 'fixed'
    t.late_fee_frequency = 'one_time'
    t.grace_period_days = 0
    t.late_fee_fixed_amount = Money(D('500'), 'DOP')
    t.currency_limits = {'USD': {'late_fee_fixed_amount': '25.00'}}
    t.business_name = 'Financiera de Prueba SRL'
    t.save()
    yield t
    for c, v in antes.items():
        setattr(t, c, v)
    t.save()


@pytest.fixture
def prestamo_usd(loan_factory):
    from apps.loans.views import LoanViewSet

    loan = loan_factory(
        principal_amount=Money(D('1000.00'), 'USD'),
        payment_amount=Money(D('1.00'), 'USD'),
        status='active',
    )
    LoanViewSet()._generate_payment_schedule(loan)
    loan.refresh_from_db()
    return loan


@pytest.fixture
def pago_usd(auth_client, prestamo_usd):
    resp = auth_client.post(
        '/api/loans/payments/',
        {'loan': str(prestamo_usd.id), 'amount': '100.00', 'payment_method': 'cash'},
        format='json',
    )
    assert resp.status_code == 201, resp.content
    from apps.loans.models import LoanPayment

    return LoanPayment.objects.get(pk=resp.json()['id'])


def test_nombre_moneda_letras():
    assert nombre_moneda_letras('DOP') == 'PESOS DOMINICANOS'
    assert nombre_moneda_letras('USD') == 'DÓLARES ESTADOUNIDENSES'
    assert nombre_moneda_letras('EUR') == 'EUROS'
    assert nombre_moneda_letras('GBP') == 'LIBRAS ESTERLINAS'
    assert nombre_moneda_letras('CHF') == 'CHF'


# --- WhatsApp -----------------------------------------------------------------------------


@pytest.fixture
def service(financiera):
    from apps.loans.utils_whatsapp import WhatsAppService

    Tenant.objects.filter(pk=financiera.pk).update(
        whatsapp_phone_id='111', whatsapp_token='tok', whatsapp_business_account_id='222',
        enable_whatsapp_reminders=True,
    )
    svc = WhatsAppService(Tenant.objects.get(pk=financiera.pk))
    svc.wa_client = mock.MagicMock()
    with mock.patch('apps.loans.utils_whatsapp.send_template', return_value=mock.MagicMock()) as send:
        svc.send = send
        yield svc


def _valores(svc):
    return svc.send.call_args[0][3]


def test_whatsapp_recordatorio_de_cuota_usd(service, prestamo_usd):
    assert service.send_payment_reminder(
        prestamo_usd, '8095550000', days_until_due=3, amount_due=D('45.00'), due_date=date(2026, 4, 15),
    )
    assert _valores(service)[-1] == 'US$45.00'
    assert 'RD$' not in ' '.join(_valores(service))


def test_whatsapp_vencida_recibo_y_aprobado_usd(service, prestamo_usd, pago_usd):
    service.send_overdue_notice(prestamo_usd, '8095550000', 4, date(2026, 4, 1), D('70.00'))
    assert _valores(service)[-1] == 'US$70.00'
    service.send_payment_receipt(pago_usd, '8095550000')
    assert _valores(service)[2] == 'US$100.00'
    service.send_loan_approved(prestamo_usd, '8095550000')
    assert _valores(service)[-1] == 'US$1,000.00'


def test_whatsapp_prestamo_dop_sigue_en_rd(service, loan_factory):
    loan = loan_factory()
    service.send_loan_approved(loan, '8095550000')
    assert _valores(service)[-1] == 'RD$10,000.00'


# --- Contratos ----------------------------------------------------------------------------


def test_contrato_usd_en_letras_y_cifras_con_mora_fija_de_su_moneda(financiera, prestamo_usd):
    from apps.loans.utils_contracts import replace_contract_variables

    texto = replace_contract_variables(
        '{{loan_amount_words}}|{{loan_amount}}|{{monto_cuota}}|{{mora_clausula}}|{{mora_porcentaje}}',
        prestamo_usd, financiera,
    )
    palabras, monto, cuota, clausula, mora = texto.split('|')
    assert palabras == 'MIL DÓLARES ESTADOUNIDENSES CON 00/100'
    assert monto == 'US$ 1,000.00'
    assert cuota.startswith('US$ ')
    assert 'VEINTICINCO DÓLARES ESTADOUNIDENSES CON 00/100 (US$ 25.00)' in clausula
    assert 'PESOS' not in clausula and 'RD$' not in clausula
    assert mora == 'US$ 25.00'


def test_contrato_dop_conserva_pesos(financiera, loan_factory):
    from apps.loans.utils_contracts import replace_contract_variables

    loan = loan_factory()
    texto = replace_contract_variables('{{loan_amount_words}}|{{loan_amount}}|{{mora_clausula}}', loan, financiera)
    assert 'PESOS DOMINICANOS' in texto
    assert 'RD$ 10,000.00' in texto
    assert 'QUINIENTOS PESOS DOMINICANOS CON 00/100 (RD$ 500.00)' in texto


def test_amount_to_words_conserva_firma_antigua():
    from apps.loans.utils_contracts import amount_to_words_es

    assert amount_to_words_es(D('1')) == 'UN PESO CON 00/100'


def test_amount_to_words_uno_en_singular_gramatical():
    from apps.loans.utils_contracts import amount_to_words_es

    uno = D('1')
    assert amount_to_words_es(uno, nombre_moneda_letras('DOP')) == 'UN PESO DOMINICANO CON 00/100'
    assert amount_to_words_es(uno, nombre_moneda_letras('USD')) == 'UN DÓLAR ESTADOUNIDENSE CON 00/100'
    assert amount_to_words_es(uno, nombre_moneda_letras('EUR')) == 'UN EURO CON 00/100'
    assert amount_to_words_es(uno, nombre_moneda_letras('GBP')) == 'UNA LIBRA ESTERLINA CON 00/100'
    assert amount_to_words_es(uno, 'CHF') == 'UN CHF CON 00/100'
    assert amount_to_words_es(D('2'), nombre_moneda_letras('USD')) == 'DOS DÓLARES ESTADOUNIDENSES CON 00/100'


# --- PDFs ---------------------------------------------------------------------------------


@pytest.fixture
def pdf_en_claro(monkeypatch):
    monkeypatch.setattr(rl_config, 'pageCompression', 0)


def test_recibo_pdf_usd(pdf_en_claro, pago_usd):
    from apps.loans.reports import PaymentReceiptReport

    texto = PaymentReceiptReport(pago_usd).generate().decode('latin-1')
    assert 'US$ 100.00' in texto
    assert 'RD$' not in texto


def test_balance_de_cuotas_usd(pdf_en_claro, prestamo_usd):
    from apps.loans.reports import LoanBalanceReport

    texto = LoanBalanceReport(prestamo_usd).generate().decode('latin-1')
    assert 'US$ 1,000.00' in texto


def test_estado_de_cuenta_por_prestamo_en_su_moneda(pdf_en_claro, prestamo_usd, loan_factory):
    from apps.loans.reports import CustomerStatementReport

    loan_dop = loan_factory(customer=prestamo_usd.customer, status='active')
    texto = CustomerStatementReport(prestamo_usd.customer).generate().decode('latin-1')
    assert 'Principal: US$ 1,000.00' in texto
    assert 'Principal: RD$ 10,000.00' in texto
    assert loan_dop.loan_number in texto


def test_simulacion_usa_la_moneda_de_los_datos(pdf_en_claro):
    from apps.loans.reports import SimulationReport

    assert SimulationReport({'currency': 'USD'}, {})._money(D('5')) == 'US$ 5.00'
    assert SimulationReport({}, {})._money(D('5')) == 'RD$ 5.00'


def test_pdf_de_contrato_usd(pdf_en_claro, financiera, prestamo_usd):
    from apps.loans.models_contracts import Contract
    from apps.loans.utils_pdf import generate_contract_pdf

    contrato = Contract.objects.create(loan=prestamo_usd, content='Texto del contrato')
    texto = generate_contract_pdf(contrato, financiera)
    texto = texto.getvalue() if hasattr(texto, 'getvalue') else texto
    assert 'US$ 1,000.00' in texto.decode('latin-1')


# --- Errores ------------------------------------------------------------------------------


def test_monto_excedido_nombra_la_moneda_del_prestamo(auth_client, prestamo_usd):
    resp = auth_client.post(
        '/api/loans/payments/',
        {'loan': str(prestamo_usd.id), 'amount': '999999.00', 'payment_method': 'cash'},
        format='json',
    )
    assert resp.status_code == 400
    assert 'US$' in str(resp.json()) and 'RD$' not in str(resp.json())


def test_condonar_mora_nombra_la_moneda_de_la_cuota(prestamo_usd):
    from rest_framework.exceptions import ValidationError

    from apps.loans.views import LoanViewSet

    cuota = prestamo_usd.payment_schedules.first()
    abierta = mock.MagicMock(schedule_id=cuota.id, mora=D('10.00'))
    with mock.patch('apps.loans.services.payment_allocation.open_installments', return_value=[abierta]):
        with pytest.raises(ValidationError) as exc:
            LoanViewSet()._late_fee_waiver_items(prestamo_usd, [{'schedule': cuota.id, 'amount': D('50.00')}])
    assert 'US$ 10.00' in str(exc.value.detail)


def test_busqueda_global_subtitulo_de_pago_usd(auth_client, pago_usd):
    resp = auth_client.get('/api/search/', {'q': pago_usd.loan.loan_number})
    assert resp.status_code == 200, resp.content
    subtitulos = [p['subtitle'] for p in resp.json()['results']['payments']]
    assert any('US$ 100.00' in s for s in subtitulos), subtitulos
