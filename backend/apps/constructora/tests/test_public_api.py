"""API pública de disponibilidad: clave por tenant, CORS por orígenes del tenant, sólo lo publicable."""
import json
from datetime import date
from decimal import Decimal as D

import pytest
from django.core.cache import cache
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django_tenants.utils import schema_context
from djmoney.money import Money
from rest_framework.test import APIClient

from apps.cashbox.models import BankAccount
from apps.constructora.models import Project, Unit
from apps.constructora.payments import register_payment
from apps.constructora.plan import build_plan
from apps.constructora.sales import create_sale
from apps.constructora.settings_api import get_settings, rotate_public_key
from tests.factories import (
    BuildingFactory,
    CustomerFactory,
    ProjectFactory,
    UnitFactory,
    UnitTypeFactory,
)

BASE = '/api/public/v1'
PROJECTS = f'{BASE}/projects/'
ORIGEN = 'https://martinsa.com.do'
OTRO_HOST = 'other.test.localhost'
DETALLE_401 = {'detail': 'Clave pública inválida.'}
CAMPOS_PROYECTO = {
    'code', 'name', 'location', 'currency', 'delivery_date', 'photo_url', 'photos', 'units_total',
    'units_available',
}
CAMPOS_UNIDAD = {
    'id', 'building', 'floor', 'number', 'type', 'area_m2', 'bedrooms', 'bathrooms', 'status', 'price',
    'currency', 'thumbnail_url', 'floor_plan_url',
}


@pytest.fixture(autouse=True)
def _cache_limpio():
    # Los throttles propios de estas vistas siguen activos en tests y el cache (locmem) es compartido.
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def clave(constructora_on, tenant_schema, admin_user):
    key = rotate_public_key(admin_user)
    ajustes = get_settings()
    ajustes.allowed_origins = [ORIGEN]
    ajustes.save(update_fields=['allowed_origins'])
    return key


@pytest.fixture
def key(clave):
    return {'HTTP_X_CREDIFLUX_KEY': clave}


@pytest.fixture
def gab3(tenant_schema):
    """Proyecto en venta con 3 unidades: una disponible, una bloqueada y una vendida."""
    proyecto = ProjectFactory(
        code='GAB3', name='Residencial Gabriel III', location='Santo Domingo Este', currency='USD',
        status=Project.Status.EN_VENTA, delivery_date=date(2029, 12, 1),
    )
    edificio = BuildingFactory(project=proyecto, name='Edificio 3')
    tipo = UnitTypeFactory(project=proyecto, name='Tipo A · 2 hab', bedrooms=2, bathrooms='2.0')
    UnitFactory(building=edificio, unit_type=tipo, floor=3, number='302', area_m2='96.40',
                list_price=D('133894.00'))
    UnitFactory(building=edificio, unit_type=tipo, floor=3, number='303', status=Unit.Status.BLOQUEADA)
    UnitFactory(building=edificio, unit_type=tipo, floor=4, number='401', status=Unit.Status.VENDIDA)
    return proyecto


def _unidades(api_client, key, code='GAB3'):
    r = api_client.get(f'{PROJECTS}{code}/units/', **key)
    assert r.status_code == 200, r.content
    return r


# ---------------------------------------------------------------------------
# Clave pública
# ---------------------------------------------------------------------------


def test_sin_clave_da_401(api_client, clave, gab3):
    r = api_client.get(PROJECTS)
    assert r.status_code == 401
    assert r.json() == DETALLE_401
    assert r['WWW-Authenticate'] == 'CrediFlux-Key'


def test_clave_incorrecta_da_401(api_client, clave, gab3):
    r = api_client.get(PROJECTS, HTTP_X_CREDIFLUX_KEY=clave[:-1] + ('0' if clave[-1] != '0' else '1'))
    assert r.status_code == 401
    assert r.json() == DETALLE_401
    # Una clave con caracteres no ASCII no revienta la comparación.
    assert api_client.get(PROJECTS, HTTP_X_CREDIFLUX_KEY='clavé').status_code == 401


