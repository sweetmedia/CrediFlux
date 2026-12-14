"""Apoyo del backend a las pantallas: resumen por proyecto, atraso en la lista de ventas, unidades en
bloque, origen propio del tenant (CORS) y datos de demostración."""
from datetime import timedelta
from decimal import Decimal as D

import pytest
from django.core.cache import cache
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.cashbox.models import BankAccount
from apps.constructora.models import Building, Commission, Lead, PlanItem, Project, Sale, SalePayment, Unit
from apps.constructora.plan import build_plan
from apps.constructora.sales import cancel_sale, create_sale
from apps.constructora.settings_api import get_settings, rotate_public_key
from apps.users.models import Role
from tests.factories import (
    BuildingFactory,
    CustomerFactory,
    ProjectFactory,
    UnitFactory,
    UnitTypeFactory,
)

BASE = '/api/constructora'
SUMMARY = f'{BASE}/projects/summary/'
PUBLIC = '/api/public/v1/projects/'


def _hoy():
    return timezone.localdate()


def _venta(unidad, cliente, user, *, primera_cuota=None, precio=D('133894.00'), estado=None):
    """Venta canónica (25 %, 1,000 + 2,000 + 2 × 5,000 y 40 cuotas de 511.84).

    Separación, firma y adicionales vencen más adelante: sólo las cuotas con `primera_cuota`
    en el pasado cuentan como atraso. Con `estado` fija el estado de la venta y el de la unidad.
    """
    hoy = _hoy()
    lineas = build_plan(
        price=precio, initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(hoy + timedelta(days=200), D('5000')), (hoy + timedelta(days=400), D('5000'))],
        installments=40, first_due=primera_cuota or hoy + timedelta(days=60),
        reservation_date=hoy + timedelta(days=1), signing_date=hoy + timedelta(days=2),
        delivery_date=hoy + timedelta(days=1500),
    )
    venta = create_sale(
        customer=cliente, unit=unidad, seller=user, agreed_price=precio, initial_pct=D('25'),
        lines=lineas, reservation_date=hoy, user=user,
    )
    if estado:
        Sale.objects.filter(pk=venta.pk).update(status=estado)
        Unit.objects.filter(pk=unidad.pk).update(status='vendida')
    return Sale.objects.get(pk=venta.pk)


@pytest.fixture
def gab3(tenant_schema):
    """Proyecto con 4 unidades disponibles (2 caras, 2 baratas) en un edificio."""
    proyecto = ProjectFactory(code='GAB3', name='Residencial Gabriel III', currency='USD')
    edificio = BuildingFactory(project=proyecto, name='Edificio 3')
    tipo = UnitTypeFactory(project=proyecto)
    unidades = [
        UnitFactory(building=edificio, unit_type=tipo, floor=1, number=f'10{n}', list_price=precio)
        for n, precio in enumerate([D('130000'), D('125000'), D('140000'), D('150000')], start=1)
    ]
    return proyecto, unidades


@pytest.fixture
def cliente(tenant_schema):
    return CustomerFactory()


def _rol_solo(tenant, key, codigos):
    Role.objects.filter(tenant=tenant, key=key).update(permissions=list(codigos))


# ---------------------------------------------------------------------------
# 1a · Resumen por proyecto
# ---------------------------------------------------------------------------


def test_summary_cuenta_unidades_y_montos(auth_client, constructora_on, gab3, cliente, admin_user):
    proyecto, (u1, u2, u3, u4) = gab3
    _venta(u3, cliente, admin_user)                                     # separada → u3 bloqueada
    _venta(u4, cliente, admin_user, primera_cuota=_hoy() - timedelta(days=10), estado='activa')

    r = auth_client.get(SUMMARY)

    assert r.status_code == 200, r.content
    filas = r.json()
    assert isinstance(filas, list)          # sin paginar
    row = next(f for f in filas if f['project'] == str(proyecto.pk))
    assert row['currency'] == 'USD'
    assert row['units'] == {'total': 4, 'disponible': 2, 'bloqueada': 1, 'vendida': 1}
    assert row['min_available_price'] == '125000.00'
    assert row['sold_amount'] == '267788.00'
    assert row['active_sales'] == 2
    assert row['receivable'] == '66947.00'            # 2 × 33,473.50 del inicial, sin la entrega
    assert row['overdue_count'] == 1 and row['overdue_amount'] == '511.84'


