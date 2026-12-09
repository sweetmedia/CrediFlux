"""Los serializers de lectura exponen `currency`: la moneda de cada objeto, no la del tenant."""

from datetime import date
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.loans.models import Collateral, LateFeeWaiver, LoanPayment
from apps.loans.models_collections import CollectionContact
from apps.loans.serializers import (
    CollateralSerializer,
    CollectionContactSerializer,
    LateFeeWaiverSerializer,
    LoanPaymentDetailSerializer,
    LoanPaymentSerializer,
    LoanScheduleSerializer,
)


@pytest.fixture
def prestamo_usd(loan_factory):
    from apps.loans.views import LoanViewSet

    loan = loan_factory(
        principal_amount=Money(Decimal("1000.00"), "USD"),
        payment_amount=Money(Decimal("1.00"), "USD"),
        status="active",
    )
    LoanViewSet()._generate_payment_schedule(loan)
    loan.refresh_from_db()
    return loan


@pytest.fixture
def pago_usd(auth_client, prestamo_usd):
    resp = auth_client.post(
        "/api/loans/payments/",
        {"loan": str(prestamo_usd.id), "amount": "100.00", "payment_method": "cash"},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    return LoanPayment.objects.get(pk=resp.json()["id"])


@pytest.mark.django_db
def test_cuota_expone_su_moneda(prestamo_usd):
    cuota = prestamo_usd.payment_schedules.first()
    assert LoanScheduleSerializer(cuota).data["currency"] == "USD"


@pytest.mark.django_db
def test_pago_lista_y_detalle_exponen_su_moneda(pago_usd):
    assert LoanPaymentSerializer(pago_usd).data["currency"] == "USD"
    data = LoanPaymentDetailSerializer(pago_usd).data
    assert data["currency"] == "USD"
    assert data["allocations"]
    assert {ln["currency"] for ln in data["allocations"]} == {"USD"}


@pytest.mark.django_db
def test_garantia_expone_su_propia_moneda_aunque_el_prestamo_sea_de_otra(loan_factory):
    loan = loan_factory()  # DOP
    garantia = Collateral.objects.create(
        loan=loan, collateral_type="vehicle", estimated_value=Money(Decimal("5000.00"), "USD"),
    )
    assert CollateralSerializer(garantia).data["currency"] == "USD"
    otra = Collateral.objects.create(
        loan=loan, collateral_type="other", estimated_value=Money(Decimal("5000.00"), "DOP"),
    )
    assert CollateralSerializer(otra).data["currency"] == "DOP"


@pytest.mark.django_db
def test_condonacion_expone_su_moneda(prestamo_usd, user_factory):
    cuota = prestamo_usd.payment_schedules.first()
    w = LateFeeWaiver.objects.create(
        loan=prestamo_usd, schedule=cuota, amount=Money(Decimal("5.00"), "USD"), reason="Prueba",
    )
    assert LateFeeWaiverSerializer(w).data["currency"] == "USD"


@pytest.mark.django_db
def test_gestion_de_cobro_expone_la_moneda_de_la_promesa_o_la_del_prestamo(prestamo_usd):
    con_promesa = CollectionContact.objects.create(
        loan=prestamo_usd, customer=prestamo_usd.customer, contact_date=timezone.now(),
        contact_type="phone_call", outcome="promise_to_pay", promise_date=date(2026, 3, 10),
        promise_amount=Money(Decimal("250.00"), "USD"), notes="x",
    )
    sin_promesa = CollectionContact.objects.create(
        loan=prestamo_usd, customer=prestamo_usd.customer, contact_date=timezone.now(),
        contact_type="phone_call", outcome="no_answer", notes="x",
    )
    assert CollectionContactSerializer(con_promesa).data["currency"] == "USD"
    assert CollectionContactSerializer(sin_promesa).data["promise_amount"] is None
    assert CollectionContactSerializer(sin_promesa).data["currency"] == "USD"