def test_clave_rotada_deja_de_valer(api_client, clave, admin_user, gab3):
    rotate_public_key(admin_user)
    assert api_client.get(PROJECTS, HTTP_X_CREDIFLUX_KEY=clave).status_code == 401


def test_sin_clave_generada_todo_da_401(api_client, constructora_on, tenant_schema, gab3):
    assert get_settings().public_key == ''
    assert api_client.get(PROJECTS).status_code == 401
    assert api_client.get(PROJECTS, HTTP_X_CREDIFLUX_KEY='').status_code == 401
    assert api_client.get(PROJECTS, HTTP_X_CREDIFLUX_KEY='pk_live_').status_code == 401
    assert api_client.get(f'{PROJECTS}GAB3/units/', HTTP_X_CREDIFLUX_KEY='').status_code == 401


def test_clave_de_otro_tenant_da_401(api_client, clave, gab3, other_tenant, admin_user):
    # `other_tenant` no tiene schema propio (no puede guardar configuración); la clave «de otro
    # tenant» se genera en el schema `public`, que sí tiene las tablas del módulo.
    with schema_context('public'):
        ajena = rotate_public_key(admin_user)
    assert ajena != clave
    r = api_client.get(PROJECTS, HTTP_X_CREDIFLUX_KEY=ajena)
    assert r.status_code == 401
    # Y la clave del tenant de pruebas no abre el host del otro tenant (que no tiene el módulo).
    otro = APIClient(HTTP_HOST=OTRO_HOST)
    assert otro.get(PROJECTS, HTTP_X_CREDIFLUX_KEY=clave).status_code == 404


def test_modulo_apagado_da_404_aun_con_clave(api_client, key, gab3, tenant_modules):
    tenant_modules([])
    assert api_client.get(PROJECTS, **key).status_code == 404
    assert api_client.get(f'{PROJECTS}GAB3/units/', **key).status_code == 404
    assert api_client.get(PROJECTS).status_code == 404


def test_jwt_no_sirve_de_clave(auth_client, clave, gab3):
    r = auth_client.get(PROJECTS)
    assert r.status_code == 401
    assert r.json() == DETALLE_401


def test_solo_get(api_client, key, gab3):
    assert api_client.post(PROJECTS, {}, format='json', **key).status_code == 405
    assert api_client.delete(f'{PROJECTS}GAB3/units/', **key).status_code == 405


# ---------------------------------------------------------------------------
# Contenido
# ---------------------------------------------------------------------------


def test_lista_solo_proyectos_en_venta(api_client, key, gab3):
    ProjectFactory(code='PLN', status=Project.Status.PLANIFICADO)
    ProjectFactory(code='CRR', status=Project.Status.CERRADO)
    r = api_client.get(PROJECTS, **key)
    assert r.status_code == 200
    assert [p['code'] for p in r.json()] == ['GAB3']
    assert api_client.get(f'{PROJECTS}PLN/units/', **key).status_code == 404
    assert api_client.get(f'{PROJECTS}CRR/units/', **key).status_code == 404
    assert api_client.get(f'{PROJECTS}NOEXISTE/units/', **key).status_code == 404


def test_campos_exactos_del_proyecto(api_client, key, gab3):
    proyecto = api_client.get(PROJECTS, **key).json()[0]
    assert set(proyecto) == CAMPOS_PROYECTO
    assert proyecto == {
        'code': 'GAB3', 'name': 'Residencial Gabriel III', 'location': 'Santo Domingo Este',
        'currency': 'USD', 'delivery_date': '2029-12-01', 'photo_url': None, 'photos': [],
        'units_total': 3, 'units_available': 1,
    }
    assert _unidades(api_client, key).json()['project'] == proyecto


def test_codigo_no_distingue_mayusculas(api_client, key, gab3):
    r = _unidades(api_client, key, code='gab3')
    assert r.json()['project']['code'] == 'GAB3'
    assert len(r.json()['units']) == 3


