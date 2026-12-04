"""Alta de cliente: ingreso mensual escribible, correo opcional, lugar de nacimiento y vivienda."""

from decimal import Decimal

import pytest

from apps.loans.models import Customer


def _body(**extra):
    base = {
        "first_name": "Ana", "last_name": "Ramírez Guzmán", "date_of_birth": "1988-03-12",
        "email": "ana@example.com", "phone": "+18095551234", "address_line1": "Calle 5 #12",
        "city": "Santiago", "state": "Santiago", "id_type": "cedula", "id_number": "00156789014",
    }
    base.update(extra)
    return base


@pytest.mark.django_db
def test_ingreso_mensual_se_guarda_y_se_lee_como_numero(auth_client):
    resp = auth_client.post("/api/loans/customers/", _body(monthly_income=25000.5), format="json")
    assert resp.status_code == 201, resp.content
    assert resp.json()["monthly_income"] == 25000.5

    cliente = Customer.objects.get(pk=resp.json()["id"])
    assert cliente.monthly_income.amount == Decimal("25000.50")
    assert str(cliente.monthly_income.currency) == "DOP"

    detalle = auth_client.get(f"/api/loans/customers/{cliente.id}/")
    assert detalle.json()["monthly_income"] == 25000.5

    resp = auth_client.patch(f"/api/loans/customers/{cliente.id}/", {"monthly_income": ""}, format="json")
    assert resp.status_code == 200, resp.content
    assert resp.json()["monthly_income"] is None
    cliente.refresh_from_db()
    assert cliente.monthly_income is None


@pytest.mark.django_db
def test_ingreso_mensual_negativo_se_rechaza(auth_client):
    resp = auth_client.post("/api/loans/customers/", _body(monthly_income=-1), format="json")
    assert resp.status_code == 400
    assert "monthly_income" in resp.json()


@pytest.mark.django_db
def test_cliente_sin_correo(auth_client):
    body = _body()
    del body["email"]
    resp = auth_client.post("/api/loans/customers/", body, format="json")
    assert resp.status_code == 201, resp.content
    assert resp.json()["email"] == ""
    assert Customer.objects.get(pk=resp.json()["id"]).email == ""

    resp = auth_client.post(
        "/api/loans/customers/", _body(email="", id_number="00112345678"), format="json"
    )
    assert resp.status_code == 201, resp.content


@pytest.mark.django_db
def test_lugar_de_nacimiento_y_tipo_de_vivienda(auth_client):
    resp = auth_client.post(
        "/api/loans/customers/",
        _body(birth_place="Santiago de los Caballeros, R.D.", housing_type="alquilada"),
        format="json",
    )
    assert resp.status_code == 201, resp.content
    cliente = Customer.objects.get(pk=resp.json()["id"])
    assert cliente.birth_place == "Santiago de los Caballeros, R.D."
    assert cliente.housing_type == "alquilada"
    assert resp.json()["housing_type"] == "alquilada"

    resp = auth_client.post(
        "/api/loans/customers/", _body(housing_type="hipotecada", id_number="00112345678"), format="json"
    )
    assert resp.status_code == 400
    assert "housing_type" in resp.json()
