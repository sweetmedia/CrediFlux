"""Cada préstamo se valida (y cobra mora fija) con los montos de la política de SU moneda (F4b, 5a)."""
import copy
from datetime import timedelta
from decimal import Decimal

import pytest
from dateutil.relativedelta import relativedelta
from django.utils import timezone
from moneyed import Money
from rest_framework.exceptions import ValidationError

from apps.loans.policy import validate_approval, validate_origination
from apps.tenants.currency import CAMPOS_MONTO_POR_MONEDA
from apps.tenants.models import Tenant

pytestmark = pytest.mark.django_db
D = Decimal


@pytest.fixture
def financiera(tenant_schema):
    """DOP por defecto + USD, mín. RD$ 5,000 / US$ 500; se restaura al terminar."""
    t = tenant_schema
    campos = [f.attname for f in Tenant._meta.concrete_fields]
    antes = {c: copy.deepcopy(getattr(t, c)) for c in campos}
    t.default_currency = 'DOP'
    t.allow_multiple_currencies = True
    t.supported_currencies = ['USD']
    t.min_loan_amount = Money(D('5000'), 'DOP')
    t.max_loan_amount = None
    t.min_interest_rate = t.max_interest_rate = None
    t.max_loan_term_months = 600
    t.max_active_loans_per_customer = 99
    t.require_guarantor = False
    t.require_collateral_default = False
    t.require_id_document = False
    t.require_credit_score = False
    usd = {c: None for c in CAMPOS_MONTO_POR_MONEDA}
    usd['min_loan_amount'] = '500.00'
    t.currency_limits = {'USD': usd}
    t.save()
    yield t
    for c, v in antes.items():
        setattr(t, c, v)
    t.save()


def _attrs(monto, moneda):
    return {
        'principal_amount': Money(D(monto), moneda), 'interest_rate': D('3'),
        'interest_type': 'french', 'payment_frequency': 'monthly', 'term_months': 12,
    }


def test_prestamo_en_usd_usa_topes_en_usd(financiera):
    validate_origination(_attrs('1000', 'USD'), None)  # bajo el mínimo en RD$, sobre el de US$
    with pytest.raises(ValidationError) as exc:
        validate_origination(_attrs('400', 'USD'), None)
    mensaje = str(exc.value.detail['principal_amount'])
    assert 'US$ 500.00' in mensaje
    assert 'RD$' not in mensaje
    # En la moneda por defecto todo sigue igual que antes.
    with pytest.raises(ValidationError) as exc:
        validate_origination(_attrs('1000', 'DOP'), None)
    assert 'RD$ 5,000.00' in str(exc.value.detail['principal_amount'])


def test_moneda_no_admitida_400(financiera):
    with pytest.raises(ValidationError) as exc:
        validate_origination(_attrs('1000', 'EUR'), None)
    assert str(exc.value.detail['principal_amount']) == 'La financiera no presta en €.'


def test_moneda_no_admitida_por_api(auth_client, financiera, customer_factory):
    resp = auth_client.post('/api/loans/', {
        'customer': str(customer_factory().id), 'loan_type': 'personal',
        'principal_amount': '1000.00', 'principal_amount_currency': 'EUR',
        'interest_rate': '3.00', 'interest_type': 'french', 'term_months': 12,
        'payment_frequency': 'monthly', 'payment_amount': '0.01', 'payment_amount_currency': 'EUR',
    }, format='json')
    assert resp.status_code == 400, resp.content
    assert resp.json()['principal_amount'] == ['La financiera no presta en €.']


def test_garante_por_moneda(financiera, loan_factory):
    financiera.require_guarantor = True
    financiera.guarantor_required_above = Money(D('100000'), 'DOP')
    financiera.currency_limits['USD']['guarantor_required_above'] = '2000.00'
    financiera.save()

    en_usd = loan_factory(status='pending', principal_amount=Money(D('2500'), 'USD'),
                          payment_amount=Money(D('1'), 'USD'))
    with pytest.raises(ValidationError) as exc:
        validate_approval(en_usd)
    assert 'guarantor' in exc.value.detail

    en_dop = loan_factory(status='pending', principal_amount=Money(D('2500'), 'DOP'))
    validate_approval(en_dop)


