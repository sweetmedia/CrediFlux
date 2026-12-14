"""Revisión final de F4a: alta sin usuario, correo único sin mayúsculas, `can_manage`,
mensajes en español, desbloqueo de login al fijar contraseña y rol propio al borrar."""
from unittest import mock

import pytest
from django.core.cache import cache
from django.db import IntegrityError

from apps.users import lockout
from apps.users.models import Role, User
from tests.authz_helpers import cambiar_rol

pytestmark = pytest.mark.django_db

TEAM = '/api/users/team/'
CREATE = '/api/users/team/create/'
ROLES = '/api/users/roles/'
NUEVA = 'Nueva-Clave-9876!'


def _alta(**extra):
    return {'email': 'nuevo@crediflux.test', 'first_name': 'Ana', 'last_name': 'Pérez',
            'password': 'clave-segura-123', **extra}


# --- 1. Alta sin «Usuario» ------------------------------------------------------------------


def test_alta_sin_username_usa_el_correo(auth_client):
    resp = auth_client.post(CREATE, _alta(), format='json')
    assert resp.status_code == 201, resp.content
    assert User.objects.get(email='nuevo@crediflux.test').username == 'nuevo@crediflux.test'


def test_alta_sin_username_con_el_correo_ocupado_como_usuario_deriva_uno_libre(auth_client, user_factory):
    user_factory(role='viewer', email='otro@crediflux.test', username='nuevo@crediflux.test')
    resp = auth_client.post(CREATE, _alta(), format='json')
    assert resp.status_code == 201, resp.content
    nuevo = User.objects.get(email='nuevo@crediflux.test')
    assert nuevo.username != 'nuevo@crediflux.test'
    assert nuevo.username.startswith('nuevo@crediflux.test')


def test_alta_con_username_explicito_duplicado_sigue_400(auth_client, user_factory):
    user_factory(role='viewer', username='ocupado')
    resp = auth_client.post(CREATE, _alta(username='ocupado'), format='json')
    assert resp.status_code == 400
    assert 'username' in resp.json()


# --- 10. Correo duplicado sin distinguir mayúsculas e IntegrityError -----------------------


def test_correo_duplicado_con_otras_mayusculas_es_400(auth_client, user_factory):
    user_factory(role='viewer', email='Dup@CrediFlux.test')
    resp = auth_client.post(CREATE, _alta(email='dup@crediflux.test'), format='json')
    assert resp.status_code == 400
    assert resp.json()['email'] == ['Ya existe un usuario con este correo.']


def test_integrity_error_al_crear_es_400_en_espanol(auth_client):
    with mock.patch.object(User.objects, 'create_user', side_effect=IntegrityError('duplicado')):
        resp = auth_client.post(CREATE, _alta(), format='json')
    assert resp.status_code == 400, resp.content
    assert resp.json()['email'] == ['Ya existe un usuario con este correo.']


# --- 5. can_manage en la lista y el detalle --------------------------------------------------


def test_can_manage_en_lista_y_detalle(api_client, tenant_schema, user_factory, admin_user):
    cambiar_rol(tenant_schema, 'manager', dar=['team.edit'])
    gestor = user_factory(role='manager')
    otro_admin = user_factory(role='admin')
    lector = user_factory(role='viewer')
    api_client.force_authenticate(user=gestor)

    filas = {r['id']: r for r in api_client.get(TEAM, {'page_size': 100}).json()['results']}
    assert filas[admin_user.pk]['can_manage'] is False  # dueño
    assert filas[otro_admin.pk]['can_manage'] is False
    assert filas[lector.pk]['can_manage'] is True
    assert filas[gestor.pk]['can_manage'] is True  # uno mismo

    assert api_client.get(f'{TEAM}{admin_user.pk}/').json()['can_manage'] is False
    assert api_client.get(f'{TEAM}{lector.pk}/').json()['can_manage'] is True


def test_el_dueno_puede_gestionar_a_todos(auth_client, user_factory):
    otro_admin = user_factory(role='admin')
    assert auth_client.get(f'{TEAM}{otro_admin.pk}/').json()['can_manage'] is True


def test_superusuario_puede_gestionar_al_dueno(api_client, user_factory, admin_user):
    sup = user_factory(role='viewer', is_superuser=True)
    api_client.force_authenticate(user=sup)
    assert api_client.get(f'{TEAM}{admin_user.pk}/').json()['can_manage'] is True


# --- 11. Mensajes de desactivar en español ---------------------------------------------------


def test_desactivar_responde_en_espanol(auth_client, user_factory):
    destino = user_factory(role='viewer')
    resp = auth_client.delete(f'{TEAM}{destino.pk}/')
    assert resp.status_code == 200
    assert resp.json() == {'message': 'Usuario desactivado.'}


# --- 12. Fijar contraseña limpia el bloqueo de login -----------------------------------------


def test_set_password_limpia_el_bloqueo_de_login(api_client, auth_client, user_factory):
    destino = user_factory(role='viewer', email='Bloqueado@CrediFlux.test')
    cache.set(lockout._email_key(destino.email), lockout.LOGIN_FAIL_LIMIT + 3, 300)

    resp = auth_client.post(f'{TEAM}{destino.pk}/set-password/', {'password': NUEVA}, format='json')
    assert resp.status_code == 204, resp.content

    assert cache.get(lockout._email_key(destino.email)) is None
    from rest_framework.test import APIClient
    anon = APIClient(HTTP_HOST=api_client.defaults['HTTP_HOST'])
    login = anon.post('/api/tenants/login/', {'email': destino.email, 'password': NUEVA}, format='json')
    assert login.status_code == 200, login.content


# --- 9. Borrar el rol propio -----------------------------------------------------------------


def test_no_dueno_no_borra_su_propio_rol(api_client, tenant_schema, user_factory):
    Role.objects.create(tenant=tenant_schema, key='mio', name='Mío',
                        permissions=['team.view', 'team.assign_roles'])
    actor = user_factory(role='mio')
    api_client.force_authenticate(user=actor)
    resp = api_client.delete(f'{ROLES}mio/?reassign_to=viewer')
    assert resp.status_code == 403
    assert resp.json()['detail'] == 'No puedes editar el rol que tienes asignado.'
    assert Role.objects.filter(tenant=tenant_schema, key='mio').exists()
    actor.refresh_from_db()
    assert actor.role == 'mio'
