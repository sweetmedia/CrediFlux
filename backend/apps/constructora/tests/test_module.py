"""Módulo Constructora: catálogo de permisos y compuerta por módulo del tenant."""
from apps.users.permissions_catalog import ALL_CODES, DEFAULT_ROLE_PERMISSIONS, MODULES


def test_catalogo_incluye_los_11_codigos_de_constructora():
    items = dict((clave, codigos) for clave, _, codigos in MODULES)['constructora']
    codigos = [c for c, _ in items]
    assert len(codigos) == len(set(codigos)) == 11
    assert set(codigos) <= ALL_CODES
    assert all(c.startswith('constructora.') for c in codigos)


def test_defaults_de_constructora():
    assert 'constructora.payments.create' in DEFAULT_ROLE_PERMISSIONS['cashier']
    assert 'constructora.sales.create' not in DEFAULT_ROLE_PERMISSIONS['cashier']
    assert 'constructora.settings' not in DEFAULT_ROLE_PERMISSIONS['manager']
    assert 'constructora.settings' in DEFAULT_ROLE_PERMISSIONS['admin']
    assert 'constructora.rate.override' in DEFAULT_ROLE_PERMISSIONS['manager']
    assert 'constructora.rate.override' not in DEFAULT_ROLE_PERMISSIONS['cashier']
    for rol in ('viewer', 'loan_officer', 'collector', 'collection_supervisor', 'accountant'):
        assert not any(c.startswith('constructora.') for c in DEFAULT_ROLE_PERMISSIONS[rol])


def test_modulo_apagado_da_404(auth_client):
    assert auth_client.get('/api/constructora/projects/').status_code == 404


def test_modulo_encendido_responde(auth_client, constructora_on):
    response = auth_client.get('/api/constructora/projects/')
    assert response.status_code == 200
    assert response.json()['results'] == []


def test_fixture_restaura_los_modulos(tenant, auth_client):
    # constructora_on del test anterior ya no debe estar activo.
    from apps.tenants.models import Tenant

    assert 'constructora' not in Tenant.objects.get(pk=tenant.pk).modules
    assert 'constructora' not in tenant.modules
    assert auth_client.get('/api/constructora/projects/').status_code == 404