def _prestamo_usd_vencido(loan_factory, moneda='USD'):
    from apps.loans.views import LoanViewSet

    primera = timezone.localdate() - relativedelta(months=2) - timedelta(days=5)
    loan = loan_factory(
        principal_amount=Money(D('1200.00'), moneda), payment_amount=Money(D('1'), moneda),
        interest_rate=D('2.00'), interest_type='flat', term_months=6,
        disbursement_date=primera - relativedelta(months=1), first_payment_date=primera,
    )
    loan.status = 'active'
    loan.save()
    LoanViewSet()._generate_payment_schedule(loan)
    loan.refresh_from_db()
    return loan


def test_mora_fija_en_la_moneda_del_prestamo(financiera, loan_factory):
    from apps.loans.management.commands.calculate_late_fees import Command

    financiera.late_fee_type = 'fixed'
    financiera.late_fee_frequency = 'one_time'
    financiera.grace_period_days = 0
    financiera.late_fee_fixed_amount = Money(D('500'), 'DOP')
    financiera.currency_limits['USD']['late_fee_fixed_amount'] = '10.00'
    financiera.save()

    loan = _prestamo_usd_vencido(loan_factory)
    Command()._calculate_late_fees_for_tenant(financiera)
    primera = loan.payment_schedules.get(installment_number=1)
    assert primera.late_fee_amount == Money(D('10.00'), 'USD')


def test_prestamos_vivos_en_moneda_quitada_no_cambian(auth_client, financiera, loan_factory):
    from apps.loans.management.commands.calculate_late_fees import Command
    from apps.loans.models import LoanPayment

    financiera.late_fee_type = 'fixed'
    financiera.late_fee_frequency = 'one_time'
    financiera.late_fee_fixed_amount = Money(D('500'), 'DOP')
    financiera.currency_limits['USD']['late_fee_fixed_amount'] = '10.00'
    financiera.save()
    loan = _prestamo_usd_vencido(loan_factory)

    # La financiera deja de prestar en US$ (sus montos se conservan).
    financiera.supported_currencies = []
    financiera.save()

    Command()._calculate_late_fees_for_tenant(financiera)
    cuota = loan.payment_schedules.get(installment_number=1)
    assert cuota.late_fee_amount == Money(D('10.00'), 'USD')

    debe = cuota.total_amount.amount + cuota.late_fee_amount.amount
    resp = auth_client.post('/api/loans/payments/', {
        'loan': str(loan.id), 'amount': str(debe), 'amount_currency': 'USD',
        'payment_method': 'cash', 'payment_date': str(timezone.localdate()),
    }, format='json')
    assert resp.status_code == 201, resp.content
    pago = LoanPayment.objects.filter(loan=loan).latest('created_at')
    assert pago.amount == Money(debe, 'USD')
    cuota.refresh_from_db()
    assert cuota.status == 'paid'


def _mora_fija_rd_500(financiera, usd_mora):
    financiera.late_fee_type = 'fixed'
    financiera.late_fee_frequency = 'one_time'
    financiera.grace_period_days = 0
    financiera.late_fee_fixed_amount = Money(D('500'), 'DOP')
    if usd_mora == 'sin entrada':
        financiera.currency_limits = {}
    else:
        financiera.currency_limits['USD']['late_fee_fixed_amount'] = usd_mora
    financiera.save()


@pytest.mark.parametrize('usd_mora', [None, '0.00', 'sin entrada'])
def test_mora_fija_sin_monto_en_su_moneda_no_cobra(financiera, loan_factory, usd_mora):
    """Ni la columna (RD$ 500) ni Constance se cobran en US$: sin monto en US$ no hay cargo fijo."""
    from constance.test import override_config

    from apps.loans.management.commands.calculate_late_fees import Command

    _mora_fija_rd_500(financiera, usd_mora)
    loan = _prestamo_usd_vencido(loan_factory)
    en_dop = _prestamo_usd_vencido(loan_factory, moneda='DOP')
    with override_config(LATE_PAYMENT_FEE=750):
        Command()._calculate_late_fees_for_tenant(financiera)
    assert loan.payment_schedules.get(installment_number=1).late_fee_amount == Money(D('0.00'), 'USD')
    # La moneda por defecto sigue igual que hoy.
    assert en_dop.payment_schedules.get(installment_number=1).late_fee_amount == Money(D('500.00'), 'DOP')


