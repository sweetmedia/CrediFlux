"""Montos de la política por moneda (F4b, decisión 5a): `Tenant.currency_limits`.

Los montos de la moneda por defecto siguen en sus columnas; los de las demás monedas
admitidas van en `currency_limits`. El PATCH de la configuración los valida y, al cambiar
la moneda por defecto, los mueve.
"""
import copy
from decimal import Decimal

import pytest
from moneyed import Money

from apps.tenants.currency import (
    CAMPOS_MONTO_POR_MONEDA,
    SIMBOLOS_MONEDA,
    MonedaNoAdmitida,
    monedas_admitidas,
    montos_politica,
)
from apps.tenants.models import Tenant

pytestmark = pytest.mark.django_db

URL = '/api/tenants/settings/'
D = Decimal


@pytest.fixture
def financiera(tenant):
    """El tenant de la sesión (el mismo objeto que `user.tenant`): se restaura al terminar."""
    campos = [f.attname for f in Tenant._meta.concrete_fields]
    antes = {c: copy.deepcopy(getattr(tenant, c)) for c in campos}
    yield tenant
    for c, v in antes.items():
        setattr(tenant, c, v)


def _con_usd(t, **usd):
    t.default_currency = 'DOP'
    t.allow_multiple_currencies = True
    t.supported_currencies = ['USD']
    t.currency_limits = {'USD': {c: usd.get(c) for c in CAMPOS_MONTO_POR_MONEDA}}
    t.save()
    return t


def test_constantes():
    assert SIMBOLOS_MONEDA == {'DOP': 'RD$', 'USD': 'US$', 'EUR': '€', 'GBP': '£'}
    assert CAMPOS_MONTO_POR_MONEDA == (
        'min_loan_amount', 'max_loan_amount', 'guarantor_required_above', 'collateral_required_above',
        'auto_approval_max_amount', 'enhanced_verification_amount', 'late_fee_fixed_amount',
    )
    field = Tenant._meta.get_field('currency_limits')
    assert field.default is dict and field.blank


def test_monedas_admitidas_y_montos(financiera):
    t = financiera
    t.min_loan_amount = Money(D('5000'), 'DOP')
    t.allow_multiple_currencies = False
    t.supported_currencies = ['USD']
    assert monedas_admitidas(t) == ['DOP']
    with pytest.raises(MonedaNoAdmitida):
        montos_politica(t, 'USD')

    _con_usd(t, min_loan_amount='500.00')
    t.supported_currencies = ['DOP', 'USD']  # la de por defecto repetida no se duplica
    assert monedas_admitidas(t) == ['DOP', 'USD']
    assert montos_politica(t, 'DOP')['min_loan_amount'] == D('5000')
    usd = montos_politica(t, 'USD')
    assert usd['min_loan_amount'] == D('500.00')
    assert usd['max_loan_amount'] is None
    assert set(usd) == set(CAMPOS_MONTO_POR_MONEDA)
    with pytest.raises(MonedaNoAdmitida):
        montos_politica(t, 'EUR')


def test_la_api_expone_currency_limits(auth_client, financiera):
    _con_usd(financiera, min_loan_amount='500.00')
    data = auth_client.get(URL).json()
    assert data['currency_limits']['USD']['min_loan_amount'] == '500.00'


def test_patch_guarda_currency_limits(auth_client, financiera):
    resp = auth_client.patch(URL, {
        'allow_multiple_currencies': True,
        'supported_currencies': ['USD'],
        'currency_limits': {'USD': {'min_loan_amount': '500', 'max_loan_amount': None}},
    }, format='json')
    assert resp.status_code == 200, resp.content
    t = Tenant.objects.get(pk=financiera.pk)
    assert t.currency_limits['USD']['min_loan_amount'] == '500.00'
    assert t.currency_limits['USD']['max_loan_amount'] is None
    assert montos_politica(t, 'USD')['min_loan_amount'] == D('500.00')


