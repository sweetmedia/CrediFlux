"""Ingreso mensual del garante: se escribe y se lee como número en DOP; "" es nulo."""

from decimal import Decimal

import pytest
from moneyed import Money

from apps.loans.models_guarantors import Guarantor


def _body(loan, **extra):
    base = {
        "loan": str(loan.id), "first_name": "Pedro", "last_name": "Garante", "id_type": "cedula",
        "id_number": "00123451110", "phone": "+18095550001", "address": "Calle 2",
        "relationship": "friend",
    }
    base.update(extra)
    return base


@pytest.mark.django_db
def test_ingreso_del_garante_ida_y_vuelta(auth_client, customer_factory, loan_factory):
    loan = loan_factory(customer=customer_factory(), status="pending")
    resp = auth_client.post("/api/loans/guarantors/", _body(loan, monthly_income=60000.5), format="json")
    assert resp.status_code == 201, resp.content
    assert resp.json()["monthly_income"] == 60000.5

    garante = Guarantor.objects.get(pk=resp.json()["id"])
    assert garante.monthly_income.amount == Decimal("60000.50")
    assert str(garante.monthly_income.currency) == "DOP"

    detalle = auth_client.get(f"/api/loans/guarantors/{garante.id}/")
    assert detalle.json()["monthly_income"] == 60000.5


@pytest.mark.django_db
def test_ingreso_del_garante_vacio_es_nulo_y_negativo_se_rechaza(auth_client, customer_factory, loan_factory):
    loan = loan_factory(customer=customer_factory(), status="pending")
    resp = auth_client.post("/api/loans/guarantors/", _body(loan, monthly_income=""), format="json")
    assert resp.status_code == 201, resp.content
    assert resp.json()["monthly_income"] is None
    assert Guarantor.objects.get(pk=resp.json()["id"]).monthly_income is None

    resp = auth_client.post(
        "/api/loans/guarantors/", _body(loan, monthly_income=-1, id_number="00198765432"), format="json"
    )
    assert resp.status_code == 400
    assert "monthly_income" in resp.json()


@pytest.mark.django_db
def test_ingreso_del_garante_expone_su_moneda_y_se_guarda_en_la_por_defecto(
    auth_client, customer_factory, loan_factory, tenant_schema
):
    """El garante del asistente guarda el ingreso en la moneda por defecto de la financiera
    y la API la expone en `monthly_income_currency` (sólo lectura)."""
    antes = tenant_schema.default_currency
    tenant_schema.default_currency = "USD"
    tenant_schema.save()
    try:
        loan = loan_factory(customer=customer_factory(), status="pending")
        resp = auth_client.post(
            "/api/loans/guarantors/",
            _body(loan, monthly_income=1500, monthly_income_currency="EUR"),
            format="json",
        )
        assert resp.status_code == 201, resp.content
        assert resp.json()["monthly_income_currency"] == "USD"
        garante = Guarantor.objects.get(pk=resp.json()["id"])
        assert str(garante.monthly_income.currency) == "USD"
    finally:
        tenant_schema.default_currency = antes
        tenant_schema.save()


@pytest.mark.django_db
def test_cliente_expone_la_moneda_de_su_ingreso(auth_client, customer_factory):
    cliente = customer_factory(monthly_income=Money(Decimal("2500"), "USD"))
    detalle = auth_client.get(f"/api/loans/customers/{cliente.id}/")
    assert detalle.status_code == 200, detalle.content
    assert detalle.json()["monthly_income_currency"] == "USD"
    lista = auth_client.get("/api/loans/customers/")
    fila = next(r for r in lista.json().get("results", lista.json()) if r["id"] == str(cliente.id))
    assert fila["monthly_income_currency"] == "USD"


@pytest.mark.django_db
def test_prestamo_expone_su_moneda(auth_client, customer_factory, loan_factory):
    prestamo = loan_factory(customer=customer_factory(), status="pending")
    detalle = auth_client.get(f"/api/loans/{prestamo.id}/")
    assert detalle.status_code == 200, detalle.content
    assert detalle.json()["currency"] == str(prestamo.principal_amount.currency)
    lista = auth_client.get("/api/loans/")
    filas = lista.json().get("results", lista.json())
    assert next(r for r in filas if r["id"] == str(prestamo.id))["currency"] == str(prestamo.principal_amount.currency)
