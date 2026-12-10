"""Cierre de caja: esperado y diferencia sólo en la moneda de la sesión; el resto sale aparte."""

from decimal import Decimal

import pytest
from moneyed import Money
from rest_framework.test import APIClient

from apps.cashbox.models import CashMovement, CashRegister, CashSession
from apps.cashbox.serializers import CashSessionSerializer

pytestmark = pytest.mark.django_db


@pytest.fixture
def cajero(user_factory):
    return user_factory(role="cashier")


@pytest.fixture
def cliente(cajero):
    c = APIClient(HTTP_HOST="tenant.test.localhost")
    c.force_authenticate(user=cajero)
    return c


@pytest.fixture
def sesion_dop(tenant_schema, cajero):
    caja = CashRegister.objects.create(name="Caja principal", code="CAJA-MON-01")
    return CashSession.objects.create(
        register=caja, cashier=cajero, opening_balance=Money(Decimal("1000.00"), "DOP"),
    )


def _mov(sesion, tipo, monto, moneda, categoria="loan_payment"):
    return CashMovement.objects.create(
        session=sesion, movement_type=tipo, category=categoria,
        amount=Money(Decimal(monto), moneda), description="Prueba",
    )


def test_cobro_en_usd_no_entra_en_el_esperado_y_sale_aparte(cliente, sesion_dop):
    _mov(sesion_dop, "inflow", "500.00", "DOP")
    _mov(sesion_dop, "outflow", "200.00", "DOP", "expense")
    _mov(sesion_dop, "inflow", "100.00", "USD")

    resp = cliente.post(f"/api/cashbox/sessions/{sesion_dop.id}/close/", {"closing_balance": "1300.00"}, format="json")
    assert resp.status_code == 200, resp.content
    sesion_dop.refresh_from_db()
    assert sesion_dop.expected_balance == Money(Decimal("1300.00"), "DOP")
    assert sesion_dop.difference == Money(Decimal("0.00"), "DOP")
    assert resp.json()["otras_monedas"] == {"USD": "100.00"}


def test_cierre_y_resumen_con_entrada_y_salida_en_usd_dan_el_neto_aparte(cliente, sesion_dop):
    _mov(sesion_dop, "inflow", "500.00", "DOP")
    _mov(sesion_dop, "inflow", "100.00", "USD")
    _mov(sesion_dop, "outflow", "30.00", "USD", "loan_disbursement")

    resumen = cliente.get(f"/api/cashbox/sessions/{sesion_dop.id}/summary/").json()
    assert resumen["expected_balance"] == 1500.0
    assert resumen["total_inflows"] == 500.0 and resumen["total_outflows"] == 0.0
    assert resumen["otras_monedas"] == {"USD": "70.00"}

    resp = cliente.post(f"/api/cashbox/sessions/{sesion_dop.id}/close/", {"closing_balance": "1500.00"}, format="json")
    assert resp.status_code == 200, resp.content
    sesion_dop.refresh_from_db()
    assert sesion_dop.expected_balance == Money(Decimal("1500.00"), "DOP")
    assert sesion_dop.difference == Money(Decimal("0.00"), "DOP")
    assert resp.json()["otras_monedas"] == {"USD": "70.00"}


def test_cierre_con_salida_neta_en_usd_no_descuadra(cliente, sesion_dop):
    _mov(sesion_dop, "inflow", "20.00", "USD")
    _mov(sesion_dop, "outflow", "50.00", "USD", "loan_disbursement")

    resp = cliente.post(f"/api/cashbox/sessions/{sesion_dop.id}/close/", {"closing_balance": "1000.00"}, format="json")
    assert resp.status_code == 200, resp.content
    sesion_dop.refresh_from_db()
    assert sesion_dop.expected_balance == Money(Decimal("1000.00"), "DOP")
    assert sesion_dop.difference == Money(Decimal("0.00"), "DOP")
    assert resp.json()["otras_monedas"] == {"USD": "-30.00"}


def test_totales_de_la_sesion_sin_otras_monedas(sesion_dop):
    _mov(sesion_dop, "inflow", "500.00", "DOP")
    _mov(sesion_dop, "inflow", "100.00", "USD")
    _mov(sesion_dop, "outflow", "30.00", "USD", "loan_disbursement")
    _mov(sesion_dop, "outflow", "50.00", "DOP", "expense")

    assert sesion_dop.total_inflows == Decimal("500.00")
    assert sesion_dop.total_outflows == Decimal("50.00")
    # Lo que queda en la gaveta en cada otra moneda: entradas menos salidas.
    assert sesion_dop.otras_monedas == {"USD": "70.00"}
    data = CashSessionSerializer(sesion_dop).data
    assert data["otras_monedas"] == {"USD": "70.00"}


def test_resumen_de_la_sesion_separa_las_monedas(cliente, sesion_dop):
    _mov(sesion_dop, "inflow", "500.00", "DOP")
    _mov(sesion_dop, "inflow", "100.00", "USD")

    data = cliente.get(f"/api/cashbox/sessions/{sesion_dop.id}/summary/").json()
    assert data["total_inflows"] == 500.0
    assert data["expected_balance"] == 1500.0
    assert data["inflows_by_category"] == [{"category": "loan_payment", "total": 500.0}]
    assert data["otras_monedas"] == {"USD": "100.00"}
    assert data["currency"] == "DOP"


def test_sesion_de_una_sola_moneda_no_trae_otras(cliente, sesion_dop):
    _mov(sesion_dop, "inflow", "500.00", "DOP")

    data = cliente.get(f"/api/cashbox/sessions/{sesion_dop.id}/summary/").json()
    assert data["otras_monedas"] == {}
    assert data["expected_balance"] == 1500.0
    resp = cliente.post(f"/api/cashbox/sessions/{sesion_dop.id}/close/", {"closing_balance": "1500.00"}, format="json")
    assert resp.json()["otras_monedas"] == {}