@pytest.mark.parametrize('cuerpo,mensaje', [
    ({'currency_limits': {'XYZ': {'min_loan_amount': '10'}}}, 'Moneda no reconocida: XYZ.'),
    ({'supported_currencies': ['XYZ']}, 'Moneda no reconocida: XYZ.'),
    (
        {'currency_limits': {'USD': {'min_loan_amount': '900', 'max_loan_amount': '500'}}},
        'En US$, el monto mínimo no puede ser mayor que el máximo.',
    ),
    ({'currency_limits': {'USD': {'guarantor_required_above': '-1'}}}, 'En US$, el monto no puede ser negativo.'),
    (
        {'late_fee_type': 'fixed', 'late_fee_fixed_amount': '500',
         'currency_limits': {'USD': {'late_fee_fixed_amount': None}}},
        'Falta el monto de mora en US$.',
    ),
])
def test_patch_valida_currency_limits(auth_client, financiera, cuerpo, mensaje):
    body = {'allow_multiple_currencies': True, 'supported_currencies': ['USD'], **cuerpo}
    resp = auth_client.patch(URL, body, format='json')
    assert resp.status_code == 400, resp.content
    errores = resp.json()
    clave = 'supported_currencies' if 'supported_currencies' in cuerpo else 'currency_limits'
    assert mensaje in str(errores[clave])


def test_cambiar_moneda_por_defecto_mueve_montos(auth_client, financiera):
    t = _con_usd(financiera, min_loan_amount='500.00', max_loan_amount='20000.00', late_fee_fixed_amount='10.00')
    t.min_loan_amount = Money(D('5000'), 'DOP')
    t.max_loan_amount = Money(D('200000'), 'DOP')
    t.late_fee_type = 'fixed'
    t.late_fee_fixed_amount = Money(D('500'), 'DOP')
    t.save()

    resp = auth_client.patch(URL, {'default_currency': 'USD', 'supported_currencies': ['DOP']}, format='json')
    assert resp.status_code == 200, resp.content

    t = Tenant.objects.get(pk=financiera.pk)
    assert t.default_currency == 'USD'
    assert t.currency_symbol == 'US$'
    assert 'USD' not in t.currency_limits
    assert t.currency_limits['DOP']['min_loan_amount'] == '5000.00'
    assert t.currency_limits['DOP']['max_loan_amount'] == '200000.00'
    assert t.currency_limits['DOP']['late_fee_fixed_amount'] == '500.00'
    assert t.min_loan_amount == Money(D('500.00'), 'USD')
    assert t.max_loan_amount == Money(D('20000.00'), 'USD')
    assert t.late_fee_fixed_amount == Money(D('10.00'), 'USD')
    assert t.guarantor_required_above is None
    assert t.guarantor_required_above_currency == 'USD'
    assert montos_politica(t, 'DOP')['min_loan_amount'] == D('5000.00')
    assert montos_politica(t, 'USD')['min_loan_amount'] == D('500.00')


def test_cambiar_moneda_sin_mora_en_la_nueva_400(auth_client, financiera):
    t = financiera
    t.late_fee_type = 'fixed'
    t.late_fee_fixed_amount = Money(D('500'), 'DOP')
    t.save()
    resp = auth_client.patch(URL, {'default_currency': 'EUR'}, format='json')
    assert resp.status_code == 400, resp.content
    assert 'Falta el monto de mora en €.' in str(resp.json()['late_fee_fixed_amount'])
    assert Tenant.objects.get(pk=t.pk).default_currency == 'DOP'


def test_currency_symbol_sale_de_la_moneda_por_defecto(auth_client, financiera):
    resp = auth_client.patch(URL, {'currency_symbol': '$$'}, format='json')
    assert resp.status_code == 200, resp.content
    assert Tenant.objects.get(pk=financiera.pk).currency_symbol == 'RD$'


def test_quitar_moneda_conserva_sus_montos(auth_client, financiera):
    _con_usd(financiera, min_loan_amount='500.00')
    resp = auth_client.patch(URL, {'supported_currencies': []}, format='json')
    assert resp.status_code == 200, resp.content
    t = Tenant.objects.get(pk=financiera.pk)
    assert monedas_admitidas(t) == ['DOP']
    assert t.currency_limits['USD']['min_loan_amount'] == '500.00'
