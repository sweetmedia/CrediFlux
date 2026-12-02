"""Las migraciones 0012 y 0013 suman los códigos de Constructora a los roles de sistema sin pisar ediciones."""
import importlib

import pytest

from apps.users.models_roles import Role
from apps.users.permissions_catalog import DEFAULT_ROLE_PERMISSIONS

pytestmark = pytest.mark.django_db

migracion = importlib.import_module('apps.users.migrations.0012_permisos_constructora')
migracion_13 = importlib.import_module('apps.users.migrations.0013_permisos_prospectos_comisiones')


def _financiera(schema_name):
    from apps.tenants.models import Tenant

    tenant = Tenant(schema_name=schema_name, name=schema_name, business_name=schema_name,
                    email=f'{schema_name}@financiera.test')
    tenant.auto_create_schema = False
    tenant.save()
    return tenant


def _migrar(modulo=migracion):
    from django.apps import apps

    modulo.sumar_codigos(apps, None)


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
    # 0012 lleva su propia tabla (los 11 códigos del plan 1), no el catálogo de hoy.
    assert por_clave['manager'] == {'loans.view'} | set(migracion.CODIGOS_POR_ROL['manager'])
    assert 'constructora.settings' not in por_clave['manager']
    assert {c for c in por_clave['admin'] if c.startswith('constructora.')} == set(migracion._TODOS)
    assert por_clave['viewer'] == {'loans.view'}
    assert por_clave['cobrador-norte'] == {'loans.view'}


NUEVOS = {
    'constructora.leads.view', 'constructora.leads.manage',
    'constructora.commissions.view', 'constructora.commissions.manage',
}


def test_roles_de_sistema_existentes_reciben_los_codigos(public_schema):
    """0013: prospectos y comisiones para admin y gerente; el cajero y los roles propios no cambian."""
    tenant = _financiera('migconstr13')
    editado = ['constructora.projects.view', 'loans.view']
    for clave, permisos in {'cashier': editado, 'manager': editado, 'admin': editado,
                            'viewer': ['loans.view']}.items():
        Role.objects.filter(tenant=tenant, key=clave).update(permissions=permisos)
    Role.objects.create(tenant=tenant, key='vendedor', name='Vendedor', is_system=False, permissions=['loans.view'])

    _migrar(migracion_13)
    _migrar(migracion_13)  # idempotente

    por_clave = {r.key: set(r.permissions) for r in Role.objects.filter(tenant=tenant)}
    assert por_clave['admin'] == set(editado) | NUEVOS
    assert por_clave['manager'] == set(editado) | (NUEVOS - {'constructora.commissions.manage'})
    assert por_clave['cashier'] == set(editado)
    assert por_clave['viewer'] == {'loans.view'}
    assert por_clave['vendedor'] == {'loans.view'}
    # La tabla de la migración coincide con los defaults del catálogo de hoy.
    for clave in ('admin', 'manager', 'cashier'):
        assert set(migracion_13.CODIGOS_POR_ROL.get(clave, [])) == NUEVOS & DEFAULT_ROLE_PERMISSIONS[clave]
