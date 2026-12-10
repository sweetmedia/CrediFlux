"""Textos del backend (WhatsApp, contratos, PDFs, errores, búsqueda) en la moneda del objeto."""

import copy
from datetime import date
from decimal import Decimal
from unittest import mock

import pytest
from moneyed import Money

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


# --- PDFs (WeasyPrint) ----------------------------------------------------------------------


def _texto_pdf(pdf):
    from apps.core.tests.printing_utils import pdf_text

    return ' '.join(pdf_text(pdf).split())


def test_recibo_pdf_usd(pago_usd):
    from apps.loans.printing.receipt import render_receipt

    for formato in ('media-carta', 'ticket'):
        texto = _texto_pdf(render_receipt(pago_usd, formato))
        assert 'US$ 100.00' in texto
        assert 'RD$' not in texto


def test_balance_de_cuotas_usd(prestamo_usd):
    from apps.loans.printing.balance import render_balance

    for formato in ('carta', 'ticket'):
        texto = _texto_pdf(render_balance(prestamo_usd, formato))
        assert 'US$ 1,000.00' in texto
        assert 'RD$' not in texto


def test_estado_de_cuenta_por_prestamo_en_su_moneda(prestamo_usd, loan_factory):
    from apps.loans.printing.statement import render_statement

    loan_dop = loan_factory(customer=prestamo_usd.customer, status='active')
    texto = _texto_pdf(render_statement(prestamo_usd.customer))
    assert 'Monto US$ 1,000.00' in texto
    assert 'Monto RD$ 10,000.00' in texto
    assert loan_dop.loan_number in texto


def test_tabla_de_pagos_y_desembolso_usd(prestamo_usd):
    from apps.loans.printing.amortization import render_amortization
    from apps.loans.printing.disbursement import render_disbursement

    for pdf in (render_amortization(prestamo_usd), render_disbursement(prestamo_usd)):
        texto = _texto_pdf(pdf)
        assert 'US$ 1,000.00' in texto
        assert 'RD$' not in texto


def test_simulacion_usa_la_moneda_de_los_datos(financiera):
    from apps.loans.printing.simulation import simulation_context

    data = {
        'principal_amount': D('5.00'), 'amortization_method': 'french', 'interest_rate': D('3.5'),
        'payment_frequency': 'monthly', 'start_date': date(2026, 1, 1), 'legal_fees': D('2.00'),
        'legal_fees_condition': 'financed',
    }
    result = {
        'schedule': [{'installment_number': 1, 'due_date': date(2026, 2, 1), 'principal': D('5'),
                      'interest': D('0.18'), 'payment': D('5.18'), 'balance': D('0')}],
        'total_loan': D('5.18'), 'total_interest': D('0.18'), 'total_disbursed': D('5.00'),
    }
    usd = simulation_context({**data, 'currency': 'USD'}, result)
    assert (usd['moneda'], usd['simbolo'], usd['legal_fees_text']) == ('USD', 'US$', 'US$ 2.00 · financiados')
    assert simulation_context(data, result)['legal_fees_text'].startswith('RD$ 2.00')


def test_simulacion_pdf_en_usd_no_dice_rd(financiera):
    from apps.loans.printing.simulation import render_simulation

    data = {
        'principal_amount': D('5000.00'), 'amortization_method': 'french', 'interest_rate': D('3.5'),
        'payment_frequency': 'monthly', 'start_date': date(2026, 1, 1), 'currency': 'USD',
    }
    result = {
        'schedule': [{'installment_number': 1, 'due_date': date(2026, 2, 1), 'principal': D('5000'),
                      'interest': D('175'), 'payment': D('5175'), 'balance': D('0')}],
        'total_loan': D('5175'), 'total_interest': D('175'), 'total_disbursed': D('5000'),
    }
    texto = _texto_pdf(render_simulation(data, result))
    assert 'US$ 5,000.00' in texto
    assert 'RD$' not in texto


