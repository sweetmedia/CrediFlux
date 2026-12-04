"""Toda financiera nace con los modelos de contrato de CrediFlux («sin contrato no hay préstamo»)."""
import pytest
from django.db import connection
from django_tenants.utils import schema_context

from apps.loans.models_contracts import ContractTemplate
from apps.loans.services.contracts import seed_system_templates

MODELO = "Contrato de préstamo (modelo CrediFlux)"
PAGARE = "Pagaré notarial con co-deudor"

PRESTAMO = {
    "loan_type": "personal",
    "principal_amount": "5000.00",
    "principal_amount_currency": "DOP",
    "interest_rate": "5.00",
    "interest_type": "flat",
    "term_months": 2,
    "payment_frequency": "monthly",
    "payment_amount": "2750.00",
    "payment_amount_currency": "DOP",
}


@pytest.mark.django_db
def test_seed_es_idempotente(tenant_schema):
    ContractTemplate.objects.all().delete()
    assert seed_system_templates() == 2
    assert seed_system_templates() == 0
    modelo = ContractTemplate.objects.get(name=MODELO)
    assert modelo.is_default and modelo.is_active and modelo.loan_types == []
    pagare = ContractTemplate.objects.get(name=PAGARE)
    assert pagare.is_active and not pagare.is_default


@pytest.mark.django_db
def test_modelo_renderiza_sin_variables_sueltas(tenant_schema, customer_factory):
    import re
    from apps.loans.models import Loan
    from apps.loans.utils_contracts import replace_contract_variables

    ContractTemplate.objects.all().delete()
    seed_system_templates()
    modelo = ContractTemplate.objects.get(name=MODELO)
    loan = Loan(customer=customer_factory(), loan_type="personal", term_months=2,
                payment_frequency="monthly", interest_rate=5, principal_amount=5000)
    texto = replace_contract_variables(modelo.content, loan, tenant_schema)
    assert not re.findall(r"\{\{.*?\}\}", texto)


@pytest.mark.django_db
def test_sin_plantilla_mensaje_claro(auth_client, customer_factory):
    ContractTemplate.objects.all().delete()
    resp = auth_client.post(
        "/api/loans/", {**PRESTAMO, "customer": str(customer_factory().id)}, format="json"
    )
    assert resp.status_code == 400, resp.content
    assert resp.json() == {
        "contract_template": [
            "No hay una plantilla de contrato activa para préstamos de tipo «Personal». "
            "Actívala o crea una en Contratos › Plantillas."
        ],
        "code": "sin_plantilla",
    }


@pytest.mark.django_db
def test_tenant_nuevo_nace_con_modelo_por_defecto(public_schema):
    from apps.tenants.models import Domain, Tenant
    from apps.tenants.provisioning import provision_pending_tenant

    tenant = Tenant(schema_name="pendiente_plantillas", name="Pendiente", business_name="Pendiente SRL",
                    email="pendiente@plantillas.test", is_active=False, provisioning_pending=True)
    tenant.auto_create_schema = False
    tenant.save()
    Domain.objects.create(domain="pendiente-plantillas.localhost", tenant=tenant, is_primary=True)
    assert provision_pending_tenant(tenant.pk) is True
    with schema_context(tenant.schema_name):
        por_defecto = ContractTemplate.objects.filter(is_default=True, is_active=True, loan_types=[])
        assert por_defecto.count() == 1
        assert por_defecto.get().name == MODELO
        assert ContractTemplate.objects.filter(name=PAGARE, is_default=False).count() == 1
    connection.set_schema_to_public()


@pytest.mark.django_db
def test_registro_directo_nace_con_modelo_por_defecto(public_client):
    from apps.tenants.models import Tenant
    from apps.tenants.tests.test_security_registration import URL, payload

    resp = public_client.post(
        URL, payload(tenant_name="con-plantillas", subdomain="con-plantillas",
                     owner_email="dueno@conplantillas.test"),
        format="json", REMOTE_ADDR="198.51.100.77",
    )
    assert resp.status_code == 201, resp.content
    tenant = Tenant.objects.get(name="con-plantillas")
    with schema_context(tenant.schema_name):
        assert ContractTemplate.objects.filter(name=MODELO, is_default=True).count() == 1
    connection.set_schema_to_public()
