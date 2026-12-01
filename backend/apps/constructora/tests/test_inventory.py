"""Inventario: proyectos, edificios, tipos y unidades."""
from decimal import Decimal

import pytest
from django.core.files.base import ContentFile
from django.db import connection
from django.test.utils import CaptureQueriesContext

from tests.factories import BuildingFactory, ProjectFactory, UnitFactory, UnitTypeFactory

BASE = '/api/constructora'


@pytest.fixture
def proyecto(tenant_schema):
    return ProjectFactory(code='TRC', currency='USD')


def _datos_unidad(edificio, tipo, **extra):
    return {
        'building': str(edificio.pk), 'floor': 3, 'number': '302', 'unit_type': str(tipo.pk),
        'area_m2': '85.50', 'list_price': '120000.00', **extra,
    }


def test_crear_proyecto_y_unidad(auth_client, constructora_on):
    r = auth_client.post(f'{BASE}/projects/', {'name': 'Torre Central', 'code': 'torre1', 'currency': 'USD'})
    assert r.status_code == 201, r.json()
    assert r.json()['code'] == 'TORRE1'
    assert r.json()['status'] == 'planificado'
    assert Decimal(r.json()['default_initial_pct']) == Decimal('25')
    assert r.json()['default_installments'] == 40
    proyecto_id = r.json()['id']

    r = auth_client.post(f'{BASE}/buildings/', {'project': proyecto_id, 'name': 'A', 'floors': 12})
    assert r.status_code == 201, r.json()
    edificio_id = r.json()['id']
    r = auth_client.post(f'{BASE}/unit-types/', {
        'project': proyecto_id, 'name': 'Tipo A', 'area_m2': '85.50', 'bedrooms': 2, 'bathrooms': '2.0',
    })
    assert r.status_code == 201, r.json()
    tipo_id = r.json()['id']

    r = auth_client.post(f'{BASE}/units/', {
        'building': edificio_id, 'floor': 3, 'number': '302', 'unit_type': tipo_id,
        'area_m2': '85.50', 'list_price': '120000.00',
    })
    assert r.status_code == 201, r.json()
    assert r.json()['currency'] == 'USD'
    assert r.json()['list_price'] == '120000.00'
    assert r.json()['status'] == 'disponible'


def test_codigo_de_proyecto_unico_sin_importar_mayusculas(auth_client, constructora_on, proyecto):
    r = auth_client.post(f'{BASE}/projects/', {'name': 'Otro', 'code': 'trc', 'currency': 'USD'})
    assert r.status_code == 400
    assert 'code' in r.json()


def test_numero_de_unidad_unico_por_edificio(auth_client, constructora_on, proyecto):
    edificio = BuildingFactory(project=proyecto)
    otro = BuildingFactory(project=proyecto)
    tipo = UnitTypeFactory(project=proyecto)
    assert auth_client.post(f'{BASE}/units/', _datos_unidad(edificio, tipo)).status_code == 201
    r = auth_client.post(f'{BASE}/units/', _datos_unidad(edificio, tipo))
    assert r.status_code == 400
    assert 'number' in r.json()
    # En otro edificio el mismo número sí vale.
    assert auth_client.post(f'{BASE}/units/', _datos_unidad(otro, tipo)).status_code == 201


def test_precio_por_piso(auth_client, constructora_on, tenant_schema):
    proyecto = ProjectFactory(base_price=Decimal('120000'), price_per_floor=Decimal('2500'))
    edificio = BuildingFactory(project=proyecto)
    tipo = UnitTypeFactory(project=proyecto)
    datos = _datos_unidad(edificio, tipo)
    del datos['list_price']
    r = auth_client.post(f'{BASE}/units/', datos)
    assert r.status_code == 201, r.json()
    assert r.json()['list_price'] == '125000.00'  # 120000 + 2500 × (3 − 1)


def test_sin_precio_ni_precio_base_es_400(auth_client, constructora_on, proyecto):
    edificio = BuildingFactory(project=proyecto)
    tipo = UnitTypeFactory(project=proyecto)
    datos = _datos_unidad(edificio, tipo)
    del datos['list_price']
    r = auth_client.post(f'{BASE}/units/', datos)
    assert r.status_code == 400
    assert 'list_price' in r.json()