def test_summary_proyecto_sin_unidades_ni_ventas(auth_client, constructora_on, tenant_schema):
    proyecto = ProjectFactory(currency='DOP')

    row = next(f for f in auth_client.get(SUMMARY).json() if f['project'] == str(proyecto.pk))

    assert row['currency'] == 'DOP'
    assert row['units'] == {'total': 0, 'disponible': 0, 'bloqueada': 0, 'vendida': 0}
    assert row['min_available_price'] is None
    assert row['sold_amount'] == '0.00' and row['receivable'] == '0.00'
    assert row['active_sales'] == 0 and row['overdue_count'] == 0 and row['overdue_amount'] == '0.00'


def test_summary_sin_sales_view_oculta_montos(api_client, constructora_on, gab3, cliente, admin_user,
                                              user_factory, tenant_schema):
    proyecto, (u1, *_resto) = gab3
    _venta(u1, cliente, admin_user, primera_cuota=_hoy() - timedelta(days=10))
    _rol_solo(tenant_schema, 'viewer', ['constructora.projects.view'])
    api_client.force_authenticate(user=user_factory(role='viewer'))

    r = api_client.get(SUMMARY)

    assert r.status_code == 200, r.content
    row = next(f for f in r.json() if f['project'] == str(proyecto.pk))
    assert row['units']['total'] == 4 and row['units']['bloqueada'] == 1
    assert row['min_available_price'] == '125000.00'
    for campo in ('sold_amount', 'active_sales', 'receivable', 'overdue_amount', 'overdue_count'):
        assert row[campo] is None, campo


def test_summary_no_cuenta_ventas_canceladas(auth_client, constructora_on, gab3, cliente, admin_user):
    proyecto, (u1, *_resto) = gab3
    venta = _venta(u1, cliente, admin_user, primera_cuota=_hoy() - timedelta(days=10))
    cancel_sale(venta, reason='Desistió', user=admin_user)

    row = next(f for f in auth_client.get(SUMMARY).json() if f['project'] == str(proyecto.pk))

    assert row['units']['disponible'] == 4
    assert row['sold_amount'] == '0.00' and row['receivable'] == '0.00'
    assert row['active_sales'] == 0 and row['overdue_count'] == 0 and row['overdue_amount'] == '0.00'


def test_summary_no_cuenta_borradores_ni_atraso_de_entregadas(
    auth_client, constructora_on, gab3, cliente, admin_user,
):
    proyecto, (u1, u2, *_resto) = gab3
    borrador = _venta(u1, cliente, admin_user, primera_cuota=_hoy() - timedelta(days=10))
    Sale.objects.filter(pk=borrador.pk).update(status='borrador')
    entregada = _venta(u2, cliente, admin_user, primera_cuota=_hoy() - timedelta(days=10))
    Sale.objects.filter(pk=entregada.pk).update(status='entregada')

    row = next(f for f in auth_client.get(SUMMARY).json() if f['project'] == str(proyecto.pk))

    assert row['sold_amount'] == '133894.00'          # sólo la entregada
    assert row['active_sales'] == 0                   # la entregada ya no está en curso
    assert row['overdue_count'] == 0                  # el atraso es de ventas separada/activa


def test_summary_no_hace_consultas_por_proyecto(auth_client, constructora_on, gab3, cliente, admin_user):
    def consultas():
        with CaptureQueriesContext(connection) as ctx:
            assert auth_client.get(SUMMARY).status_code == 200
        return len(ctx)

    antes = consultas()
    for _ in range(5):
        proyecto = ProjectFactory()
        _venta(UnitFactory(building=BuildingFactory(project=proyecto)), cliente, admin_user)

    assert consultas() == antes


def test_summary_modulo_apagado_da_404(auth_client, tenant_schema):
    assert auth_client.get(SUMMARY).status_code == 404


# ---------------------------------------------------------------------------
# 1b · Lista de ventas
# ---------------------------------------------------------------------------


