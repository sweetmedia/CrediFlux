"""Módulos por tenant: Tenant.modules, has_module y el permiso ModuleEnabled."""
import pytest
from django.core.exceptions import ValidationError
from django.http import Http404
from rest_framework.test import APIRequestFactory

from apps.core.permissions import ModuleEnabled

pytestmark = pytest.mark.django_db


def test_tenant_nace_con_loans(tenant_schema, tenant):
    assert tenant.modules == ['loans'] and tenant.has_module('loans')
    assert not tenant.has_module('constructora')


def test_modules_rechaza_codigos_desconocidos(tenant, monkeypatch):
    monkeypatch.setattr(tenant, 'modules', ['loans', 'inventado'])
    with pytest.raises(ValidationError) as exc:
        tenant.full_clean()
    assert 'modules' in exc.value.message_dict


def test_modules_acepta_codigos_conocidos(tenant, monkeypatch):
    monkeypatch.setattr(tenant, 'modules', ['loans', 'constructora'])
    tenant.full_clean()
    assert tenant.has_module('constructora')


def test_serializer_expone_modules_solo_lectura(tenant, auth_client):
    r = auth_client.get('/api/tenants/settings/')
    assert r.status_code == 200, r.content
    assert r.data['modules'] == ['loans']
    r = auth_client.patch(
        '/api/tenants/settings/', {'modules': ['loans', 'constructora']}, format='json'
    )
    assert r.status_code == 200, r.content
    tenant.refresh_from_db()
    assert tenant.modules == ['loans']


def _request(tenant):
    request = APIRequestFactory().get('/')
    if tenant is not None:
        request.tenant = tenant
    return request


def test_module_enabled_404_sin_el_modulo(tenant):
    permiso = ModuleEnabled.de('constructora')()
    with pytest.raises(Http404):
        permiso.has_permission(_request(tenant), None)


def test_module_enabled_404_sin_tenant():
    permiso = ModuleEnabled.de('constructora')()
    with pytest.raises(Http404):
        permiso.has_permission(_request(None), None)


def test_module_enabled_permite_con_el_modulo(tenant, monkeypatch):
    monkeypatch.setattr(tenant, 'modules', ['loans', 'constructora'])
    assert ModuleEnabled.de('constructora')().has_permission(_request(tenant), None) is True
    assert ModuleEnabled.de('loans')().has_permission(_request(tenant), None) is True
