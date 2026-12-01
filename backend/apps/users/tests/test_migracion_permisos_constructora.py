"""La migración 0012 suma los códigos de Constructora a los roles de sistema sin pisar ediciones."""
import importlib

import pytest

from apps.users.models_roles import Role
from apps.users.permissions_catalog import DEFAULT_ROLE_PERMISSIONS

pytestmark = pytest.mark.django_db

migracion = importlib.import_module('apps.users.migrations.0012_permisos_constructora')


def _financiera(schema_name):
    from apps.tenants.models import Tenant

    tenant = Tenant(schema_name=schema_name, name=schema_name, business_name=schema_name,
                    email=f'{schema_name}@financiera.test')
    tenant.auto_create_schema = False
    tenant.save()
    return tenant


def _migrar():
    from django.apps import apps

    migracion.sumar_codigos(apps, None)


def test_suma_los_codigos_nuevos_y_conserva_las_ediciones(public_schema):
    tenant = _financiera('migconstr')
    # La financiera nace con sus roles de sistema; los dejamos como estaban antes de Constructora
    # (sin códigos nuevos) y editamos uno.
    editado = ['cashbox.view', 'customers.view']
    for clave, permisos in {'cashier': editado, 'viewer': ['loans.view'],
                            'manager': ['loans.view'], 'admin': ['loans.view']}.items():
        Role.objects.filter(tenant=tenant, key=clave).update(permissions=permisos)
    # Rol propio (no de sistema): no se toca.
    Role.objects.create(tenant=tenant, key='cobrador-norte', name='Norte', is_system=False, permissions=['loans.view'])

    _migrar()
    _migrar()  # idempotente

    por_clave = {r.key: set(r.permissions) for r in Role.objects.filter(tenant=tenant)}
    assert por_clave['cashier'] == set(editado) | {
        'constructora.projects.view', 'constructora.sales.view', 'constructora.payments.create'}
    assert por_clave['manager'] == {'loans.view'} | {
        c for c in DEFAULT_ROLE_PERMISSIONS['manager'] if c.startswith('constructora.')}
    assert 'constructora.settings' not in por_clave['manager']
    assert {c for c in por_clave['admin'] if c.startswith('constructora.')} == {
        c for c in DEFAULT_ROLE_PERMISSIONS['admin'] if c.startswith('constructora.')}
    assert por_clave['viewer'] == {'loans.view'}
    assert por_clave['cobrador-norte'] == {'loans.view'}