def test_lista_de_ventas_trae_atraso_y_proxima_fecha(auth_client, constructora_on, gab3, cliente, admin_user):
    proyecto, (u1, u2, *_resto) = gab3
    vencida = _hoy() - timedelta(days=10)
    atrasada = _venta(u1, cliente, admin_user, primera_cuota=vencida)
    al_dia = _venta(u2, cliente, admin_user)

    r = auth_client.get(f'{BASE}/sales/')

    assert r.status_code == 200, r.content
    filas = {f['id']: f for f in r.json()['results']}
    assert filas[str(atrasada.pk)]['overdue_count'] == 1
    assert filas[str(atrasada.pk)]['overdue_amount'] == '511.84'
    assert filas[str(atrasada.pk)]['next_due_date'] == vencida.isoformat()
    assert filas[str(al_dia.pk)]['overdue_count'] == 0
    assert filas[str(al_dia.pk)]['overdue_amount'] == '0.00'
    assert filas[str(al_dia.pk)]['next_due_date'] == (_hoy() + timedelta(days=1)).isoformat()  # la separación


def test_detalle_de_venta_calcula_atraso_del_plan(auth_client, constructora_on, gab3, cliente, admin_user):
    proyecto, (u1, *_resto) = gab3
    venta = _venta(u1, cliente, admin_user, primera_cuota=_hoy() - timedelta(days=10))
    # La única cuota vencida queda pagada: ya no hay atraso.
    cuotas = list(venta.items.filter(kind='cuota').order_by('order'))
    PlanItem.objects.filter(pk=cuotas[0].pk).update(paid_amount=cuotas[0].amount.amount, status='pagado')

    data = auth_client.get(f'{BASE}/sales/{venta.pk}/').json()

    assert data['overdue_count'] == 0 and data['overdue_amount'] == '0.00'
    assert data['next_due_date'] == (_hoy() + timedelta(days=1)).isoformat()


def test_lista_de_ventas_cancelada_no_tiene_atraso(auth_client, constructora_on, gab3, cliente, admin_user):
    proyecto, (u1, *_resto) = gab3
    venta = _venta(u1, cliente, admin_user, primera_cuota=_hoy() - timedelta(days=10))
    cancel_sale(venta, reason='Desistió', user=admin_user)

    fila = auth_client.get(f'{BASE}/sales/').json()['results'][0]

    assert fila['status'] == 'cancelada'
    assert fila['overdue_count'] == 0 and fila['overdue_amount'] == '0.00' and fila['next_due_date'] is None


def test_lista_de_ventas_busca_por_numero_y_nombre(auth_client, constructora_on, gab3, admin_user):
    proyecto, (u1, u2, *_resto) = gab3
    laura = CustomerFactory(first_name='Laura', last_name='Méndez Ortiz')
    pedro = CustomerFactory(first_name='Pedro', last_name='Santana')
    v1 = _venta(u1, laura, admin_user)
    v2 = _venta(u2, pedro, admin_user)

    def buscar(texto):
        r = auth_client.get(f'{BASE}/sales/', {'search': texto})
        assert r.status_code == 200, r.content
        return {f['id'] for f in r.json()['results']}

    assert buscar('Laura') == {str(v1.pk)}
    assert buscar('ortiz') == {str(v1.pk)}
    assert buscar('Santana') == {str(v2.pk)}
    assert buscar(v2.number) == {str(v2.pk)}
    assert buscar(laura.customer_id) == {str(v1.pk)}
    assert buscar('nadie') == set()


def test_lista_de_ventas_ordena_por_fecha_y_numero(auth_client, constructora_on, gab3, cliente, admin_user):
    proyecto, (u1, u2, *_resto) = gab3
    v1 = _venta(u1, cliente, admin_user)
    v2 = _venta(u2, cliente, admin_user)

    r = auth_client.get(f'{BASE}/sales/', {'ordering': 'number'})

    assert [f['number'] for f in r.json()['results']] == sorted([v1.number, v2.number])
    r = auth_client.get(f'{BASE}/sales/', {'ordering': '-number'})
    assert [f['number'] for f in r.json()['results']] == sorted([v1.number, v2.number], reverse=True)


def test_lista_de_ventas_no_hace_consultas_por_fila(
    auth_client, constructora_on, gab3, admin_user, django_assert_max_num_queries,
):
    proyecto, unidades = gab3
    for unidad in unidades:
        _venta(unidad, CustomerFactory(), admin_user, primera_cuota=_hoy() - timedelta(days=10))

    with django_assert_max_num_queries(8):
        r = auth_client.get(f'{BASE}/sales/')

    assert r.status_code == 200 and len(r.json()['results']) == 4


