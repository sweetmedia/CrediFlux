"""Referencias del cliente, datos personales extra y teléfonos RD sin +1."""

import pytest
from rest_framework.test import APIClient

from apps.loans.models_references import CustomerReference


def _body(**extra):
    base = {
        "first_name": "Ana", "date_of_birth": "1990-05-01", "last_name": "Pérez", "email": "ana@example.com",
        "phone": "809-555-1234", "address_line1": "Calle 1", "city": "Santiago",
        "state": "Santiago", "id_type": "cedula", "id_number": "001-0000001-1",
    }
    base.update(extra)
    return base


@pytest.mark.django_db
def test_referencia_crud(auth_client, customer_factory):
    cliente = customer_factory()
    resp = auth_client.post(
        "/api/loans/customer-references/",
        {"customer": str(cliente.id), "full_name": "Juan Gómez", "phone": "829-555-0000",
         "relationship": "laboral"},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    ref_id = resp.json()["id"]
    assert resp.json()["phone"] == "+18295550000"
    assert resp.json()["relationship_display"] == "Laboral"

    resp = auth_client.get(f"/api/loans/customer-references/?customer={cliente.id}")
    body = resp.json()
    results = body["results"] if isinstance(body, dict) else body
    assert [r["id"] for r in results] == [ref_id]

    resp = auth_client.patch(
        f"/api/loans/customer-references/{ref_id}/", {"notes": "Jefe directo"}, format="json"
    )
    assert resp.status_code == 200
    assert CustomerReference.objects.get(pk=ref_id).notes == "Jefe directo"

    resp = auth_client.delete(f"/api/loans/customer-references/{ref_id}/")
    assert resp.status_code == 204
    assert not CustomerReference.objects.filter(pk=ref_id).exists()


@pytest.mark.django_db
def test_telefono_rd_sin_mas_uno_valido(auth_client):
    resp = auth_client.post("/api/loans/customers/", _body(), format="json")
    assert resp.status_code == 201, resp.content
    assert resp.json()["phone"] == "+18095551234"
    from apps.loans.models import Customer
    assert str(Customer.objects.get(pk=resp.json()["id"]).phone) == "+18095551234"


@pytest.mark.django_db
def test_cliente_guarda_estado_civil_sector_municipio(auth_client, customer_factory):
    cliente = customer_factory()
    resp = auth_client.patch(
        f"/api/loans/customers/{cliente.id}/",
        {"marital_status": "C", "sector": "Los Jardines", "municipality": "Santiago"},
        format="json",
    )
    assert resp.status_code == 200, resp.content
    data = resp.json()
    assert (data["marital_status"], data["sector"], data["municipality"]) == (
        "C", "Los Jardines", "Santiago")
    resp = auth_client.patch(
        f"/api/loans/customers/{cliente.id}/", {"marital_status": "X"}, format="json"
    )
    assert resp.status_code == 400


@pytest.mark.django_db
def test_referencias_de_otro_tenant_no_visibles(
    auth_client, customer_factory, other_tenant, tenant_schema, admin_user
):
    from django.db import connection

    connection.set_tenant(tenant_schema)  # `other_tenant` deja activo el schema public
    cliente = customer_factory()
    ref = CustomerReference.objects.create(
        customer=cliente, full_name="Juan Gómez", phone="+18295550000", relationship="familiar"
    )
    otro = APIClient(HTTP_HOST="other.test.localhost")
    otro.force_authenticate(user=admin_user)
    resp = otro.get("/api/loans/customer-references/")
    assert resp.status_code == 200, resp.content
    assert resp.json()["results"] == []
    resp = otro.get(f"/api/loans/customer-references/{ref.id}/")
    assert resp.status_code == 404, resp.content
    connection.set_tenant(tenant_schema)
