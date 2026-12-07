"""Roles: permisos de fábrica, restablecer de fábrica y borrar reasignando usuarios (F4a, Task 4).

* Cada rol trae `default_permissions` (los de fábrica; `null` en los propios) e `is_modified`.
* `POST /roles/<key>/reset/`: 200 con el rol; 400 en `admin` y en propios; R14 igual que PATCH.
* `DELETE /roles/<key>/?reassign_to=<key>`: mueve a los usuarios (activos e inactivos) y borra el
  rol en una transacción; si `reassign_to` no vale, nada cambia.
"""
import pytest

from apps.audit.models import AuditLog
from apps.users.models import Role, User
from apps.users.permissions_catalog import ALL_CODES, DEFAULT_ROLE_PERMISSIONS
from tests.authz_helpers import cambiar_rol

pytestmark = pytest.mark.django_db

ROLES = '/api/users/roles/'


def _como(api_client, user):
    api_client.force_authenticate(user=user)
    return api_client


def _dueno(user_factory):
    return user_factory(role='admin', is_tenant_owner=True)


def _rol(tenant, key, permisos):
    return Role.objects.create(tenant=tenant, key=key, name=key, permissions=sorted(permisos))


def test_rol_sistema_trae_fabrica_y_is_modified(api_client, user_factory, tenant_schema):
    _rol(tenant_schema, 'propio', {'collections.view'})
    cliente = _como(api_client, _dueno(user_factory))
    roles = {r['key']: r for r in cliente.get(ROLES).json()}
    assert roles['manager']['default_permissions'] == sorted(DEFAULT_ROLE_PERMISSIONS['manager'])
    assert roles['manager']['is_modified'] is False
    assert roles['admin']['default_permissions'] == sorted(ALL_CODES)
    assert roles['admin']['is_modified'] is False
    assert roles['propio']['default_permissions'] is None
    assert roles['propio']['is_modified'] is False
    cliente.patch(f'{ROLES}viewer/', {'permissions': ['collections.view']}, format='json')
    detalle = cliente.get(f'{ROLES}viewer/').json()
    assert detalle['is_modified'] is True


def test_reset_restaura_fabrica(api_client, user_factory, tenant_schema):
    dueno = _dueno(user_factory)
    cliente = _como(api_client, dueno)
    cliente.patch(f'{ROLES}viewer/', {'permissions': ['collections.view']}, format='json')
    assert cliente.get(f'{ROLES}viewer/').json()['is_modified'] is True
    resp = cliente.post(f'{ROLES}viewer/reset/')
    assert resp.status_code == 200
    data = resp.json()
    assert data['permissions'] == sorted(DEFAULT_ROLE_PERMISSIONS['viewer'])
    assert data['is_modified'] is False
    assert Role.objects.get(tenant=tenant_schema, key='viewer').permissions == sorted(
        DEFAULT_ROLE_PERMISSIONS['viewer']
    )
    log = AuditLog.objects.filter(action='role_change', model_name='Role', object_id='viewer').latest('timestamp')
    assert log.user_id == dueno.pk and 'ai.access' in log.changes['added'] and log.changes['reset'] is True


def test_reset_rechaza_admin_y_propio(api_client, user_factory, tenant_schema):
    _rol(tenant_schema, 'propio', {'collections.view'})
    cliente = _como(api_client, _dueno(user_factory))
    assert cliente.post(f'{ROLES}admin/reset/').status_code == 400
    assert cliente.post(f'{ROLES}propio/reset/').status_code == 400
    assert Role.objects.get(tenant=tenant_schema, key='propio').permissions == ['collections.view']


def test_reset_respeta_r14(api_client, user_factory, tenant_schema):
    cambiar_rol(tenant_schema, 'manager', dar=['team.assign_roles'])
    gestor = user_factory(role='manager')
    # el rol de fábrica de `viewer` se modificó con permisos que el gestor no tiene; restablecer
    # lo toca (quita esos códigos) y R14 lo frena
    cambiar_rol(tenant_schema, 'viewer', dar=['team.delete'])
    antes = Role.objects.get(tenant=tenant_schema, key='viewer').permissions
    assert _como(api_client, gestor).post(f'{ROLES}viewer/reset/').status_code == 403
    assert Role.objects.get(tenant=tenant_schema, key='viewer').permissions == antes
    # y el propio rol del gestor no se restablece
    assert _como(api_client, gestor).post(f'{ROLES}manager/reset/').status_code == 403


def test_borrar_reasignando_mueve_usuarios_y_borra(api_client, user_factory, tenant_schema):
    _rol(tenant_schema, 'cobrador-norte', {'collections.view'})
    a = user_factory(role='cobrador-norte')
    b = user_factory(role='cobrador-norte', is_active=False)
    dueno = _dueno(user_factory)
    resp = _como(api_client, dueno).delete(f'{ROLES}cobrador-norte/?reassign_to=viewer')
    assert resp.status_code == 204
    assert not Role.objects.filter(tenant=tenant_schema, key='cobrador-norte').exists()
    a.refresh_from_db(); b.refresh_from_db()
    assert a.role == 'viewer' and b.role == 'viewer'
    cambios = AuditLog.objects.filter(model_name='User', action='update', user=dueno)
    assert cambios.count() == 2
    assert {c.changes['role']['new'] for c in cambios} == {'viewer'}
    assert AuditLog.objects.filter(action='delete', model_name='Role', object_id='cobrador-norte').exists()


def test_borrar_sin_reasignar_con_usuarios_sigue_409(api_client, user_factory, tenant_schema):
    _rol(tenant_schema, 'cobrador-norte', {'collections.view'})
    user_factory(role='cobrador-norte')
    assert _como(api_client, _dueno(user_factory)).delete(f'{ROLES}cobrador-norte/').status_code == 409


@pytest.mark.parametrize('caso,codigo', [
    ('mismo', 400), ('inexistente', 400), ('admin', 400), ('sin_permiso', 403),
])
def test_reasignar_invalido_no_cambia_nada(api_client, user_factory, tenant_schema, caso, codigo):
    _rol(tenant_schema, 'cobrador-norte', {'collections.view'})
    miembro = user_factory(role='cobrador-norte')
    if caso == 'sin_permiso':
        cambiar_rol(tenant_schema, 'manager', dar=['team.assign_roles'])
        actor = user_factory(role='manager')
        # el destino tiene un código que el gestor no tiene
        _rol(tenant_schema, 'fuerte', {'team.delete'})
        destino = 'fuerte'
    else:
        actor = _dueno(user_factory)
        destino = {'mismo': 'cobrador-norte', 'inexistente': 'no-existe', 'admin': 'admin'}[caso]
    resp = _como(api_client, actor).delete(f'{ROLES}cobrador-norte/?reassign_to={destino}')
    assert resp.status_code == codigo, resp.content
    assert Role.objects.filter(tenant=tenant_schema, key='cobrador-norte').exists()
    miembro.refresh_from_db()
    assert miembro.role == 'cobrador-norte'
    assert not AuditLog.objects.filter(action='delete', model_name='Role').exists()
    assert not AuditLog.objects.filter(model_name='User', action='update').exists()