# ---------------------------------------------------------------------------
# 1c · Unidades en bloque
# ---------------------------------------------------------------------------


@pytest.fixture
def torre(tenant_schema):
    """Edificio de 6 pisos con precio base y 4 tipos (uno por posición)."""
    proyecto = ProjectFactory(
        code='GAB3', currency='USD', base_price=D('128894.00'), price_per_floor=D('2500.00'),
    )
    edificio = BuildingFactory(project=proyecto, name='Edificio 3', floors=6)
    tipos = [
        UnitTypeFactory(project=proyecto, name=f'Tipo {letra}', area_m2=area)
        for letra, area in zip('ABCD', ['96.40', '88.50', '118.00', '105.25'], strict=True)
    ]
    return proyecto, edificio, tipos


def _bulk(client, edificio, tipos, **extra):
    cuerpo = {
        'positions': [{'suffix': f'{n:02d}', 'unit_type': str(t.pk)} for n, t in enumerate(tipos, start=1)],
        **extra,
    }
    return client.post(f'{BASE}/buildings/{edificio.pk}/units/bulk/', cuerpo, format='json')


def test_bulk_crea_piso_por_posicion_con_precio_por_piso(auth_client, constructora_on, torre, admin_user):
    proyecto, edificio, tipos = torre

    r = _bulk(auth_client, edificio, tipos)

    assert r.status_code == 201, r.content
    assert r.json() == {'created': 24, 'skipped': 0}
    assert edificio.units.count() == 24
    u601 = edificio.units.get(number='601')
    assert u601.floor == 6
    assert u601.list_price.amount == D('141394.00')        # base + 5 × 2,500
    assert str(u601.list_price.currency) == 'USD'
    assert u601.unit_type == tipos[0] and u601.area_m2 == D('96.40')
    assert u601.status == 'disponible'
    assert u601.created_by == admin_user and u601.updated_by == admin_user
    assert edificio.units.get(number='104').list_price.amount == D('128894.00')
    assert edificio.units.get(number='304').area_m2 == D('105.25')


def test_bulk_con_pisos_elegidos(auth_client, constructora_on, torre):
    proyecto, edificio, tipos = torre

    r = _bulk(auth_client, edificio, tipos[:2], floors=[2, 4])

    assert r.status_code == 201, r.content
    assert r.json() == {'created': 4, 'skipped': 0}
    assert set(edificio.units.values_list('number', flat=True)) == {'201', '202', '401', '402'}


def test_bulk_salta_las_que_existen(auth_client, constructora_on, torre):
    proyecto, edificio, tipos = torre
    previa = UnitFactory(building=edificio, unit_type=tipos[1], floor=1, number='101', list_price=D('1.00'))

    r = _bulk(auth_client, edificio, tipos)

    assert r.status_code == 201, r.content
    assert r.json() == {'created': 23, 'skipped': 1}
    previa.refresh_from_db()
    assert previa.list_price.amount == D('1.00') and previa.unit_type == tipos[1]   # no se toca
    assert _bulk(auth_client, edificio, tipos).json() == {'created': 0, 'skipped': 24}


def test_bulk_rechaza_tipo_de_otro_proyecto_y_mas_de_500(auth_client, constructora_on, torre):
    proyecto, edificio, tipos = torre
    ajeno = UnitTypeFactory()

    r = auth_client.post(
        f'{BASE}/buildings/{edificio.pk}/units/bulk/',
        {'positions': [{'suffix': '01', 'unit_type': str(ajeno.pk)}]}, format='json',
    )
    assert r.status_code == 400
    assert 'otro proyecto' in str(r.json())

    muchas = [{'suffix': f'{n:02d}', 'unit_type': str(tipos[0].pk)} for n in range(1, 100)]   # 99 × 6 = 594
    r = auth_client.post(f'{BASE}/buildings/{edificio.pk}/units/bulk/', {'positions': muchas}, format='json')
    assert r.status_code == 400
    assert '500' in str(r.json())
    assert edificio.units.count() == 0

    # Por debajo del tope sí cabe.
    ok = [{'suffix': f'{n:02d}', 'unit_type': str(tipos[0].pk)} for n in range(1, 84)]   # 83 × 6 = 498
    assert auth_client.post(
        f'{BASE}/buildings/{edificio.pk}/units/bulk/', {'positions': ok}, format='json',
    ).status_code == 201