def test_mora_fija_cero_en_la_moneda_por_defecto_sigue_con_constance(financiera, loan_factory):
    from constance.test import override_config

    from apps.loans.management.commands.calculate_late_fees import Command

    _mora_fija_rd_500(financiera, '10.00')
    financiera.late_fee_fixed_amount = Money(D('0'), 'DOP')
    financiera.save()
    en_dop = _prestamo_usd_vencido(loan_factory, moneda='DOP')
    with override_config(LATE_PAYMENT_FEE=750):
        Command()._calculate_late_fees_for_tenant(financiera)
    assert en_dop.payment_schedules.get(installment_number=1).late_fee_amount == Money(D('750.00'), 'DOP')


def test_prestamo_dop_vivo_tras_pasar_la_moneda_por_defecto_a_usd(auth_client, financiera, loan_factory):
    """DOP → USD sin admitir DOP: los préstamos en RD$ siguen con los montos guardados en RD$."""
    from django.db import connection

    from apps.loans.management.commands.calculate_late_fees import Command

    _mora_fija_rd_500(financiera, '10.00')
    financiera.require_guarantor = True
    financiera.guarantor_required_above = Money(D('100000'), 'DOP')
    financiera.currency_limits['USD']['guarantor_required_above'] = '2000.00'
    financiera.save()
    vencido = _prestamo_usd_vencido(loan_factory, moneda='DOP')
    chico = loan_factory(status='pending', principal_amount=Money(D('2500'), 'DOP'))
    grande = loan_factory(status='pending', principal_amount=Money(D('150000'), 'DOP'))

    resp = auth_client.patch('/api/tenants/settings/', {
        'default_currency': 'USD', 'supported_currencies': [],
    }, format='json')
    assert resp.status_code == 200, resp.content
    financiera.refresh_from_db()
    connection.set_tenant(financiera)  # la vista deja la conexión con un FakeTenant del schema
    assert financiera.default_currency == 'USD'
    assert financiera.late_fee_fixed_amount == Money(D('10.00'), 'USD')
    assert financiera.guarantor_required_above == Money(D('2000.00'), 'USD')
    assert financiera.currency_limits['DOP']['late_fee_fixed_amount'] == '500.00'

    Command()._calculate_late_fees_for_tenant(financiera)
    assert vencido.payment_schedules.get(installment_number=1).late_fee_amount == Money(D('500.00'), 'DOP')

    # Umbral de garante en RD$ (100,000), no el de la columna en US$ (2,000).
    validate_approval(chico)
    with pytest.raises(ValidationError) as exc:
        validate_approval(grande)
    assert 'guarantor' in exc.value.detail


def _sin_moneda(customer):
    """El cuerpo del préstamo nuevo del front: montos sin `*_currency`."""
    return {
        'customer': str(customer.id), 'loan_type': 'personal',
        'principal_amount': '1000.00', 'interest_rate': '3.00', 'interest_type': 'french',
        'term_months': 12, 'payment_frequency': 'monthly', 'payment_amount': '100.00',
    }


@pytest.mark.parametrize('moneda', ['USD', 'DOP'])
def test_prestamo_sin_moneda_va_en_la_moneda_por_defecto(auth_client, financiera, customer_factory, moneda):
    """Sin `principal_amount_currency` el préstamo va en la moneda por defecto de la financiera
    (no en el DOP del modelo): con USD por defecto y DOP no admitida no da «no presta en RD$»."""
    from apps.loans.models import Loan
    from apps.loans.services.contracts import seed_system_templates

    seed_system_templates()
    financiera.default_currency = moneda
    financiera.allow_multiple_currencies = False
    financiera.supported_currencies = []
    financiera.currency_limits = {}
    financiera.min_loan_amount = Money(D('0'), moneda)
    financiera.save()

    resp = auth_client.post('/api/loans/', _sin_moneda(customer_factory()), format='json')
    assert resp.status_code == 201, resp.content
    loan = Loan.objects.get(pk=resp.json()['id'])
    assert loan.principal_amount == Money(D('1000.00'), moneda)
    assert loan.payment_amount.currency.code == moneda
