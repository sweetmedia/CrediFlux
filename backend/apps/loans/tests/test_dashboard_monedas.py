"""Tarea 4 (moneda, parte 2): el dashboard de Gerencia totaliza por moneda y sus gráficos y
tablas se ven de una moneda a la vez (`?moneda=`, `moneda`, `monedas`)."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.loans.tests.test_portfolio_service import _pago, prestamo  # noqa: F401 (fixture)

D = Decimal
URL = '/api/loans/dashboard/manager/'


def _a_usd(loan):
    from apps.loans.models import Loan

    Loan.objects.filter(pk=loan.pk).update(principal_amount_currency='USD', outstanding_balance_currency='USD')


@pytest.fixture
def dos_monedas(prestamo, auth_client, policy):  # noqa: F811
    """DOP: dos préstamos (uno con 40 días de atraso y otro al día). USD: uno con 40 días de atraso."""
    hoy = timezone.localdate()
    dop_mora = prestamo(hoy - timedelta(days=40))
    dop_sano = prestamo(hoy + timedelta(days=5))
    usd_mora = prestamo(hoy - timedelta(days=40))
    _a_usd(usd_mora)
    return {'hoy': hoy, 'dop_mora': dop_mora, 'dop_sano': dop_sano, 'usd_mora': usd_mora}


def test_cartera_bruta_va_por_moneda_y_responde_moneda_y_monedas(dos_monedas, auth_client):
    data = auth_client.get(URL).json()

    assert data['cartera']['bruta'] == {'DOP': '24000.00', 'USD': '12000.00'}
    assert data['cartera']['prestamos'] == 3
    assert data['moneda'] == 'DOP'
    assert data['monedas'] == ['DOP', 'USD']


def test_con_moneda_usd_los_graficos_y_tablas_son_solo_de_usd(dos_monedas, auth_client):
    data = auth_client.get(URL, {'moneda': 'USD'}).json()

    assert data['moneda'] == 'USD'
    assert data['monedas'] == ['DOP', 'USD']
    por_tramo = {t['tramo']: t for t in data['antiguedad']}
    assert por_tramo['31_60']['prestamos'] == 1
    assert por_tramo['31_60']['saldo'] == '12000.00'
    assert por_tramo['al_dia']['prestamos'] == 0
    assert data['par']['30'] == {'pct': '100.0', 'saldo': '12000.00', 'prestamos': 1, 'clientes': 1}
    assert [t['tipo'] for t in data['por_tipo']] == ['personal']
    assert data['por_tipo'][0]['saldo'] == '12000.00'
    # Dos cuotas del préstamo en USD vencen hasta hoy; las de los préstamos en DOP no cuentan.
    assert sum(D(f['programado']) for f in data['programado_vs_cobrado']) == D('2480.00')
    # La cartera bruta del encabezado sigue siendo el total por moneda.
    assert data['cartera']['bruta'] == {'DOP': '24000.00', 'USD': '12000.00'}


def test_par_usa_solo_la_cartera_de_su_moneda(dos_monedas, auth_client):
    dop = auth_client.get(URL, {'moneda': 'DOP'}).json()
    usd = auth_client.get(URL, {'moneda': 'USD'}).json()

    # DOP: 12,000 con más de 30 días de 24,000 de cartera; no se mezcla con los US$.
    assert dop['par']['30']['pct'] == '50.0'
    assert dop['par']['30']['saldo'] == '12000.00'
    assert usd['par']['30']['pct'] == '100.0'
    pct_dop = {t['tramo']: t['pct'] for t in dop['antiguedad']}
    assert pct_dop['31_60'] == '50.0' and pct_dop['al_dia'] == '50.0'


def test_neto_se_calcula_por_moneda_y_puede_ser_negativo(prestamo, auth_client, policy):  # noqa: F811
    hoy = timezone.localdate()
    dop = prestamo(hoy - timedelta(days=5))
    _pago(auth_client, dop, '1240.00', hoy)
    usd = prestamo(hoy + timedelta(days=5), desembolso=hoy)
    _a_usd(usd)

    en_dop = auth_client.get(URL, {'moneda': 'DOP', 'period': 'today'}).json()['recaudado_vs_desembolsado']
    en_usd = auth_client.get(URL, {'moneda': 'USD', 'period': 'today'}).json()['recaudado_vs_desembolsado']

    assert en_dop == {'recaudado': '1240.00', 'desembolsado': '0.00', 'prestamos_nuevos': 0, 'neto': '1240.00'}
    assert en_usd == {'recaudado': '0.00', 'desembolsado': '12000.00', 'prestamos_nuevos': 1, 'neto': '-12000.00'}


def test_cuotas_de_hoy_se_filtran_por_moneda_y_cada_fila_lleva_la_suya(prestamo, auth_client, policy):  # noqa: F811
    hoy = timezone.localdate()
    prestamo(hoy)
    usd = prestamo(hoy)
    _a_usd(usd)

    dop = auth_client.get(URL).json()['cuotas_hoy']
    en_usd = auth_client.get(URL, {'moneda': 'USD'}).json()['cuotas_hoy']

    # El conteo es total (las dos cuotas de hoy); el monto y las filas, de la moneda elegida.
    assert dop['cuotas'] == 2 and dop['total'] == '1240.00'
    assert [f['moneda'] for f in dop['filas']] == ['DOP']
    assert en_usd['cuotas'] == 2 and en_usd['total'] == '1240.00'
    assert [f['moneda'] for f in en_usd['filas']] == ['USD']
    assert en_usd['filas'][0]['loan_id'] == str(usd.id)


def test_solicitudes_suman_por_moneda_y_cada_fila_lleva_la_suya(loan_factory, auth_client):
    pesos = loan_factory(status='pending', principal_amount=Money(D('50000.00'), 'DOP'))
    dolares = loan_factory(status='pending', principal_amount=Money(D('3000.00'), 'USD'))

    solicitudes = auth_client.get(URL).json()['solicitudes']

    assert solicitudes['cantidad'] == 2
    assert solicitudes['monto'] == {'DOP': '50000.00', 'USD': '3000.00'}
    assert {f['loan_id']: f['moneda'] for f in solicitudes['filas']} == {str(pesos.id): 'DOP', str(dolares.id): 'USD'}


def test_financiera_con_una_sola_moneda_se_ve_igual(prestamo, auth_client, policy):  # noqa: F811
    prestamo(timezone.localdate() - timedelta(days=10))

    data = auth_client.get(URL).json()

    assert data['moneda'] == 'DOP'
    assert data['monedas'] == ['DOP']
    assert data['cartera']['bruta'] == {'DOP': '12000.00'}


def test_financiera_con_prestamos_solo_en_usd_no_muestra_dop_en_el_total(prestamo, auth_client, policy):  # noqa: F811
    _a_usd(prestamo(timezone.localdate() - timedelta(days=10)))

    data = auth_client.get(URL).json()

    assert data['cartera']['bruta'] == {'USD': '12000.00'}
    assert data['moneda'] == 'USD'  # la por defecto no tiene datos: se abre en la que sí
    assert data['monedas'] == ['DOP', 'USD']  # la por defecto siempre va incluida


def test_sin_datos_el_total_va_vacio(auth_client):
    data = auth_client.get(URL).json()

    assert data['cartera']['bruta'] == {}
    assert data['solicitudes']['monto'] == {}
    assert data['monedas'] == ['DOP']


def test_moneda_invalida_da_400(auth_client):
    assert auth_client.get(URL, {'moneda': 'usd'}).status_code == 400
    assert auth_client.get(URL, {'moneda': 'DOLARES'}).status_code == 400


def test_el_peor_de_mora_sin_gestion_lleva_su_moneda(dos_monedas, prestamo, auth_client):  # noqa: F811
    usd = prestamo(timezone.localdate() - timedelta(days=70))
    _a_usd(usd)

    mora = auth_client.get(URL).json()['mora_sin_gestion']

    assert mora['cantidad'] == 3
    assert mora['peor']['loan_id'] == str(usd.id)
    assert mora['peor']['moneda'] == 'USD'


def test_sin_moneda_y_sin_datos_en_la_por_defecto_usa_la_primera_con_datos(prestamo, auth_client, policy):  # noqa: F811
    _a_usd(prestamo(timezone.localdate() - timedelta(days=40)))

    data = auth_client.get(URL).json()

    assert data['moneda'] == 'USD'
    assert data['monedas'] == ['DOP', 'USD']
    assert data['par']['30']['pct'] == '100.0'
    assert sum(D(f['programado']) for f in data['programado_vs_cobrado']) == D('2480.00')
    # Una moneda explícita se respeta aunque no tenga datos.
    assert auth_client.get(URL, {'moneda': 'DOP'}).json()['moneda'] == 'DOP'


def test_un_prestamo_rechazado_no_agrega_su_moneda(prestamo, loan_factory, auth_client, policy):  # noqa: F811
    prestamo(timezone.localdate() - timedelta(days=10))
    loan_factory(status='rejected', principal_amount=Money(D('5000.00'), 'USD'))

    assert auth_client.get(URL).json()['monedas'] == ['DOP']