def test_bulk_rechaza_pisos_sufijos_y_proyecto_sin_precio(auth_client, constructora_on, torre):
    proyecto, edificio, tipos = torre

    assert _bulk(auth_client, edificio, tipos, floors=[7]).status_code == 400      # el edificio tiene 6
    assert _bulk(auth_client, edificio, tipos, floors=[0]).status_code == 400
    for suffix in ('1', '001', 'ab', '1a', ''):
        r = auth_client.post(
            f'{BASE}/buildings/{edificio.pk}/units/bulk/',
            {'positions': [{'suffix': suffix, 'unit_type': str(tipos[0].pk)}]}, format='json',
        )
        assert r.status_code == 400, suffix
    repetida = {'positions': [{'suffix': '01', 'unit_type': str(tipos[0].pk)}] * 2}
    assert auth_client.post(
        f'{BASE}/buildings/{edificio.pk}/units/bulk/', repetida, format='json',
    ).status_code == 400
    assert auth_client.post(f'{BASE}/buildings/{edificio.pk}/units/bulk/', {'positions': []}, format='json'
                            ).status_code == 400
    assert edificio.units.count() == 0

    Project.objects.filter(pk=proyecto.pk).update(base_price=None)
    r = _bulk(auth_client, edificio, tipos)
    assert r.status_code == 400
    assert 'precio base' in str(r.json())
    assert edificio.units.count() == 0


def test_bulk_sin_precio_por_piso_usa_el_base(auth_client, constructora_on, torre):
    proyecto, edificio, tipos = torre
    Project.objects.filter(pk=proyecto.pk).update(price_per_floor=None)

    assert _bulk(auth_client, edificio, tipos[:1], floors=[3]).status_code == 201
    assert edificio.units.get(number='301').list_price.amount == D('128894.00')


def test_bulk_exige_projects_manage(api_client, constructora_on, torre, user_factory):
    proyecto, edificio, tipos = torre
    api_client.force_authenticate(user=user_factory(role='cashier'))     # sólo projects.view

    r = _bulk(api_client, edificio, tipos)

    assert r.status_code == 403
    assert r.json()['required_permission'] == 'constructora.projects.manage'
    assert edificio.units.count() == 0


def test_bulk_modulo_apagado_da_404(auth_client, tenant_schema):
    edificio = BuildingFactory()
    assert auth_client.post(
        f'{BASE}/buildings/{edificio.pk}/units/bulk/', {'positions': []}, format='json',
    ).status_code == 404


# ---------------------------------------------------------------------------
# 1d · Origen propio del tenant
# ---------------------------------------------------------------------------

DOMINIO = 'tenant.test.localhost'


@pytest.fixture
def clave(constructora_on, tenant_schema, admin_user):
    cache.clear()
    key = rotate_public_key(admin_user)
    ajustes = get_settings()
    ajustes.allowed_origins = []
    ajustes.save(update_fields=['allowed_origins'])
    yield {'HTTP_X_CREDIFLUX_KEY': key}
    cache.clear()


def test_origen_propio_del_tenant_recibe_cors(api_client, clave):
    # Sin ningún origen configurado: la propia app del tenant (dominios del tenant, http o https y
    # el puerto de FRONTEND_URL en desarrollo) puede llamar a la API pública con la clave.
    for origen in (f'https://{DOMINIO}', f'http://{DOMINIO}', f'http://{DOMINIO}:3000'):
        r = api_client.get(PUBLIC, HTTP_ORIGIN=origen, **clave)
        assert r.status_code == 200, origen
        assert r['Access-Control-Allow-Origin'] == origen


def test_origen_propio_sigue_exigiendo_la_clave(api_client, clave):
    r = api_client.get(PUBLIC, HTTP_ORIGIN=f'https://{DOMINIO}')
    assert r.status_code == 401
    r = api_client.get(PUBLIC, HTTP_ORIGIN=f'https://{DOMINIO}', HTTP_X_CREDIFLUX_KEY='pk_live_incorrecta')
    assert r.status_code == 401


def test_origen_ajeno_sigue_sin_cors(api_client, clave):
    for origen in (
        'https://evil.example', f'https://{DOMINIO}.evil.example',
        f'https://evil.{DOMINIO}', f'http://{DOMINIO}:9999', 'https://otro.test.localhost', 'null',
    ):
        r = api_client.get(PUBLIC, HTTP_ORIGIN=origen, **clave)
        assert r.status_code == 200
        assert 'Access-Control-Allow-Origin' not in r, origen


