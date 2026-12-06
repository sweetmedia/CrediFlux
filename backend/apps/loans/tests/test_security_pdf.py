"""PDF de contratos sin markup inyectable y validación de `id_number` del cliente.

Cubre: el contenido del contrato y los datos del cliente/préstamo llegan escapados a la
plantilla de WeasyPrint (ninguna etiqueta `<img>`/`<font>`/`<a>` del usuario se interpreta:
sale como texto en el PDF), el cargador de recursos nunca recibe la ruta inyectada,
reportlab sigue sin confiar en ningún esquema/host para recursos remotos, y el alta de un
cliente rechaza un `id_number` con caracteres de fórmula o con longitud inválida.
"""

import io
from itertools import count
from unittest import mock

import pytest
from pypdf import PdfReader
from rest_framework.test import APIClient

TENANT_HOST = "tenant.test.localhost"

INJECTED = '<img src="file:///etc/passwd" width="10" height="10"/> <font color="red">x</font>'

_seq = count(1)


@pytest.fixture
def contract(loan_factory, customer_factory):
    from apps.loans.models_contracts import Contract

    customer = customer_factory(first_name='<a href="http://evil.test">Ana</a>')
    return Contract.objects.create(
        loan=loan_factory(customer=customer),
        content=f"Cláusula primera\n{INJECTED}\n\nCláusula segunda & final",
        status="pending_signature",
    )


def test_contract_pdf_escapes_user_markup(contract):
    from django.db import connection

    from apps.core.printing.render import SafeFetcher
    from apps.core.tests.printing_utils import pdf_text
    from apps.loans.printing.contract import render_contract

    with mock.patch.object(SafeFetcher, "fetch", autospec=True, side_effect=SafeFetcher.fetch) as fetch:
        pdf = render_contract(contract, connection.tenant)

    assert pdf.startswith(b"%PDF") and len(pdf) > 1000
    text = pdf_text(pdf)
    # El markup del usuario sale literal, como texto, no interpretado.
    assert 'Cláusula primera' in text
    assert '<img src="file:///etc/passwd" width="10" height="10"/>' in text
    assert '<font color="red">x</font>' in text
    assert "Cláusula segunda & final" in text
    assert '<a href="http://evil.test">Ana</a>' in text  # nombre del cliente escapado
    # Ningún recurso inyectado llegó al cargador ni se incrustó una imagen.
    urls = [call.args[1] for call in fetch.call_args_list]
    assert not any("passwd" in u or "evil.test" in u for u in urls)
    assert all(len(page.images) == 0 for page in PdfReader(io.BytesIO(pdf)).pages)


def test_reportlab_trusts_no_remote_schemes():
    """Fijado en `LoansConfig.ready()`: vale tras `django.setup()`, sin importar utils_pdf."""
    from reportlab import rl_config

    assert rl_config.trustedSchemes == []
    assert rl_config.trustedHosts == []


def _customer_payload(id_type, id_number):
    n = next(_seq)
    return {
        "first_name": "Ana",
        "last_name": f"Gómez {n}",
        "date_of_birth": "1990-01-01",
        "gender": "F",
        "email": f"ana.idnum{n}@crediflux.test",
        "phone": "+18095551234",
        "address_line1": "Calle 2",
        "city": "Santiago",
        "state": "STI",
        "postal_code": "51000",
        "id_type": id_type,
        "id_number": id_number,
        "employment_status": "employed",
    }


@pytest.fixture
def officer_client(user_factory):
    client = APIClient(HTTP_HOST=TENANT_HOST)
    client.force_authenticate(user=user_factory(role="loan_officer"))
    return client


@pytest.mark.parametrize(
    "id_type,id_number",
    [
        ("cedula", "=HYPERLINK(1)"),
        ("passport", "=HYPERLINK(1)"),
        ("passport", "@SUM(A1)"),
        ("cedula", "001-000000-1"),  # 10 dígitos
        ("rnc", "1-01-01010-11"),  # 10 dígitos
    ],
)
def test_customer_create_rejects_invalid_id_number(officer_client, tenant_schema, id_type, id_number):
    from apps.loans.models import Customer

    response = officer_client.post(
        "/api/loans/customers/", _customer_payload(id_type, id_number), format="json"
    )

    assert response.status_code == 400, response.content
    assert "id_number" in response.json()
    assert not Customer.objects.filter(id_number=id_number).exists()


@pytest.mark.parametrize(
    "id_type,id_number",
    [
        ("cedula", "402-1234567-8"),
        ("rnc", "1-01-01010-1"),
        ("passport", "RD 12345-AB"),
    ],
)
def test_customer_create_accepts_valid_id_number(officer_client, tenant_schema, id_type, id_number):
    response = officer_client.post(
        "/api/loans/customers/", _customer_payload(id_type, id_number), format="json"
    )

    assert response.status_code == 201, response.content


def test_customer_partial_update_checks_id_number_against_stored_type(officer_client, customer_factory):
    customer = customer_factory()  # cédula

    response = officer_client.patch(
        f"/api/loans/customers/{customer.id}/", {"id_number": "123456789"}, format="json"
    )

    assert response.status_code == 400
    assert "id_number" in response.json()


@pytest.fixture
def legacy_customer(customer_factory):
    # Cliente previo a la validación: cédula de 8 dígitos guardada por ORM.
    return customer_factory(id_type="cedula", id_number="001-23456")


def _full_payload(client, customer, **changes):
    data = client.get(f"/api/loans/customers/{customer.id}/").json()
    payload = {k: v for k, v in data.items() if v is not None and k not in (
        "id", "customer_id", "full_name", "total_loans", "active_loans", "documents",
        "created_at", "updated_at", "id_document", "photo", "monthly_income",
    )}
    payload.update(changes)
    return payload


def test_legacy_customer_full_put_without_id_change_is_allowed(officer_client, legacy_customer):
    payload = _full_payload(officer_client, legacy_customer, phone="+18095559999")

    response = officer_client.put(
        f"/api/loans/customers/{legacy_customer.id}/", payload, format="json"
    )

    assert response.status_code == 200, response.content
    legacy_customer.refresh_from_db()
    assert str(legacy_customer.phone) == "+18095559999"
    assert legacy_customer.id_number == "001-23456"


def test_legacy_customer_full_put_changing_id_is_validated(officer_client, legacy_customer):
    payload = _full_payload(officer_client, legacy_customer, id_number="001-99999")

    response = officer_client.put(
        f"/api/loans/customers/{legacy_customer.id}/", payload, format="json"
    )

    assert response.status_code == 400
    assert "id_number" in response.json()
    legacy_customer.refresh_from_db()
    assert legacy_customer.id_number == "001-23456"


def test_unchanged_id_whitespace_variant_keeps_stored_value(officer_client, customer_factory):
    customer = customer_factory(id_type="cedula", id_number="00112345678")
    payload = _full_payload(officer_client, customer, id_number="001\t12345678")

    response = officer_client.put(f"/api/loans/customers/{customer.id}/", payload, format="json")

    assert response.status_code == 200, response.content
    customer.refresh_from_db()
    assert customer.id_number == "00112345678"
