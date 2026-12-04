"""Ingreso mensual del garante: se escribe y se lee como número en DOP; "" es nulo."""

from decimal import Decimal

import pytest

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