def test_tipo_de_otro_proyecto_es_400(auth_client, constructora_on, proyecto):
    edificio = BuildingFactory(project=proyecto)
    ajeno = UnitTypeFactory(project=ProjectFactory())
    r = auth_client.post(f'{BASE}/units/', _datos_unidad(edificio, ajeno))
    assert r.status_code == 400
    assert 'unit_type' in r.json()


def test_unidad_usa_plano_del_tipo_si_no_tiene_propio(constructora_on, proyecto):
    tipo = UnitTypeFactory(project=proyecto)
    tipo.floor_plan.save('tipo.pdf', ContentFile(b'%PDF tipo'))
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), unit_type=tipo)
    assert unidad.effective_floor_plan.name == tipo.floor_plan.name
    unidad.floor_plan.save('propio.pdf', ContentFile(b'%PDF propio'))
    assert unidad.effective_floor_plan.name == unidad.floor_plan.name
    assert unidad.effective_floor_plan.name != tipo.floor_plan.name


def test_api_expone_plano_efectivo_firmado(auth_client, constructora_on, proyecto):
    tipo = UnitTypeFactory(project=proyecto)
    tipo.floor_plan.save('tipo.pdf', ContentFile(b'%PDF tipo'))
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), unit_type=tipo)
    data = auth_client.get(f'{BASE}/units/{unidad.pk}/').json()
    assert data['floor_plan'] is None
    assert '/media/s/' in data['effective_floor_plan']


def test_estado_de_unidad_no_se_edita_por_la_api(auth_client, constructora_on, proyecto):
    edificio = BuildingFactory(project=proyecto)
    tipo = UnitTypeFactory(project=proyecto)
    r = auth_client.post(f'{BASE}/units/', _datos_unidad(edificio, tipo, status='vendida'))
    assert r.status_code == 201
    assert r.json()['status'] == 'disponible'
    r = auth_client.patch(f'{BASE}/units/{r.json()["id"]}/', {'status': 'bloqueada', 'floor': 4})
    assert r.status_code == 200
    assert r.json()['status'] == 'disponible'
    assert r.json()['floor'] == 4


def test_moneda_de_la_unidad_es_la_del_proyecto(auth_client, constructora_on, tenant_schema):
    proyecto = ProjectFactory(currency='DOP')
    unidad = UnitFactory(building=BuildingFactory(project=proyecto))
    assert str(unidad.list_price.currency) == 'DOP'
    assert auth_client.get(f'{BASE}/units/{unidad.pk}/').json()['currency'] == 'DOP'


def test_no_se_cambia_la_moneda_de_un_proyecto_con_unidades(auth_client, constructora_on, proyecto):
    UnitFactory(building=BuildingFactory(project=proyecto))
    r = auth_client.patch(f'{BASE}/projects/{proyecto.pk}/', {'currency': 'DOP'})
    assert r.status_code == 400
    assert 'currency' in r.json()


def test_no_se_borra_proyecto_ni_edificio_con_unidades(auth_client, constructora_on, proyecto):
    unidad = UnitFactory(building=BuildingFactory(project=proyecto))
    assert auth_client.delete(f'{BASE}/projects/{proyecto.pk}/').status_code == 400
    assert auth_client.delete(f'{BASE}/buildings/{unidad.building_id}/').status_code == 400
    assert auth_client.delete(f'{BASE}/unit-types/{unidad.unit_type_id}/').status_code == 400
    assert auth_client.delete(f'{BASE}/units/{unidad.pk}/').status_code == 204


def test_cajero_lee_pero_no_crea(api_client, user_factory, constructora_on, proyecto):
    api_client.force_authenticate(user=user_factory(role='cashier'))
    assert api_client.get(f'{BASE}/projects/').status_code == 200
    assert api_client.get(f'{BASE}/units/').status_code == 200
    r = api_client.post(f'{BASE}/projects/', {'name': 'X', 'code': 'X1', 'currency': 'USD'})
    assert r.status_code == 403
    assert api_client.post(f'{BASE}/units/', {}).status_code == 403


