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
