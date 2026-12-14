"""GET /api/loans/policy-impact/: préstamos vivos que quedarían fuera de los topes nuevos (F4b)."""
from decimal import Decimal

import pytest
from moneyed import Money

from apps.loans.services.policy_impact import prestamos_fuera_de_topes

pytestmark = pytest.mark.django_db
D = Decimal
URL = '/api/loans/policy-impact/'


def _cliente(api_client, user):
    api_client.force_authenticate(user=user)
    return api_client


def test_cuenta_prestamos_vivos_por_encima_de_la_tasa_maxima(loan_factory, auth_client):
    loan_factory(status='active', interest_rate=D('5.00'))
    loan_factory(status='defaulted', interest_rate=D('5.00'))
    loan_factory(status='active', interest_rate=D('3.00'))
    loan_factory(status='paid_off', interest_rate=D('5.00'))

    resp = auth_client.get(URL, {'max_interest_rate': '4.5'})

    assert resp.status_code == 200, resp.content
    assert resp.json() == {'tasa': 2, 'monto': 0, 'plazo': 0}


def test_cuenta_por_debajo_de_la_tasa_minima(loan_factory, auth_client):
    loan_factory(status='active', interest_rate=D('1.00'))
    loan_factory(status='active', interest_rate=D('3.00'))
    assert auth_client.get(URL, {'min_interest_rate': '2'}).json()['tasa'] == 1


def test_variable_rd_usa_tasa_mensual_equivalente(loan_factory, auth_client):
    # 1.5 % por cuota quincenal = 1.5 × 2 cuotas/mes = 3 % mensual: crudo 1.5 < 2.5, equivalente 3 > 2.5.
    loan_factory(status='active', interest_type='variable_rd', payment_frequency='biweekly',
                 interest_rate=D('1.50'))
    assert auth_client.get(URL, {'max_interest_rate': '2.5'}).json()['tasa'] == 1


def test_monto_cuenta_solo_la_moneda_pedida(loan_factory, auth_client):
    loan_factory(status='active', principal_amount=Money(D('2000'), 'USD'))
    loan_factory(status='active', principal_amount=Money(D('50000'), 'DOP'))

    usd = auth_client.get(URL, {'currency': 'USD', 'max_loan_amount': '1000'}).json()
    dop = auth_client.get(URL, {'currency': 'DOP', 'max_loan_amount': '1000'}).json()
    sin_moneda = auth_client.get(URL, {'max_loan_amount': '1000'}).json()

    assert usd['monto'] == 1
    assert dop['monto'] == 1
    assert sin_moneda['monto'] == 1  # moneda por defecto = DOP
    assert auth_client.get(URL, {'currency': 'USD', 'min_loan_amount': '5000'}).json()['monto'] == 1
    assert auth_client.get(URL, {'currency': 'DOP', 'min_loan_amount': '5000'}).json()['monto'] == 0


def test_plazo_cuenta_por_debajo_y_por_encima(loan_factory, auth_client):
    loan_factory(status='active', term_months=3)
    loan_factory(status='active', term_months=12)
    loan_factory(status='active', term_months=36)

    resp = auth_client.get(URL, {'min_loan_term_months': '6', 'max_loan_term_months': '24'})

    assert resp.json() == {'tasa': 0, 'monto': 0, 'plazo': 2}


def test_servicio_none_es_sin_tope(loan_factory):
    loan_factory(status='active')
    vacio = dict(tasa_min=None, tasa_max=None, monto_min=None, monto_max=None, plazo_min=None, plazo_max=None)
    assert prestamos_fuera_de_topes(moneda='DOP', **vacio) == {'tasa': 0, 'monto': 0, 'plazo': 0}


@pytest.mark.parametrize('params,campo', [
    ({'max_interest_rate': 'abc'}, 'max_interest_rate'),
    ({'min_interest_rate': '5', 'max_interest_rate': '3'}, 'min_interest_rate'),
    ({'currency': 'XYZ'}, 'currency'),
    ({'max_loan_term_months': '1.5'}, 'max_loan_term_months'),
    ({'max_loan_amount': '1e999999'}, 'max_loan_amount'),
    ({'min_loan_amount': '1000000000000000'}, 'min_loan_amount'),
    ({'max_interest_rate': '1e999999'}, 'max_interest_rate'),
    ({'max_loan_term_months': '99999999999999999999'}, 'max_loan_term_months'),
    ({'min_loan_term_months': '1e999999'}, 'min_loan_term_months'),
    # Exponente muy negativo: Postgres da «value overflows numeric format» (antes 500).
    ({'max_loan_amount': '1e-999999'}, 'max_loan_amount'),
    ({'min_loan_amount': '0.001'}, 'min_loan_amount'),
    ({'max_interest_rate': '1e-999999'}, 'max_interest_rate'),
    ({'min_interest_rate': '2.125'}, 'min_interest_rate'),
])
def test_parametros_invalidos_400(auth_client, params, campo):
    resp = auth_client.get(URL, params)

    assert resp.status_code == 400
    mensaje = resp.json()[campo]
    assert isinstance(mensaje, str) and mensaje


def test_parametros_vacios_200_con_ceros(auth_client):
    resp = auth_client.get(URL, {'min_interest_rate': '', 'max_loan_amount': '', 'max_loan_term_months': ''})
    assert resp.status_code == 200
    assert resp.json() == {'tasa': 0, 'monto': 0, 'plazo': 0}


def test_impacto_exige_settings_view(api_client, user_factory, tenant_schema):
    """Todos los roles de fábrica ven la configuración: se prueba con un rol propio sin settings.view."""
    from apps.users.models import Role

    Role.objects.create(tenant=tenant_schema, key='solo-prestamos', name='Solo', permissions=['loans.view'])
    Role.objects.create(tenant=tenant_schema, key='ve-config', name='Config', permissions=['settings.view'])

    sin = _cliente(api_client, user_factory(role='solo-prestamos'))
    assert sin.get(URL).status_code == 403
    con = _cliente(api_client, user_factory(role='ve-config'))
    assert con.get(URL).status_code == 200


def test_tasas_y_montos_validos_con_decimales_200(auth_client):
    """Las tasas y montos con hasta 2 decimales (lo que guarda la política) siguen valiendo."""
    resp = auth_client.get(URL, {'min_interest_rate': '0.5', 'max_interest_rate': '12.75',
                                 'min_loan_amount': '100.50', 'max_loan_amount': '2500.500'})
    assert resp.status_code == 200, resp.content