def test_pdf_de_contrato_usd(financiera, prestamo_usd):
    from apps.loans.models_contracts import Contract
    from apps.loans.printing.contract import render_contract

    contrato = Contract.objects.create(loan=prestamo_usd, content='Texto del contrato')
    texto = _texto_pdf(render_contract(contrato, financiera))
    assert 'US$ 1,000.00' in texto
    assert 'RD$' not in texto


def test_intimacion_usd_saldo_en_su_moneda(financiera, prestamo_usd):
    from apps.loans.printing.intimacion import amount_due, render_intimacion

    saldar = amount_due(prestamo_usd)
    assert saldar > 0
    texto = _texto_pdf(render_intimacion(prestamo_usd, financiera))
    assert f'US$ {saldar:,.2f}' in texto
    # Único «RD$» que queda: el costo del acto, texto fijo del modelo del abogado (tarifa del alguacil en pesos).
    assert texto.replace('COSTO RD$1,000.00', '').count('RD$') == 0


def test_intimacion_dop_sigue_en_pesos(financiera, loan_factory):
    from apps.loans.printing.intimacion import render_intimacion
    from apps.loans.views import LoanViewSet

    loan = loan_factory(status='active')
    LoanViewSet()._generate_payment_schedule(loan)
    texto = _texto_pdf(render_intimacion(loan, financiera))
    assert 'RD$' in texto and 'US$' not in texto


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
    with (
        mock.patch('apps.loans.services.payment_allocation.open_installments', return_value=[abierta]),
        pytest.raises(ValidationError) as exc,
    ):
        LoanViewSet()._late_fee_waiver_items(prestamo_usd, [{'schedule': cuota.id, 'amount': D('50.00')}])
    assert 'US$ 10.00' in str(exc.value.detail)


def test_busqueda_global_subtitulo_de_pago_usd(auth_client, pago_usd):
    resp = auth_client.get('/api/search/', {'q': pago_usd.loan.loan_number})
    assert resp.status_code == 200, resp.content
    subtitulos = [p['subtitle'] for p in resp.json()['results']['payments']]
    assert any('US$ 100.00' in s for s in subtitulos), subtitulos


# --- «moneda de curso legal» sólo en pesos ------------------------------------------------


@pytest.mark.parametrize('plantilla', ['contrato_prestamo.txt', 'pagare_notarial_codeudor.txt'])
def test_contrato_dop_dice_moneda_de_curso_legal(financiera, loan_factory, plantilla):
    from apps.loans.services.contracts import TEMPLATES_DIR
    from apps.loans.utils_contracts import replace_contract_variables

    fuente = (TEMPLATES_DIR / plantilla).read_text(encoding='utf-8')
    texto = replace_contract_variables(fuente, loan_factory(), financiera)
    assert 'moneda de curso legal' in texto
    assert 'en dólares' not in texto


@pytest.mark.parametrize('plantilla', ['contrato_prestamo.txt', 'pagare_notarial_codeudor.txt'])
def test_contrato_usd_no_dice_curso_legal(financiera, prestamo_usd, plantilla):
    from apps.loans.services.contracts import TEMPLATES_DIR
    from apps.loans.utils_contracts import replace_contract_variables

    fuente = (TEMPLATES_DIR / plantilla).read_text(encoding='utf-8')
    texto = replace_contract_variables(fuente, prestamo_usd, financiera)
    assert 'en dólares estadounidenses' in texto
    assert 'curso legal' not in texto


def test_moneda_curso_por_moneda():
    from apps.loans.utils_contracts import moneda_curso

    assert moneda_curso('DOP') == 'moneda de curso legal'
    assert moneda_curso('USD') == 'en dólares estadounidenses'
    assert moneda_curso('EUR') == 'en euros'
    assert moneda_curso('GBP') == 'en libras esterlinas'
    assert moneda_curso('CHF') == 'en CHF'


