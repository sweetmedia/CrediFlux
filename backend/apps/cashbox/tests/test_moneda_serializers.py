"""Caja: movimientos y sesiones exponen `currency`."""

from decimal import Decimal

import pytest
from moneyed import Money

from apps.cashbox.models import CashMovement, CashRegister, CashSession
from apps.cashbox.serializers import CashMovementSerializer, CashSessionSerializer


@pytest.fixture
def sesion_usd(tenant_schema, user_factory):
    caja = CashRegister.objects.create(name="Caja USD", code="CAJA-USD-01")
    return CashSession.objects.create(
        register=caja, cashier=user_factory(role="cashier"),
        opening_balance=Money(Decimal("100.00"), "USD"),
    )


@pytest.mark.django_db
def test_sesion_expone_su_moneda(sesion_usd):
    assert CashSessionSerializer(sesion_usd).data["currency"] == "USD"


@pytest.mark.django_db
def test_movimiento_expone_su_moneda(sesion_usd):
    mov = CashMovement.objects.create(
        session=sesion_usd, movement_type="in", category="other",
        amount=Money(Decimal("20.00"), "USD"), description="Prueba",
    )
    assert CashMovementSerializer(mov).data["currency"] == "USD"


@pytest.fixture
def financiera_usd(tenant_schema):
    antes = tenant_schema.default_currency
    tenant_schema.default_currency = "USD"
    tenant_schema.save()
    yield tenant_schema
    tenant_schema.default_currency = antes
    tenant_schema.save()


@pytest.mark.django_db
def test_caja_abre_y_cierra_en_la_moneda_por_defecto_de_la_financiera(financiera_usd, user_factory):
    from rest_framework.test import APIClient

    cliente = APIClient(HTTP_HOST="tenant.test.localhost")
    cliente.force_authenticate(user=user_factory(role="cashier"))
    caja = CashRegister.objects.create(name="Caja", code="CAJA-USD-02")

    resp = cliente.post(
        "/api/cashbox/sessions/open/",
        {"register": str(caja.id), "opening_balance": "100.00"}, format="json",
    )
    assert resp.status_code == 201, resp.content
    assert resp.json()["currency"] == "USD"
    sesion = CashSession.objects.get(pk=resp.json()["id"])
    assert sesion.opening_balance == Money(Decimal("100.00"), "USD")

    resp = cliente.post(
        "/api/cashbox/movements/",
        {"session": str(sesion.id), "movement_type": "inflow", "category": "other_income",
         "amount": "20.00", "description": "Manual"},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    assert CashMovement.objects.get(session=sesion).amount == Money(Decimal("20.00"), "USD")

    resp = cliente.post(f"/api/cashbox/sessions/{sesion.id}/close/", {"closing_balance": "125.00"}, format="json")
    assert resp.status_code == 200, resp.content
    sesion.refresh_from_db()
    assert sesion.closing_balance == Money(Decimal("125.00"), "USD")
    assert sesion.expected_balance == Money(Decimal("120.00"), "USD")
    assert sesion.difference == Money(Decimal("5.00"), "USD")
