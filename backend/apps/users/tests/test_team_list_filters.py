"""Lista del equipo: búsqueda, rol, estado, orden, nombre del rol y 2FA (F4a, Task 3)."""
import pytest

from apps.users.models import Role

pytestmark = pytest.mark.django_db

TEAM = '/api/users/team/'


def _lista(client, **params):
    resp = client.get(TEAM, params)
    assert resp.status_code == 200, resp.content
    return resp.json()


@pytest.fixture
def equipo(auth_client, user_factory):
    ana = user_factory(first_name='Ana', last_name='Zapata', email='ana@crediflux.test', role='manager')
    beto = user_factory(first_name='Beto', last_name='Abreu', email='beto@otro.test', role='viewer')
    inactivo = user_factory(first_name='Carla', last_name='Mejía', email='carla@crediflux.test',
                            role='viewer', is_active=False)
    return {'ana': ana, 'beto': beto, 'inactivo': inactivo}


def test_search_busca_en_nombre_apellido_y_correo(auth_client, equipo):
    assert [r['email'] for r in _lista(auth_client, search='zapata')['results']] == ['ana@crediflux.test']
    assert [r['email'] for r in _lista(auth_client, search='BETO')['results']] == ['beto@otro.test']
    assert [r['email'] for r in _lista(auth_client, search='@otro')['results']] == ['beto@otro.test']


def test_filtra_por_rol_y_rol_desconocido_da_lista_vacia(auth_client, equipo):
    emails = {r['email'] for r in _lista(auth_client, role='manager')['results']}
    assert emails == {'ana@crediflux.test'}
    data = _lista(auth_client, role='no-existe')
    assert data['results'] == []
    assert data['count'] == 0


def test_filtra_por_estado(auth_client, equipo):
    inactivos = _lista(auth_client, is_active='false')['results']
    assert [r['email'] for r in inactivos] == ['carla@crediflux.test']
    activos = {r['email'] for r in _lista(auth_client, is_active='true')['results']}
    assert 'carla@crediflux.test' not in activos
    assert 'ana@crediflux.test' in activos


def test_orden_por_nombre_por_defecto_y_descendente(auth_client, equipo):
    nombres = [r['first_name'] for r in _lista(auth_client, is_active='true')['results']]
    assert nombres == sorted(nombres, key=str.lower)
    desc = [r['first_name'] for r in _lista(auth_client, ordering='-nombre', is_active='true')['results']]
    assert desc == list(reversed(nombres))


def test_orden_por_rol_y_por_fechas_no_da_500(auth_client, equipo):
    for campo in ('rol', '-rol', 'last_login_at', '-last_login_at', 'created_at', '-created_at'):
        resp = auth_client.get(TEAM, {'ordering': campo})
        assert resp.status_code == 200, (campo, resp.content)
    resp = auth_client.get(TEAM, {'ordering': 'password'})
    assert resp.status_code == 200


def test_duenio_sale_como_dueno_aunque_su_rol_sea_admin(auth_client, equipo):
    filas = {r['id']: r for r in _lista(auth_client)['results']}
    assert filas[auth_client.user.id]['role_name'] == 'Dueño'
    assert filas[equipo['ana'].id]['role_name'] == Role.objects.get(
        tenant=equipo['ana'].tenant, key='manager').name


def test_role_name_cae_a_la_clave_si_el_rol_no_existe(auth_client, user_factory):
    huerfano = user_factory(role='rol-borrado')
    filas = {r['id']: r for r in _lista(auth_client)['results']}
    assert filas[huerfano.id]['role_name'] == 'rol-borrado'


def test_is_2fa_enabled_en_cada_fila(auth_client, equipo):
    filas = {r['id']: r for r in _lista(auth_client)['results']}
    assert filas[auth_client.user.id]['is_2fa_enabled'] is True
    assert filas[equipo['ana'].id]['is_2fa_enabled'] is False


def test_activos_y_max_users(auth_client, equipo):
    data = _lista(auth_client)
    tenant = auth_client.user.tenant
    esperados = tenant.users.filter(is_active=True).count() if hasattr(tenant, 'users') else None
    from django.contrib.auth import get_user_model
    esperados = get_user_model().objects.filter(tenant=tenant, is_active=True).count()
    assert data['activos'] == esperados
    assert data['max_users'] == tenant.max_users
    # Los contadores no dependen de los filtros.
    assert _lista(auth_client, is_active='false')['activos'] == esperados


def test_page_size_hasta_200(auth_client, user_factory):
    for _ in range(25):
        user_factory(role='viewer')
    assert len(_lista(auth_client)['results']) == 20
    assert len(_lista(auth_client, page_size=100)['results']) >= 26
    data = _lista(auth_client, page_size=5000)
    assert len(data['results']) == data['count'] <= 200


def test_solo_ve_usuarios_de_su_financiera(auth_client, user_factory):
    ajeno = user_factory(tenant=None, role='viewer')
    ids = {r['id'] for r in _lista(auth_client)['results']}
    assert ajeno.id not in ids
