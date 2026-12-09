"""La calculadora simula en cualquiera de las monedas que la financiera admite."""
import copy

import pytest
from reportlab import rl_config

from apps.tenants.models import Tenant

pytestmark = pytest.mark.django_db

CUERPO = {
    'principal_amount': '1000.00',
    'interest_rate': '3.5',
    'term': 6,
    'payment_frequency': 'monthly',
    'amortization_method': 'french',
    'legal_fees': '0',
    'legal_fees_condition': 'deducted',
    'start_date': '2027-01-05',
}


@pytest.fixture
def financiera(tenant_schema):
    """DOP por defecto + USD admitida; se restaura al terminar."""
    t = tenant_schema
    campos = [f.attname for f in Tenant._meta.concrete_fields]
    antes = {c: copy.deepcopy(getattr(t, c)) for c in campos}
    t.default_currency = 'DOP'
    t.allow_multiple_currencies = True
    t.supported_currencies = ['USD']
    t.save()
    yield t
    for c, v in antes.items():
        setattr(t, c, v)
    t.save()


def test_moneda_no_admitida_da_400(financiera, auth_client):
    r = auth_client.post('/api/loans/calculate/', {**CUERPO, 'currency': 'EUR'}, format='json')
    assert r.status_code == 400
    assert 'currency' in r.json()


def test_moneda_desconocida_da_400(financiera, auth_client):
    r = auth_client.post('/api/loans/calculate/', {**CUERPO, 'currency': 'XXX'}, format='json')
    assert r.status_code == 400


def test_moneda_admitida_o_ausente_calcula(financiera, auth_client):
    assert auth_client.post('/api/loans/calculate/', {**CUERPO, 'currency': 'USD'}, format='json').status_code == 200
    assert auth_client.post('/api/loans/calculate/', CUERPO, format='json').status_code == 200


def test_pdf_en_usd_dice_us_dolar(financiera, auth_client, monkeypatch):
    monkeypatch.setattr(rl_config, 'pageCompression', 0)
    r = auth_client.post('/api/loans/calculate/pdf/', {**CUERPO, 'currency': 'USD'}, format='json')
    assert r.status_code == 200, r.content
    texto = r.content.decode('latin-1')
    assert 'US$ 1,000.00' in texto
    assert 'RD$' not in texto


def test_pdf_con_moneda_no_admitida_da_400(financiera, auth_client):
    r = auth_client.post('/api/loans/calculate/pdf/', {**CUERPO, 'currency': 'EUR'}, format='json')
    assert r.status_code == 400