def test_origen_propio_con_modulo_apagado_no_abre_cors(api_client, clave, tenant_modules):
    tenant_modules([])
    r = api_client.options(
        PUBLIC, HTTP_ORIGIN=f'https://{DOMINIO}', HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
    )
    assert 'Access-Control-Allow-Origin' not in r


def test_origen_propio_no_estorba_a_los_configurados(api_client, clave):
    ajustes = get_settings()
    ajustes.allowed_origins = ['https://martinsa.com.do']
    ajustes.save(update_fields=['allowed_origins'])

    r = api_client.get(PUBLIC, HTTP_ORIGIN='https://martinsa.com.do', **clave)
    assert r['Access-Control-Allow-Origin'] == 'https://martinsa.com.do'


# ---------------------------------------------------------------------------
# 1e · Datos de demostración
# ---------------------------------------------------------------------------


def test_demo_se_niega_sin_debug(settings, constructora_on, tenant_schema, admin_user):
    settings.DEBUG = False

    with pytest.raises(CommandError, match='DEBUG'):
        call_command('constructora_demo', schema=tenant_schema.schema_name)

    assert not Project.objects.exists()


def test_demo_en_produccion_solo_entra_en_la_empresa_de_demostracion(
    settings, constructora_on, tenant_schema, admin_user, monkeypatch,
):
    from apps.constructora.management.commands import constructora_demo

    settings.DEBUG = False
    # Pedirlo no basta: la empresa de las pruebas no es la de demostración.
    with pytest.raises(CommandError, match='no es una empresa de demostración'):
        call_command('constructora_demo', schema=tenant_schema.schema_name, produccion=True)
    assert not Project.objects.exists()

    monkeypatch.setattr(constructora_demo, 'DEMO_SCHEMAS', (tenant_schema.schema_name,))
    with pytest.raises(CommandError, match='DEBUG'):                          # sin pedirlo, sigue negándose
        call_command('constructora_demo', schema=tenant_schema.schema_name)
    assert not Project.objects.exists()

    call_command('constructora_demo', schema=tenant_schema.schema_name, produccion=True)
    assert Project.objects.count() == 4


def test_demo_trae_tres_proyectos_mas_y_no_duplica(settings, constructora_on, tenant_schema, admin_user):
    settings.DEBUG = True

    call_command('constructora_demo', schema=tenant_schema.schema_name)
    call_command('constructora_demo', schema=tenant_schema.schema_name)

    proyectos = {p.code: p for p in Project.objects.all()}
    assert set(proyectos) == {'GAB3', 'ALT1', 'BRB', 'VJ2'}
    assert not any(p.notify_buyer for p in proyectos.values())                # la demo nunca avisa a nadie
    assert (proyectos['ALT1'].currency, proyectos['BRB'].currency, proyectos['VJ2'].currency) == ('DOP', 'USD', 'DOP')
    assert proyectos['VJ2'].status == 'planificado'
    unidades = {c: Unit.objects.filter(building__project=p).count() for c, p in proyectos.items()}
    assert unidades == {'GAB3': 72, 'ALT1': 40, 'BRB': 48, 'VJ2': 32}
    # La moneda de cada unidad es la de su proyecto.
    assert {str(u.list_price.currency) for u in Unit.objects.filter(building__project=proyectos['ALT1'])} == {'DOP'}

    ventas = Sale.objects.exclude(unit__building__project=proyectos['GAB3'])
    assert ventas.count() == 9 and not ventas.filter(notify_buyer=True).exists()
    assert ventas.filter(status='activa').count() == 5
    assert Unit.objects.filter(building__project=proyectos['ALT1'], status='vendida').count() == 3

    # Cuatro quedan «separadas por confirmar»: dos sin pagar y dos con el depósito sin confirmar.
    separadas = ventas.filter(status='separada')
    assert separadas.count() == 4
    assert Unit.objects.filter(sales__in=separadas, status='bloqueada').count() == 4
    hoy = timezone.localdate()
    assert all(0 < (hoy - s.reservation_date).days < 10 for s in separadas)
    por_confirmar = SalePayment.objects.filter(sale__in=separadas, status='completado')
    assert por_confirmar.count() == 2 and not any(p.deposit_confirmed for p in por_confirmar)
    assert not Sale.objects.filter(unit__building__project=proyectos['VJ2']).exists()

    atrasada = ventas.get(unit__number='104')
    assert atrasada.currency == 'DOP' and atrasada.agreed_price.amount == D('6250000.00')
    assert atrasada.seller.user is None and atrasada.seller.name == 'Rafael Tejada'
    assert [i.status for i in atrasada.items.filter(kind='cuota').order_by('order')[:4]] == ['pagado'] * 3 + ['pendiente']
    pagos = SalePayment.objects.filter(sale=atrasada, status='completado')
    assert pagos.count() == 5 and all(p.deposit_confirmed and str(p.amount.currency) == 'DOP' for p in pagos)

    # ALT1 paga 3 % al firmar: ganada con la firma pagada, pendiente en la recién separada.
    comisiones = {c.sale.unit.number: c for c in Commission.objects.filter(sale__unit__building__project=proyectos['ALT1'])}
    assert comisiones['104'].status == 'ganada' and comisiones['104'].amount.amount == D('187500.00')
    assert comisiones['502'].status == 'pendiente'
    assert Lead.objects.count() == 7


