"""Tarea 3 (moneda, parte 2): el tablero de mora totaliza por moneda y cada fila lleva la suya."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.loans.tests.test_portfolio_service import prestamo  # noqa: F401 (fixture)

D = Decimal
URL = '/api/loans/overdue-board/'


def _a_usd(loan):
    from apps.loans.models import Loan

    Loan.objects.filter(pk=loan.pk).update(principal_amount_currency='USD', outstanding_balance_currency='USD')


@pytest.fixture
def dos_monedas(prestamo, auth_client, policy):  # noqa: F811
    hoy = timezone.localdate()
    dop = prestamo(hoy - timedelta(days=10))
    usd = prestamo(hoy - timedelta(days=40))
    _a_usd(usd)
    return dop, usd


def test_resumen_totaliza_por_moneda_y_cada_fila_lleva_la_suya(dos_monedas, auth_client):
    dop, usd = dos_monedas

    data = auth_client.get(URL).json()

    resumen = data['resumen']
    assert resumen['vencido'] == {'DOP': '1240.00', 'USD': '2480.00'}
    assert list(resumen['saldo_en_riesgo']) == ['DOP', 'USD']
    assert resumen['mora'] == {}
    assert resumen['cuotas_vencidas'] == 3
    monedas = {f['id']: f['moneda'] for f in data['results']}
    assert monedas == {str(dop.id): 'DOP', str(usd.id): 'USD'}


def test_pct_cartera_usa_solo_la_cartera_de_cada_moneda(dos_monedas, prestamo, auth_client):  # noqa: F811
    # Cartera sana extra en DOP: baja el % de DOP pero no toca el de USD (toda su cartera está en mora).
    prestamo(timezone.localdate() + timedelta(days=5))

    pct = auth_client.get(URL).json()['resumen']['pct_cartera']

    assert pct['USD'] == 100.0
    assert 0 < pct['DOP'] < 100
    assert set(pct) == {'DOP', 'USD'}


def test_financiera_con_mora_solo_en_usd_no_muestra_dop(prestamo, auth_client, policy):  # noqa: F811
    _a_usd(prestamo(timezone.localdate() - timedelta(days=10)))

    resumen = auth_client.get(URL).json()['resumen']

    assert list(resumen['vencido']) == ['USD']
    assert list(resumen['saldo_en_riesgo']) == ['USD']