def test_campos_exactos_de_la_unidad(api_client, key, gab3):
    r = _unidades(api_client, key)
    assert set(r.json()) == {'project', 'units'}
    assert set(r.data['units'][0]) == CAMPOS_UNIDAD
    unidad = Unit.objects.get(number='302')
    assert r.json()['units'][0] == {
        'id': str(unidad.pk), 'building': 'Edificio 3', 'floor': 3, 'number': '302',
        'type': 'Tipo A · 2 hab', 'area_m2': '96.40', 'bedrooms': 2, 'bathrooms': '2.0',
        'status': 'disponible', 'price': '133894.00', 'currency': 'USD',
        'thumbnail_url': None, 'floor_plan_url': None,
    }


def test_bloqueada_y_vendida_salen_como_no_disponible(api_client, key, gab3):
    estados = {u['number']: u['status'] for u in _unidades(api_client, key).json()['units']}
    assert estados == {'302': 'disponible', '303': 'no_disponible', '401': 'no_disponible'}
    assert 'bloqueada' not in json.dumps(_unidades(api_client, key).json())
    assert 'vendida' not in json.dumps(_unidades(api_client, key).json())


def test_no_sale_ningun_dato_del_comprador(api_client, key, gab3, admin_user):
    unidad = UnitFactory(building=gab3.buildings.get(), floor=5, number='501', list_price=D('133894.00'))
    compradora = CustomerFactory(
        first_name='Laura', last_name='Méndez', id_number='001-7654321-9',
        email='laura.mendez@correo.test', phone='+18095551234',
    )
    lineas = build_plan(
        price=D('131777.77'), initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[], installments=10, first_due=date(2026, 9, 30), reservation_date=date(2026, 6, 1),
        signing_date=date(2026, 8, 1), delivery_date=date(2029, 1, 31),
    )
    venta = create_sale(
        customer=compradora, unit=unidad, seller=admin_user, agreed_price=D('131777.77'),
        initial_pct=D('25'), lines=lineas, reservation_date=date(2026, 6, 1), user=admin_user,
    )
    cuenta = BankAccount.objects.create(
        bank_name='Banco Popular', name='Operativa US$', number_last4='1234', currency='USD',
    )
    register_payment(
        sale=venta, amount=Money(D('1234.56'), 'USD'), date=date(2026, 6, 2), method='transfer',
        destination='banco', bank_account=cuenta, reference='REF-LAURA-777', rate=None, item_ids=None,
        user=admin_user,
    )
    cuerpo = json.dumps(_unidades(api_client, key).json(), ensure_ascii=False)
    cuerpo += json.dumps(api_client.get(PROJECTS, **key).json(), ensure_ascii=False)
    for dato in ('Laura', 'Méndez', '001-7654321-9', 'laura.mendez', '5551234', venta.number,
                 '131777.77', '1234.56', 'REF-LAURA-777', str(venta.pk), str(compradora.pk),
                 admin_user.email):
        assert dato not in cuerpo, dato
    fila = next(u for u in _unidades(api_client, key).json()['units'] if u['number'] == '501')
    assert fila['status'] == 'no_disponible'


def test_precio_oculto_si_el_proyecto_no_publica(api_client, key, gab3):
    gab3.publish_price = False
    gab3.save(update_fields=['publish_price'])
    for unidad in _unidades(api_client, key).json()['units']:
        assert unidad['price'] is None
        assert unidad['currency'] == 'USD'


