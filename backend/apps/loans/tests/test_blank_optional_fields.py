"""Fechas y números opcionales vacíos ("") se aceptan como nulos."""

import pytest


def _cliente(**extra):
    data = {
        "first_name": "Ana",
        "last_name": "Gómez",
        "date_of_birth": "1990-01-01",
        "email": "ana.blank@crediflux.test",
        "phone": "+18095550101",
        "address_line1": "Calle 1",
        "city": "Santo Domingo",
        "state": "DN",
        "id_type": "cedula",
        "id_number": "001-0000099-9",
    }
    data.update(extra)
    return data


@pytest.mark.django_db
def test_cliente_con_fecha_de_empleo_vacia_se_crea(auth_client):
    resp = auth_client.post(
        "/api/loans/customers/",
        _cliente(postal_code="10101", employment_start_date="", monthly_income="",
                 id_expiry_date="", credit_score=""),
        format="json",
    )
    assert resp.status_code == 201, resp.content
    assert resp.json()["employment_start_date"] is None
    from apps.loans.models import Customer
    c = Customer.objects.get(id=resp.json()["id"])
    assert c.employment_start_date is None
    assert c.credit_score is None


@pytest.mark.django_db
def test_prestamo_con_primer_pago_vacio_se_crea_con_fecha_nula(auth_client, customer_factory):
    from apps.loans.models import Loan
    from apps.loans.services.contracts import seed_system_templates

    seed_system_templates()
    resp = auth_client.post(
        "/api/loans/",
        {
            "customer": str(customer_factory().id),
            "loan_type": "personal",
            "principal_amount": "5000.00",
            "principal_amount_currency": "DOP",
            "interest_rate": "1.00",
            "interest_type": "flat",
            "term_months": 2,
            "payment_frequency": "monthly",
            "payment_amount": "0.01",
            "payment_amount_currency": "DOP",
            "first_payment_date": "",
            "application_date": "",
        },
        format="json",
    )
    assert resp.status_code == 201, resp.content
    assert Loan.objects.get(id=resp.json()["id"]).first_payment_date is None


@pytest.mark.django_db
def test_postal_code_y_pais_opcionales(auth_client):
    resp = auth_client.post("/api/loans/customers/", _cliente(), format="json")
    assert resp.status_code == 201, resp.content
    assert resp.json()["country"] == "DO"
