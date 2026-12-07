"""Reinicio de contraseña de un miembro del equipo por quien tiene team.edit (F4a, Task 3)."""
import pytest

from apps.audit.models import AuditLog
from tests.authz_helpers import cambiar_rol

pytestmark = pytest.mark.django_db

PASSWORD = 'clave-de-prueba-123'
NUEVA = 'Nueva-Clave-9876!'


def _url(user):
    return f'/api/users/team/{user.pk}/set-password/'


def _login(client, user, password):
    return client.post('/api/tenants/login/', {'email': user.email, 'password': password}, format='json')


def test_reinicio_204_el_login_nuevo_sirve_y_el_refresh_viejo_no(api_client, auth_client, user_factory):
    destino = user_factory(role='manager')
    tokens = _login(api_client, destino, PASSWORD).json()
    assert 'refresh_token' in tokens, tokens

    resp = auth_client.post(_url(destino), {'password': NUEVA}, format='json')
    assert resp.status_code == 204, resp.content

    from rest_framework.test import APIClient
    anon = APIClient(HTTP_HOST=api_client.defaults['HTTP_HOST'])
    assert _login(anon, destino, PASSWORD).status_code != 200
    assert _login(anon, destino, NUEVA).status_code == 200
    viejo = anon.post('/api/auth/token/refresh/', {'refresh': tokens['refresh_token']}, format='json')
    assert viejo.status_code == 401
    assert anon.get('/api/users/profile/',
                    HTTP_AUTHORIZATION=f"Bearer {tokens['access_token']}").status_code == 401


def test_audita_sin_guardar_la_contrasena(auth_client, user_factory):
    destino = user_factory(role='viewer')
    auth_client.post(_url(destino), {'password': NUEVA}, format='json')
    log = AuditLog.objects.filter(action='update', object_id=str(destino.pk)).latest('timestamp')
    assert log.changes == {'password': f'restablecida por {auth_client.user.email}'}
    assert NUEVA not in str(log.changes) and NUEVA not in str(log.extra_data) and NUEVA not in log.object_repr


def test_admin_que_no_es_dueno_no_puede_sobre_el_dueno(api_client, admin_user, user_factory):
    otro_admin = user_factory(role='admin')
    api_client.force_authenticate(user=otro_admin)
    resp = api_client.post(_url(admin_user), {'password': NUEVA}, format='json')
    assert resp.status_code == 403, resp.content
    admin_user.refresh_from_db()
    assert admin_user.check_password(PASSWORD)


def test_sobre_si_mismo_es_400(auth_client):
    resp = auth_client.post(_url(auth_client.user), {'password': NUEVA}, format='json')
    assert resp.status_code == 400, resp.content
    assert resp.json()['detail'] == 'Para cambiar tu propia contraseña usa tu perfil.'


@pytest.mark.parametrize('clave', ['corta1', '12345678', 'password'])
def test_contrasena_debil_es_400_en_espanol(auth_client, user_factory, settings, clave):
    from config.settings import base
    settings.AUTH_PASSWORD_VALIDATORS = base.AUTH_PASSWORD_VALIDATORS
    destino = user_factory(role='viewer')
    resp = auth_client.post(_url(destino), {'password': clave}, format='json')
    assert resp.status_code == 400, resp.content
    mensajes = ' '.join(resp.json()['password'])
    assert 'password is' not in mensajes.lower() and 'too ' not in mensajes.lower()
    assert 'contraseña' in mensajes.lower()
    destino.refresh_from_db()
    assert destino.check_password(PASSWORD)


def test_sin_password_es_400(auth_client, user_factory):
    destino = user_factory(role='viewer')
    assert auth_client.post(_url(destino), {}, format='json').status_code == 400


def test_sin_team_edit_es_403(api_client, tenant_schema, user_factory):
    cambiar_rol(tenant_schema, 'manager', quitar=['team.edit'])
    actor = user_factory(role='manager')
    destino = user_factory(role='viewer')
    api_client.force_authenticate(user=actor)
    resp = api_client.post(_url(destino), {'password': NUEVA}, format='json')
    assert resp.status_code == 403
    assert resp.json()['required_permission'] == 'team.edit'


def test_usuario_de_otra_financiera_es_404(auth_client, user_factory):
    ajeno = user_factory(tenant=None, role='viewer')
    assert auth_client.post(_url(ajeno), {'password': NUEVA}, format='json').status_code == 404


def test_gestor_con_team_edit_no_gestiona_a_quien_tiene_mas_permisos(api_client, tenant_schema, user_factory):
    cambiar_rol(tenant_schema, 'manager', dar=['team.edit'])
    actor = user_factory(role='manager')
    destino = user_factory(role='admin')
    api_client.force_authenticate(user=actor)
    assert api_client.post(_url(destino), {'password': NUEVA}, format='json').status_code == 403


def test_correo_duplicado_en_espanol(auth_client, user_factory):
    existente = user_factory(role='viewer', email='dup@crediflux.test')
    resp = auth_client.post('/api/users/team/create/', {
        'email': existente.email, 'username': 'otro-nombre', 'first_name': 'A', 'last_name': 'B',
        'password': 'clave-segura-123'}, format='json')
    assert resp.status_code == 400
    assert resp.json()['email'] == ['Ya existe un usuario con este correo.']