def test_miniatura_cae_al_tipo_y_plano_al_efectivo(api_client, key, gab3):
    proyecto = Project.objects.get(pk=gab3.pk)
    proyecto.photo.name = 'test/constructora/projects/gab3.jpg'
    proyecto.save(update_fields=['photo'])
    edificio = gab3.buildings.get()
    tipo = UnitTypeFactory(
        project=gab3, name='Tipo B',
        thumbnail='test/constructora/thumbnails/tipo-b.jpg', floor_plan='test/constructora/floor_plans/tipo-b.pdf',
    )
    UnitFactory(building=edificio, unit_type=tipo, floor=6, number='601')  # todo del tipo
    UnitFactory(
        building=edificio, unit_type=tipo, floor=6, number='602',
        photo='test/constructora/units/602.jpg', floor_plan='test/constructora/floor_plans/602.pdf',
    )
    r = _unidades(api_client, key)
    filas = {u['number']: u for u in r.json()['units']}

    def archivo(url):
        """Nombre firmado detrás de la URL absoluta `/media/s/<firma>/`."""
        from apps.core.media import unsign_media

        assert url.startswith('http://tenant.test.localhost/media/s/'), url
        firma = url.rstrip('/').rsplit('/', 1)[1]
        schema, name = unsign_media(firma, None)
        assert schema == 'test'
        return name

    assert archivo(filas['601']['thumbnail_url']) == 'test/constructora/thumbnails/tipo-b.jpg'
    assert archivo(filas['601']['floor_plan_url']) == 'test/constructora/floor_plans/tipo-b.pdf'
    assert archivo(filas['602']['thumbnail_url']) == 'test/constructora/units/602.jpg'
    assert archivo(filas['602']['floor_plan_url']) == 'test/constructora/floor_plans/602.pdf'
    assert archivo(r.json()['project']['photo_url']) == 'test/constructora/projects/gab3.jpg'
    assert filas['302']['thumbnail_url'] is None and filas['302']['floor_plan_url'] is None


def _consultas(api_client, url, **extra):
    """Consultas SQL de la petición, sin los `SET search_path` que intercala django-tenants."""
    with CaptureQueriesContext(connection) as ctx:
        r = api_client.get(url, HTTP_ORIGIN=ORIGEN, **extra)
    assert r.status_code == 200
    return r, [q['sql'] for q in ctx.captured_queries if not q['sql'].startswith('SET search_path')]


def test_unidades_no_hace_n_mas_1(api_client, key, gab3):
    _, con_3 = _consultas(api_client, f'{PROJECTS}GAB3/units/', **key)
    edificio = gab3.buildings.get()
    for n in range(37):
        UnitFactory(building=edificio, unit_type=UnitTypeFactory(project=gab3), floor=7, number=f'7{n:02d}')
    r, con_40 = _consultas(api_client, f'{PROJECTS}GAB3/units/', **key)
    assert len(r.json()['units']) == 40
    assert len(con_40) <= 6, con_40
    assert len(con_40) == len(con_3)
    _, lista = _consultas(api_client, PROJECTS, **key)
    assert len(lista) <= 6, lista


def test_respuesta_lleva_no_store(api_client, key, gab3):
    assert 'no-store' in api_client.get(PROJECTS, **key)['Cache-Control']
    assert 'no-store' in _unidades(api_client, key)['Cache-Control']
    assert 'no-store' in api_client.get(PROJECTS)['Cache-Control']  # también el 401


# ---------------------------------------------------------------------------
# CORS
# ---------------------------------------------------------------------------


def test_origen_permitido_recibe_cors(api_client, key, gab3):
    r = api_client.get(PROJECTS, HTTP_ORIGIN=ORIGEN, **key)
    assert r.status_code == 200
    assert r['Access-Control-Allow-Origin'] == ORIGEN


def test_sin_origen_la_clave_basta(api_client, key, gab3):
    r = api_client.get(PROJECTS, **key)
    assert r.status_code == 200
    assert 'Access-Control-Allow-Origin' not in r


def test_origen_fuera_de_la_lista_no_recibe_cors(api_client, key, gab3):
    for origen in ('https://evil.example', 'http://martinsa.com.do', 'https://martinsa.com.do.evil.example',
                   'https://www.martinsa.com.do', 'null'):
        r = api_client.get(PROJECTS, HTTP_ORIGIN=origen, **key)
        assert r.status_code == 200
        assert 'Access-Control-Allow-Origin' not in r, origen


def test_sin_origenes_configurados_no_hay_cors(api_client, key, gab3):
    ajustes = get_settings()
    ajustes.allowed_origins = []
    ajustes.save(update_fields=['allowed_origins'])
    r = api_client.get(PROJECTS, HTTP_ORIGIN=ORIGEN, **key)
    assert r.status_code == 200
    assert 'Access-Control-Allow-Origin' not in r