def test_demo_exige_un_schema_que_exista(settings, constructora_on, tenant_schema):
    settings.DEBUG = True
    with pytest.raises(CommandError, match='no existe'):
        call_command('constructora_demo', schema='no_existe')


def test_demo_es_idempotente_y_se_niega_sin_debug(settings, constructora_on, tenant_schema, admin_user):
    settings.DEBUG = True

    call_command('constructora_demo', schema=tenant_schema.schema_name)
    call_command('constructora_demo', schema=tenant_schema.schema_name)      # la segunda no duplica nada

    proyecto = Project.objects.get(code='GAB3')
    assert proyecto.name == 'Residencial Gabriel III' and proyecto.currency == 'USD'
    assert proyecto.base_price == D('128894.00') and proyecto.price_per_floor == D('2500.00')
    assert Building.objects.filter(project=proyecto).count() == 3
    assert Unit.objects.filter(building__project=proyecto).count() == 72
    assert Unit.objects.get(building__name='Edificio 3', number='302').list_price.amount == D('133894.00')
    assert Unit.objects.get(building__name='Edificio 3', number='302').status == 'vendida'
    assert Unit.objects.filter(building__project=proyecto, status='disponible').count() == 71

    venta = Sale.objects.get(unit__building__project=proyecto)
    assert venta.number == 'VT-2025-0042'
    assert venta.customer.get_full_name() == 'Laura Méndez Ortiz'
    assert venta.unit.number == '302' and venta.unit.building.name == 'Edificio 3'
    assert venta.agreed_price.amount == D('133894.00') and venta.initial_amount.amount == D('33473.50')
    assert venta.status == 'activa'
    assert venta.notify_buyer is False and proyecto.notify_buyer is False      # la demo nunca avisa a nadie

    items = list(venta.items.order_by('order'))
    assert len(items) == 45
    assert items[0].kind == 'separacion' and items[0].amount.amount == D('1000.00')
    assert items[1].kind == 'firma' and items[1].amount.amount == D('2000.00')
    cuotas = [i for i in items if i.kind == 'cuota']
    assert len(cuotas) == 40
    assert {c.amount.amount for c in cuotas[:39]} == {D('511.84')} and cuotas[39].amount.amount == D('511.74')
    assert [c.status for c in cuotas[:6]] == ['pagado'] * 5 + ['pendiente']

    pagos = list(SalePayment.objects.filter(sale=venta, status='completado'))
    assert len(pagos) == 7                                                    # separación, firma y 5 cuotas
    assert all(p.deposit_confirmed for p in pagos)
    en_pesos = [p for p in pagos if str(p.amount.currency) == 'DOP']
    assert len(en_pesos) == 1
    assert en_pesos[0].rate == D('62.50') and en_pesos[0].amount.amount == D('31990.00')
    assert en_pesos[0].converted_amount.amount == D('511.84')

    assert Lead.objects.filter(project=proyecto).count() == 2
    cuentas = BankAccount.objects.filter(name__startswith='Cuenta Gabriel III')
    assert sorted(c.currency for c in cuentas) == ['DOP', 'USD']
