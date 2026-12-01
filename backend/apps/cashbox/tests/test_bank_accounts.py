"""Cuentas de banco (cashbox.bank-accounts) y la categoría de caja `sale_payment`.

Escritura: cashbox.registers (administrador); lectura: cashbox.view. Sin DELETE: se desactiva.
"""
import pytest
from rest_framework.test import APIClient

from apps.cashbox.models import BankAccount, BankMovement, CashMovement

TENANT_HOST = "tenant.test.localhost"
URL = "/api/cashbox/bank-accounts/"
DATOS = {"bank_name": "Banco Popular", "name": "Cuenta operativa", "number_last4": "1234", "currency": "DOP"}


@pytest.fixture
def cashier_client(user_factory):
    client = APIClient(HTTP_HOST=TENANT_HOST)
    client.force_authenticate(user=user_factory(role="cashier"))
    return client


@pytest.fixture
def cuenta(tenant_schema):
    return BankAccount.objects.create(**DATOS)


def test_admin_crea_cuenta_y_queda_activa(auth_client):
    resp = auth_client.post(URL, DATOS, format="json")
    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert body["number_last4"] == "1234"
    assert body["currency"] == "DOP"
    assert body["is_active"] is True
    assert BankAccount.objects.get(id=body["id"]).created_by == auth_client.user


def test_cajero_no_crea_cuenta(cashier_client, tenant_schema):
    resp = cashier_client.post(URL, DATOS, format="json")
    assert resp.status_code == 403
    assert resp.json()["required_permission"] == "cashbox.registers"
    assert not BankAccount.objects.exists()


def test_cajero_puede_leer_cuentas(cashier_client, cuenta):
    resp = cashier_client.get(URL)
    assert resp.status_code == 200
    assert [c["id"] for c in resp.json()["results"]] == [str(cuenta.id)]


def test_listar_solo_activas_con_active_1(auth_client, cuenta):
    inactiva = BankAccount.objects.create(**{**DATOS, "name": "Vieja", "is_active": False})
    todas = {c["id"] for c in auth_client.get(URL).json()["results"]}
    assert todas == {str(cuenta.id), str(inactiva.id)}
    activas = {c["id"] for c in auth_client.get(URL, {"active": "1"}).json()["results"]}
    assert activas == {str(cuenta.id)}


@pytest.mark.parametrize("valor", ["123", "12345", "12a4", "", "1 34"])
def test_number_last4_exige_cuatro_digitos(auth_client, valor):
    resp = auth_client.post(URL, {**DATOS, "number_last4": valor}, format="json")
    assert resp.status_code == 400
    assert "number_last4" in resp.json()
    assert not BankAccount.objects.exists()


def test_moneda_solo_dop_o_usd(auth_client):
    assert auth_client.post(URL, {**DATOS, "currency": "EUR"}, format="json").status_code == 400
    assert auth_client.post(URL, {**DATOS, "currency": "USD"}, format="json").status_code == 201


def test_patch_desactiva_la_cuenta(auth_client, cuenta):
    resp = auth_client.patch(f"{URL}{cuenta.id}/", {"is_active": False}, format="json")
    assert resp.status_code == 200
    cuenta.refresh_from_db()
    assert cuenta.is_active is False


def test_delete_da_405(auth_client, cuenta):
    assert auth_client.delete(f"{URL}{cuenta.id}/").status_code == 405
    assert BankAccount.objects.filter(id=cuenta.id).exists()


def test_movimiento_de_banco_se_guarda_con_su_categoria(cuenta, admin_user):
    mov = BankMovement.objects.create(
        account=cuenta, movement_type="inflow", category="sale_payment", amount=100,
        date="2026-12-01", reference="TRF-1", description="Pago de venta", recorded_by=admin_user,
    )
    assert mov.confirmed is False and mov.confirmed_by is None and mov.confirmed_at is None
    assert str(mov.amount.currency) == "DOP"


def test_caja_acepta_la_categoria_sale_payment():
    claves = {clave for clave, _ in CashMovement._meta.get_field("category").choices}
    assert "sale_payment" in claves and "refund" in claves
