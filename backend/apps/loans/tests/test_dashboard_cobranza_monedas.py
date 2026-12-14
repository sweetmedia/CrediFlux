"""Tarea 5 (moneda, parte 2): el dashboard de Cobranza totaliza por moneda y sus gráficos y
tablas se ven de una moneda a la vez (`?moneda=`, `moneda`, `monedas`)."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.loans.tests.test_collections_desk_service import _gestion
from apps.loans.tests.test_portfolio_service import prestamo  # noqa: F401 (fixture)

D = Decimal
URL = '/api/loans/dashboard/collections/'


def _a_usd(loan):
    from apps.loans.models import Loan

    Loan.objects.filter(pk=loan.pk).update(principal_amount_currency='USD', outstanding_balance_currency='USD')


@pytest.fixture
def dos_monedas(prestamo, auth_client, policy):  # noqa: F811
    """DOP: uno con 40 días de atraso y otro con 10. USD: uno con 40 días de atraso."""
    hoy = timezone.localdate()
    dop_40 = prestamo(hoy - timedelta(days=40))
    dop_10 = prestamo(hoy - timedelta(days=10))
    usd_40 = prestamo(hoy - timedelta(days=40))
    _a_usd(usd_40)
    return {'hoy': hoy, 'dop_40': dop_40, 'dop_10': dop_10, 'usd_40': usd_40}


def test_vencido_va_por_moneda_y_los_conteos_son_totales(dos_monedas, auth_client):
    data = auth_client.get(URL).json()

    # USD: las 2 cuotas vencidas del préstamo de 40 días; DOP: las de sus dos préstamos.
    assert list(data['vencido']['monto']) == ['DOP', 'USD']
    assert data['vencido']['monto']['USD'] == '2480.00'
    assert D(data['vencido']['monto']['DOP']) > D('2480.00')
    assert data['vencido']['prestamos'] == 3
    assert data['moneda'] == 'DOP'
    assert data['monedas'] == ['DOP', 'USD']


def test_mora_por_tramo_es_de_la_moneda_elegida_y_su_pct_es_dentro_de_ella(dos_monedas, auth_client):
    dop = auth_client.get(URL, {'moneda': 'DOP'}).json()['mora_por_tramo']
    usd = auth_client.get(URL, {'moneda': 'USD'}).json()['mora_por_tramo']

    assert sum(D(t['monto']) for t in usd) == D('2480.00')
    assert sum(t['cuotas'] for t in usd) == 2
    assert sum(D(t['pct']) for t in usd if t['pct']) == pytest.approx(D('100.0'), abs=D('0.2'))
    assert sum(D(t['monto']) for t in dop) == D(auth_client.get(URL).json()['vencido']['monto']['DOP'])


def test_cola_suma_en_juego_por_moneda_y_cada_fila_lleva_la_suya(dos_monedas, auth_client):
    cola = auth_client.get(URL).json()['cola']

    assert cola['total'] == 3
    assert list(cola['en_juego']) == ['DOP', 'USD']
    assert cola['en_juego']['USD'] == '2480.00'
    assert {f['loan_id']: f['moneda'] for f in cola['filas']} == {
        str(dos_monedas['dop_40'].id): 'DOP', str(dos_monedas['dop_10'].id): 'DOP',
        str(dos_monedas['usd_40'].id): 'USD',
    }


def test_alertas_suman_el_vencido_por_moneda_y_sus_filas_llevan_moneda(dos_monedas, auth_client):
    hoy = dos_monedas['hoy']
    for clave in ('dop_40', 'usd_40'):
        _gestion(dos_monedas[clave], hoy - timedelta(days=2), resultado='promise_to_pay', promise_date=hoy)

    alertas = auth_client.get(URL).json()['alertas']

    assert alertas['promesas_hoy']['cantidad'] == 2
    assert list(alertas['promesas_hoy']['vencido']) == ['DOP', 'USD']
    assert alertas['promesas_hoy']['vencido']['USD'] == '2480.00'
    assert {f['moneda'] for f in alertas['promesas_hoy']['filas']} == {'DOP', 'USD'}


def test_cuotas_de_hoy_y_eficiencia_son_de_la_moneda_elegida(prestamo, auth_client, policy):  # noqa: F811
    hoy = timezone.localdate()
    prestamo(hoy)
    usd = prestamo(hoy)
    _a_usd(usd)

    dop = auth_client.get(URL).json()
    en_usd = auth_client.get(URL, {'moneda': 'USD'}).json()

    # El conteo es total; las filas (y los montos), de la moneda elegida.
    assert dop['cuotas_hoy']['cuotas'] == 2 and [f['moneda'] for f in dop['cuotas_hoy']['filas']] == ['DOP']
    assert en_usd['cuotas_hoy']['cuotas'] == 2 and [f['moneda'] for f in en_usd['cuotas_hoy']['filas']] == ['USD']
    assert en_usd['eficiencia'] == en_usd['eficiencia_financiera']
    assert en_usd['eficiencia']['exigible'] == '1240.00'
    assert dop['eficiencia']['exigible'] == '1240.00'


def test_financiera_con_una_sola_moneda_se_ve_igual(prestamo, auth_client, policy):  # noqa: F811
    prestamo(timezone.localdate() - timedelta(days=10))

    data = auth_client.get(URL).json()

    assert data['moneda'] == 'DOP'
    assert data['monedas'] == ['DOP']
    assert list(data['vencido']['monto']) == ['DOP']
    assert list(data['cola']['en_juego']) == ['DOP']


def test_sin_datos_los_totales_van_vacios(auth_client):
    data = auth_client.get(URL).json()

    assert data['vencido']['monto'] == {}
    assert data['cola']['en_juego'] == {}
    assert data['monedas'] == ['DOP']


def test_sin_moneda_y_sin_datos_en_la_por_defecto_abre_en_la_primera_con_datos(prestamo, auth_client, policy):  # noqa: F811
    _a_usd(prestamo(timezone.localdate() - timedelta(days=40)))

    data = auth_client.get(URL).json()

    assert data['moneda'] == 'USD'
    assert data['monedas'] == ['DOP', 'USD']
    assert sum(D(t['monto']) for t in data['mora_por_tramo']) == D('2480.00')
    assert data['vencido']['monto'] == {'USD': '2480.00'}
    # Una moneda explícita se respeta aunque no tenga datos.
    assert auth_client.get(URL, {'moneda': 'DOP'}).json()['moneda'] == 'DOP'


def test_un_prestamo_rechazado_no_agrega_su_moneda(prestamo, loan_factory, auth_client, policy):  # noqa: F811
    prestamo(timezone.localdate() - timedelta(days=10))
    loan_factory(status='rejected', principal_amount=Money(D('5000.00'), 'USD'))

    assert auth_client.get(URL).json()['monedas'] == ['DOP']


def test_moneda_invalida_da_400(auth_client):
    assert auth_client.get(URL, {'moneda': 'usd'}).status_code == 400