def test_migracion_moneda_curso_solo_toca_copias_con_la_frase(tenant_schema, capsys):
    import importlib

    from django.apps import apps as django_apps

    from apps.loans.models_contracts import ContractTemplate

    migracion = importlib.import_module('apps.loans.migrations.0037_moneda_curso_plantillas')
    ContractTemplate.objects.all().delete()
    con_frase = ContractTemplate.objects.create(
        name='Contrato', content='la suma de X (Y), moneda de curso legal.\nCuotas Z, moneda de curso legal, fin.')
    propia = ContractTemplate.objects.create(name='Propia', content='la suma de X (Y), en pesos oro.')

    assert migracion.poner_moneda_curso(django_apps, None) == 1
    assert '1 copia(s) actualizada(s)' in capsys.readouterr().out
    con_frase.refresh_from_db()
    propia.refresh_from_db()
    assert con_frase.content == 'la suma de X (Y), {{moneda_curso}}.\nCuotas Z, {{moneda_curso}}, fin.'
    assert propia.content == 'la suma de X (Y), en pesos oro.'

    assert migracion.quitar_moneda_curso(django_apps, None) == 1
    con_frase.refresh_from_db()
    assert con_frase.content == 'la suma de X (Y), moneda de curso legal.\nCuotas Z, moneda de curso legal, fin.'


def test_mora_fija_sin_monto_en_la_moneda_del_prestamo_dice_sin_recargo(financiera, prestamo_usd):
    from apps.loans.utils_contracts import replace_contract_variables

    financiera.currency_limits = {'USD': {'late_fee_fixed_amount': None}}
    financiera.save()
    texto = replace_contract_variables('pagar {{mora_clausula}} costas|{{mora_porcentaje}}', prestamo_usd, financiera)
    clausula, etiqueta = texto.split('|')
    assert clausula == 'pagar, sin recargo alguno por concepto de interés indemnizatorio o mora, costas'
    assert 'CERO' not in texto and 'US$ 0.00' not in texto
    assert etiqueta == '0%'


@pytest.mark.parametrize('monto, esperado', [
    (D('21'), 'VEINTIUNA LIBRAS ESTERLINAS CON 00/100'),
    (D('200'), 'DOSCIENTAS LIBRAS ESTERLINAS CON 00/100'),
    (D('21000'), 'VEINTIÚN MIL LIBRAS ESTERLINAS CON 00/100'),
    (D('251'), 'DOSCIENTAS CINCUENTA Y UNA LIBRAS ESTERLINAS CON 00/100'),
    (D('500300'), 'QUINIENTAS MIL TRESCIENTAS LIBRAS ESTERLINAS CON 00/100'),
    (D('2000000'), 'DOS MILLONES DE LIBRAS ESTERLINAS CON 00/100'),
])
def test_libras_en_femenino(monto, esperado):
    from apps.loans.utils_contracts import amount_to_words_es

    assert amount_to_words_es(monto, nombre_moneda_letras('GBP')) == esperado


def test_pesos_y_dolares_siguen_en_masculino():
    from apps.loans.utils_contracts import amount_to_words_es

    assert amount_to_words_es(D('21'), nombre_moneda_letras('USD')) == 'VEINTIÚN DÓLARES ESTADOUNIDENSES CON 00/100'
    assert amount_to_words_es(D('200'), nombre_moneda_letras('DOP')) == 'DOSCIENTOS PESOS DOMINICANOS CON 00/100'


def test_ayuda_de_moneda_curso_dice_la_frase_real():
    """La ayuda de `{{moneda_curso}}` repite lo que de verdad sale: «en dólares…», no «pagaderos…»."""
    import importlib

    from apps.loans.models_contracts import ContractTemplate

    migracion = importlib.import_module('apps.loans.migrations.0037_moneda_curso_plantillas')
    ayuda_migracion = next(op.field.help_text for op in migracion.Migration.operations if hasattr(op, 'field'))
    for ayuda in (ContractTemplate._meta.get_field('content').help_text, ayuda_migracion):
        assert '«en dólares estadounidenses»' in ayuda
        assert 'pagaderos' not in ayuda
