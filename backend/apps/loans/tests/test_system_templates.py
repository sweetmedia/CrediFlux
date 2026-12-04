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


@pytest.mark.django_db
def test_seed_no_le_quita_el_defecto_a_una_plantilla_propia(tenant_schema):
    """seed_contract_templates --all corre en financieras que ya tienen su plantilla por defecto."""
    ContractTemplate.objects.all().delete()
    propia = ContractTemplate.objects.create(
        name="Contrato propio", content="x", is_active=True, is_default=True, loan_types=["personal"])
    seed_system_templates()
    propia.refresh_from_db()
    assert propia.is_default
    modelo = ContractTemplate.objects.get(name=MODELO)
    assert modelo.is_active and not modelo.is_default
    assert ContractTemplate.objects.filter(is_default=True).count() == 1


@pytest.mark.django_db
def test_seed_es_defecto_si_la_unica_por_defecto_esta_inactiva(tenant_schema):
    ContractTemplate.objects.all().delete()
    ContractTemplate.objects.create(name="Vieja", content="x", is_active=False, is_default=True)
    seed_system_templates()
    assert ContractTemplate.objects.get(name=MODELO).is_default


@pytest.mark.django_db
def test_modelo_sin_cuotas_iguales_ni_tasa_sobre_capital(tenant_schema):
    """El modelo vale para cualquier método: remite a la tabla de amortización anexa."""
    ContractTemplate.objects.all().delete()
    seed_system_templates()
    content = ContractTemplate.objects.get(name=MODELO).content
    assert "iguales y consecutivas" not in content
    assert "mensual sobre el capital" not in content
    assert "{{amortization_method}}" in content
    assert "tabla de amortización" in content


@pytest.mark.django_db
def test_contrato_sin_cronograma_no_imprime_na(tenant_schema, customer_factory):
    """El contrato nace al crear el préstamo, antes del desembolso (sin cronograma todavía)."""
    from datetime import date
    from apps.loans.models import Loan
    from apps.loans.utils_contracts import replace_contract_variables

    ContractTemplate.objects.all().delete()
    seed_system_templates()
    modelo = ContractTemplate.objects.get(name=MODELO)
    loan = Loan.objects.create(
        customer=customer_factory(), loan_type="personal", term_months=6, payment_frequency="biweekly",
        interest_rate=5, interest_type="german", principal_amount=12000, payment_amount=1000,
        first_payment_date=date(2027, 1, 15),
    )
    assert not loan.payment_schedules.exists()
    texto = replace_contract_variables(modelo.content, loan, tenant_schema)
    assert "N/A" not in texto
    assert "DOCE (12) cuotas quincenales" in texto
    # 12 cuotas quincenales desde el 15-ene-2027: la última, 11 × 14 días después (22 semanas)
    assert "la última el 18 de junio de 2027" in texto
    assert "alemán (capital fijo)" in texto


@pytest.mark.django_db
def test_crear_prestamo_si_la_plantilla_desaparece_tras_validar_da_400(auth_client, customer_factory):
    """Plantilla desactivada entre la validación y la creación: 400 sin_plantilla, no 500."""
    from unittest import mock
    from apps.loans.models import Loan

    ContractTemplate.objects.all().delete()
    seed_system_templates()
    with mock.patch("apps.loans.utils_contracts.get_default_contract_template",
                    side_effect=[ContractTemplate.objects.get(name=MODELO), None]):
        resp = auth_client.post(
            "/api/loans/", {**PRESTAMO, "customer": str(customer_factory().id)}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "sin_plantilla"
    assert Loan.objects.count() == 0
