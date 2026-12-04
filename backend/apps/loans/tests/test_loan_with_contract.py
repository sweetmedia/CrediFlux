"""El préstamo nace con su contrato: «sin contrato no hay préstamo»."""
from unittest import mock

import pytest

from apps.loans.models import Loan
from apps.loans.models_contracts import Contract, ContractTemplate
from apps.loans.services.contracts import seed_system_templates


def _payload(customer, **extra):
    data = {
        "customer": str(customer.id),
        "loan_type": "personal",
        "principal_amount": "5000.00",
        "principal_amount_currency": "DOP",
        "interest_rate": "5.00",
        "interest_type": "flat",
        "term_months": 6,
        "payment_frequency": "monthly",
        "payment_amount": "1.00",
        "payment_amount_currency": "DOP",
    }
    data.update(extra)
    return data


@pytest.mark.django_db
def test_crear_prestamo_crea_contrato_por_firmar(auth_client, customer_factory):
    seed_system_templates()
    resp = auth_client.post("/api/loans/", _payload(customer_factory(), special_terms="Sin mora el primer mes"), format="json")
    assert resp.status_code == 201, resp.content
    body = resp.json()
    contracts = Contract.objects.filter(loan_id=body["id"])
    assert contracts.count() == 1
    contract = contracts.get()
    assert body["contract"] == {
        "id": str(contract.id),
        "contract_number": contract.contract_number,
        "status": contract.status,
    }
    assert contract.status == "pending_signature"
    assert "contract_template" not in body
    assert contract.special_terms == "Sin mora el primer mes"
    assert contract.content


@pytest.mark.django_db
def test_plantilla_elegida_se_respeta(auth_client, customer_factory):
    seed_system_templates()
    otra = ContractTemplate.objects.get(is_default=False)
    resp = auth_client.post("/api/loans/", _payload(customer_factory(), contract_template=str(otra.id)), format="json")
    assert resp.status_code == 201, resp.content
    assert Contract.objects.get(loan_id=resp.json()["id"]).template_id == otra.id


@pytest.mark.django_db
def test_plantilla_vacia_equivale_a_omitida(auth_client, customer_factory):
    seed_system_templates()
    resp = auth_client.post("/api/loans/", _payload(customer_factory(), contract_template=""), format="json")
    assert resp.status_code == 201, resp.content
    assert Contract.objects.get(loan_id=resp.json()["id"]).template.is_default


@pytest.mark.django_db
def test_plantilla_de_otro_tipo_rechazada(auth_client, customer_factory):
    seed_system_templates()
    hip = ContractTemplate.objects.create(name="Hipotecario", content="x", loan_types=["mortgage"], is_active=True)
    resp = auth_client.post("/api/loans/", _payload(customer_factory(), contract_template=str(hip.id)), format="json")
    assert resp.status_code == 400
    assert "contract_template" in resp.json()
    assert Loan.objects.count() == 0


@pytest.mark.django_db
def test_plantilla_inactiva_rechazada(auth_client, customer_factory):
    seed_system_templates()
    t = ContractTemplate.objects.get(is_default=False)
    t.is_active = False
    t.save()
    resp = auth_client.post("/api/loans/", _payload(customer_factory(), contract_template=str(t.id)), format="json")
    assert resp.status_code == 400
    assert "contract_template" in resp.json()


@pytest.mark.django_db
def test_falla_del_contrato_no_deja_prestamo(auth_client, customer_factory):
    seed_system_templates()
    before = Loan.objects.count()
    with mock.patch("apps.loans.views.create_contract_for_loan", side_effect=RuntimeError("boom")):
        auth_client.raise_request_exception = False
        resp = auth_client.post("/api/loans/", _payload(customer_factory()), format="json")
    assert resp.status_code == 500
    assert Loan.objects.count() == before
    assert Contract.objects.count() == 0