def test_mapa_de_unidades_no_hace_n_mas_1(auth_client, constructora_on, proyecto):
    tipo = UnitTypeFactory(project=proyecto)
    edificios = [BuildingFactory(project=proyecto, floors=20) for _ in range(2)]
    for i in range(40):
        UnitFactory(building=edificios[i % 2], unit_type=tipo, floor=i // 2 + 1, number=str(i))
    with CaptureQueriesContext(connection) as consultas:
        r = auth_client.get(f'{BASE}/projects/{proyecto.pk}/units/')
    # django-tenants antepone un `SET search_path` a cada consulta: no cuenta como consulta de datos.
    reales = [q["sql"] for q in consultas if not q["sql"].startswith("SET search_path")]
    assert len(reales) <= 4, reales
    assert r.status_code == 200
    datos = r.json()
    assert len(datos) == 40
    assert {'building_name', 'floor', 'unit_type_name', 'status'} <= set(datos[0])


def test_edificio_y_tipo_no_cambian_de_proyecto(auth_client, constructora_on, proyecto):
    otro = ProjectFactory(currency='DOP')
    edificio = BuildingFactory(project=proyecto)
    tipo = UnitTypeFactory(project=proyecto)
    UnitFactory(building=edificio, unit_type=tipo)
    r = auth_client.patch(f'{BASE}/buildings/{edificio.pk}/', {'project': str(otro.pk)})
    assert r.status_code == 400 and 'project' in r.json()
    r = auth_client.patch(f'{BASE}/unit-types/{tipo.pk}/', {'project': str(otro.pk)})
    assert r.status_code == 400 and 'project' in r.json()
    edificio.refresh_from_db()
    tipo.refresh_from_db()
    assert edificio.project_id == tipo.project_id == proyecto.pk
    # Reenviar el mismo proyecto sí es válido.
    r = auth_client.patch(f'{BASE}/buildings/{edificio.pk}/', {'project': str(proyecto.pk), 'name': 'Z'})
    assert r.status_code == 200


def test_no_se_bajan_los_pisos_del_edificio_bajo_la_unidad_mas_alta(auth_client, constructora_on, proyecto):
    edificio = BuildingFactory(project=proyecto, floors=10)
    UnitFactory(building=edificio, floor=8)
    r = auth_client.patch(f'{BASE}/buildings/{edificio.pk}/', {'floors': 7})
    assert r.status_code == 400 and 'floors' in r.json()
    assert auth_client.patch(f'{BASE}/buildings/{edificio.pk}/', {'floors': 8}).status_code == 200


@pytest.mark.parametrize('campo,valor', [
    ('base_price', '0'), ('price_per_floor', '-1'), ('default_reservation', '-1'),
    ('default_signing', '-1'), ('min_installment', '-1'), ('default_installments', 0),
    ('default_initial_pct', '0'), ('default_initial_pct', '100.01'),
])
def test_rangos_del_proyecto(auth_client, constructora_on, campo, valor):
    r = auth_client.post(
        f'{BASE}/projects/', {'name': 'P', 'code': 'RNG', 'currency': 'USD', campo: valor},
    )
    assert r.status_code == 400 and campo in r.json()


def test_rangos_de_unidad_tipo_y_edificio(auth_client, constructora_on, proyecto):
    edificio = BuildingFactory(project=proyecto)
    tipo = UnitTypeFactory(project=proyecto)
    for extra in ({'list_price': '0'}, {'area_m2': '0'}):
        r = auth_client.post(f'{BASE}/units/', _datos_unidad(edificio, tipo, **extra))
        assert r.status_code == 400 and next(iter(extra)) in r.json()
    r = auth_client.post(f'{BASE}/unit-types/', {'project': str(proyecto.pk), 'name': 'T', 'area_m2': '0'})
    assert r.status_code == 400 and 'area_m2' in r.json()
    r = auth_client.post(f'{BASE}/buildings/', {'project': str(proyecto.pk), 'name': 'B', 'floors': 0})
    assert r.status_code == 400 and 'floors' in r.json()
    # Los límites válidos pasan.
    r = auth_client.post(f'{BASE}/projects/', {
        'name': 'P', 'code': 'OK1', 'currency': 'USD', 'base_price': '1', 'price_per_floor': '0',
        'default_reservation': '0', 'default_signing': '0', 'min_installment': '0',
        'default_installments': 1, 'default_initial_pct': '100',
    })
    assert r.status_code == 201, r.json()
