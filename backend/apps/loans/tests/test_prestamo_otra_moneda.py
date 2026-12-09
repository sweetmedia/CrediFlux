"""Préstamo nuevo en otra moneda admitida: se guarda en ella y se valida con SUS topes."""
import copy
from decimal import Decimal

import pytest
from moneyed import Money

from apps.loans.models import Loan
from apps.loans.services.contracts import seed_system_templates
from apps.tenants.currency import CAMPOS_MONTO_POR_MONEDA
from apps.tenants.models import Tenant

pytestmark = pytest.mark.django_db
D = Decimal


@pytest.fixture
def financiera(tenant_schema):
    """DOP por defecto (sin tope) + USD con tope de US$ 5,000; se restaura al terminar."""
    t = tenant_schema
    campos = [f.attname for f in Tenant._meta.concrete_fields]
    antes = {c: copy.deepcopy(getattr(t, c)) for c in campos}
    t.default_currency = 'DOP'
    t.allow_multiple_currencies = True
    t.supported_currencies = ['USD']
    t.min_loan_amount = Money(D('0'), 'DOP')
    t.max_loan_amount = None
    t.min_interest_rate = t.max_interest_rate = None
    t.min_loan_term_months = 1
    t.max_loan_term_months = 600
    t.max_active_loans_per_customer = 99
    usd = {c: None for c in CAMPOS_MONTO_POR_MONEDA}
    usd['max_loan_amount'] = '5000.00'
    t.currency_limits = {'USD': usd}
    t.save()
    seed_system_templates()
    yield t
    for c, v in antes.items():
        setattr(t, c, v)
    t.save()


def _cuerpo(customer, monto, **extra):
    """El cuerpo del asistente: la moneda va en `principal_amount_currency`."""
    return {
        'customer': str(customer.id), 'loan_type': 'personal',
        'principal_amount': monto, 'interest_rate': '3.00', 'interest_type': 'french',
        'term_months': 12, 'payment_frequency': 'monthly', 'payment_amount': '100.00',
        **extra,
    }


def test_crea_en_usd_y_la_cuota_va_en_usd(auth_client, financiera, customer_factory):
    resp = auth_client.post(
        '/api/loans/', _cuerpo(customer_factory(), '4000.00', principal_amount_currency='USD'), format='json',
    )
    assert resp.status_code == 201, resp.content
    loan = Loan.objects.get(pk=resp.json()['id'])
    assert loan.principal_amount == Money(D('4000.00'), 'USD')
    assert loan.payment_amount.currency.code == 'USD'


def test_usd_sobre_su_tope_da_400_con_us(auth_client, financiera, customer_factory):
    resp = auth_client.post(
        '/api/loans/', _cuerpo(customer_factory(), '6000.00', principal_amount_currency='USD'), format='json',
    )
    assert resp.status_code == 400, resp.content
    mensaje = resp.json()['principal_amount'][0]
    assert 'US$ 5,000.00' in mensaje
    assert 'RD$' not in mensaje


def test_el_mismo_monto_en_dop_no_tiene_tope(auth_client, financiera, customer_factory):
    resp = auth_client.post(
        '/api/loans/', _cuerpo(customer_factory(), '6000.00', principal_amount_currency='DOP'), format='json',
    )
    assert resp.status_code == 201, resp.content
    assert Loan.objects.get(pk=resp.json()['id']).principal_amount == Money(D('6000.00'), 'DOP')


def test_moneda_no_admitida_400(auth_client, financiera, customer_factory):
    resp = auth_client.post(
        '/api/loans/', _cuerpo(customer_factory(), '1000.00', principal_amount_currency='EUR'), format='json',
    )
    assert resp.status_code == 400, resp.content
    assert resp.json()['principal_amount'] == ['La financiera no presta en €.']


def test_cuota_en_otra_moneda_que_el_monto_400(auth_client, financiera, customer_factory):
    resp = auth_client.post(
        '/api/loans/',
        _cuerpo(customer_factory(), '1000.00', principal_amount_currency='USD', payment_amount_currency='DOP'),
        format='json',
    )
    assert resp.status_code == 400, resp.content
    assert resp.json()['payment_amount'] == ['El préstamo es en US$; la cuota va en esa moneda.']