def test_modulo_apagado_no_abre_cors(api_client, key, gab3, tenant_modules):
    tenant_modules([])
    r = api_client.options(
        PROJECTS, HTTP_ORIGIN=ORIGEN, HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
    )
    assert 'Access-Control-Allow-Origin' not in r


def _preflight(api_client, origen):
    return api_client.options(
        f'{PROJECTS}GAB3/units/', HTTP_ORIGIN=origen, HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
        HTTP_ACCESS_CONTROL_REQUEST_HEADERS='x-crediflux-key',
    )


def test_preflight_de_origen_permitido(api_client, clave, gab3):
    r = _preflight(api_client, ORIGEN)  # sin clave: el navegador no la manda en el preflight
    assert r.status_code == 200
    assert r['Access-Control-Allow-Origin'] == ORIGEN
    assert 'x-crediflux-key' in [h.strip() for h in r['Access-Control-Allow-Headers'].split(',')]
    assert 'GET' in r['Access-Control-Allow-Methods']


def test_preflight_de_origen_fuera_de_la_lista(api_client, clave, gab3):
    r = _preflight(api_client, 'https://evil.example')
    assert 'Access-Control-Allow-Origin' not in r


def test_origen_de_la_lista_no_abre_la_api_interna(auth_client, clave, gab3):
    r = auth_client.get('/api/constructora/projects/', HTTP_ORIGIN=ORIGEN)
    assert r.status_code == 200
    assert 'Access-Control-Allow-Origin' not in r
    r = auth_client.options(
        '/api/constructora/projects/', HTTP_ORIGIN=ORIGEN, HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
    )
    assert 'Access-Control-Allow-Origin' not in r
    r = auth_client.get('/api/users/profile/', HTTP_ORIGIN=ORIGEN)
    assert 'Access-Control-Allow-Origin' not in r


# ---------------------------------------------------------------------------
# Throttles y esquema
# ---------------------------------------------------------------------------


def _con_tasas(settings, **tasas):
    settings.REST_FRAMEWORK = {
        **settings.REST_FRAMEWORK,
        'DEFAULT_THROTTLE_RATES': {**settings.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES'], **tasas},
    }


def test_tasas_por_defecto():
    from django.conf import settings

    tasas = settings.REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']
    assert tasas['public_api_key'] == '600/minute'
    assert tasas['public_api_ip'] == '60/minute'
    assert tasas['public_inquiry_ip'] == '5/hour'


def test_throttle_por_ip(settings, api_client, key, gab3):
    _con_tasas(settings, public_api_ip='2/minute')
    assert api_client.get(PROJECTS, **key).status_code == 200
    assert api_client.get(PROJECTS, **key).status_code == 200
    assert api_client.get(PROJECTS, **key).status_code == 429
    # Otra IP sigue pasando.
    assert api_client.get(PROJECTS, REMOTE_ADDR='10.9.9.9', **key).status_code == 200


def test_throttle_por_clave_cuenta_todas_las_ip(settings, api_client, key, gab3):
    _con_tasas(settings, public_api_key='2/minute')
    assert api_client.get(PROJECTS, REMOTE_ADDR='10.0.0.1', **key).status_code == 200
    assert api_client.get(PROJECTS, REMOTE_ADDR='10.0.0.2', **key).status_code == 200
    assert api_client.get(PROJECTS, REMOTE_ADDR='10.0.0.3', **key).status_code == 429


@pytest.mark.filterwarnings('ignore')  # avisos de django-filters/drf_yasg por otras vistas (previos)
def test_swagger_sigue_respondiendo(api_client, constructora_on):
    r = api_client.get('/swagger.json', HTTP_ACCEPT='application/json')
    assert r.status_code == 200
    paths = json.loads(r.content)['paths']
    assert '/api/public/v1/projects/' in paths
    assert '/api/public/v1/projects/{code}/units/' in paths
