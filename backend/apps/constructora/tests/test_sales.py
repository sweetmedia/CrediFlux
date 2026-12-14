"""Ventas: candado de la unidad, ciclo de vida y API interna (los pagos llegan en la Task 8)."""
import threading
from datetime import date
from decimal import Decimal as D

import pytest
from django.db import connection, connections
from django.db.models import ProtectedError
from djmoney.money import Money

from apps.audit.models import AuditLog
from apps.constructora import sales as sales_service
from uuid import uuid4

from apps.constructora.models import PlanItem, Sale, SaleSequence, SellerProfile, Unit
from apps.constructora.sales import (
    SaleError,
    cancel_sale,
    create_sale,
    next_number,
    next_sale_number,
)
from tests.factories import (
    BuildingFactory,
    CustomerFactory,
    ProjectFactory,
    UnitFactory,
    UserFactory,
)

BASE = '/api/constructora'


@pytest.fixture
def unidad(tenant_schema):
    proyecto = ProjectFactory(code='GAB3', currency='USD', delivery_date=date(2029, 1, 31))
    return UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))


@pytest.fixture
def cliente(tenant_schema):
    return CustomerFactory()


def _datos_venta(unidad, cliente, **extra):
    """Caso canónico del spec: 133,894.00 al 25 %, 1,000 + 2,000 + 2 × 5,000 y 40 cuotas."""
    return {
        'customer': str(cliente.pk), 'unit': str(unidad.pk),
        'agreed_price': '133894.00', 'initial_pct': '25',
        'reservation': '1000.00', 'signing': '2000.00',
        'extras': [
            {'due_date': '2027-06-15', 'amount': '5000.00'},
            {'due_date': '2027-12-15', 'amount': '5000.00'},
        ],
        'installments': 40, 'first_due': '2026-09-30',
        'reservation_date': '2026-06-01', 'signing_date': '2026-08-01',
        **extra,
    }


def _crear(client, unidad, cliente, **extra):
    return client.post(f'{BASE}/sales/', _datos_venta(unidad, cliente, **extra), format='json')


def _lineas_canonicas(precio=D('133894.00')):
    from apps.constructora.plan import build_plan

    return build_plan(
        price=precio, initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(date(2027, 6, 15), D('5000')), (date(2027, 12, 15), D('5000'))],
        installments=40, first_due=date(2026, 9, 30), reservation_date=date(2026, 6, 1),
        signing_date=date(2026, 8, 1), delivery_date=date(2029, 1, 31),
    )


def _venta(unidad, cliente, user, *, reservation_date=date(2026, 6, 1)):
    return create_sale(
        customer=cliente, unit=unidad, seller=user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas_canonicas(), reservation_date=reservation_date, user=user,
    )


def _estado_unidad(unidad):
    return Unit.objects.get(pk=unidad.pk).status


# ---------------------------------------------------------------------------
# Crear
# ---------------------------------------------------------------------------


def test_crear_venta_bloquea_la_unidad(auth_client, constructora_on, unidad, cliente):
    r = _crear(auth_client, unidad, cliente)
    assert r.status_code == 201, r.json()
    data = r.json()
    assert data['number'] == 'VT-2026-0001'
    assert data['status'] == 'separada'
    assert data['currency'] == 'USD'
    assert data['agreed_price'] == '133894.00'
    assert data['initial_amount'] == '33473.50'
    assert data['delivery_balance'] == '100420.50'
    vendedor = SellerProfile.objects.get(user=auth_client.user)  # sin vendedor, el usuario del request
    assert data['seller'] == str(vendedor.pk) and data['seller_name'] == auth_client.user.get_full_name()
    assert len(data['items']) == 45
    assert data['items'][0] == {
        'id': data['items'][0]['id'], 'kind': 'separacion', 'order': 1, 'due_date': '2026-06-01',
        'amount': '1000.00', 'paid_amount': '0.00', 'pending': '1000.00', 'status': 'pendiente',
    }
    assert data['paid_total'] == '0.00'
    assert data['pending_total'] == '33473.50'
    assert _estado_unidad(unidad) == 'bloqueada'

    venta = Sale.objects.get(pk=data['id'])
    assert venta.created_by == auth_client.user
    assert sum(i.amount.amount for i in venta.items.exclude(kind='entrega')) == D('33473.50')
    log = AuditLog.objects.get(model_name='Sale', object_id=str(venta.pk), action='create')
    assert log.changes['status'] == {'old': None, 'new': 'separada'}
    assert log.extra_data['unit_status'] == 'bloqueada'


def test_numeros_consecutivos_por_anio(constructora_on, tenant_schema, admin_user):
    proyecto = ProjectFactory()
    unidades = [UnitFactory(building=BuildingFactory(project=proyecto)) for _ in range(3)]
    cliente = CustomerFactory()
    v1 = _venta(unidades[0], cliente, admin_user)
    v2 = _venta(unidades[1], cliente, admin_user)
    v3 = _venta(unidades[2], cliente, admin_user, reservation_date=date(2027, 1, 5))
    assert [v1.number, v2.number, v3.number] == ['VT-2026-0001', 'VT-2026-0002', 'VT-2027-0001']
    assert next_sale_number(2026) == 'VT-2026-0003'
    # El contador de pagos (Task 8) es otra clave del mismo modelo.
    assert next_number('pago', 2026) == 'PV-2026-000001'
    assert next_number('pago', 2026) == 'PV-2026-000002'
    assert SaleSequence.objects.get(kind='venta', year=2026).last == 3
    with pytest.raises(ValueError):
        next_number('otro', 2026)


def test_fecha_de_separacion_anterior_al_2000_da_400(auth_client, constructora_on, unidad, cliente, admin_user):
    r = _crear(auth_client, unidad, cliente, reservation_date='1999-12-31', signing_date='2026-08-01')
    assert r.status_code == 400
    assert 'reservation_date' in r.json()
    r = auth_client.post(f'{BASE}/plan-preview/', {
        'unit': str(unidad.pk), 'reservation_date': '1900-01-01',
    }, format='json')
    assert r.status_code == 400 and 'reservation_date' in r.json()
    # El servicio también la rechaza: no quedan contadores VT-1900-….
    with pytest.raises(SaleError):
        _venta(unidad, cliente, admin_user, reservation_date=date(1900, 1, 1))
    assert not Sale.objects.exists()
    assert not SaleSequence.objects.exists()
    assert _estado_unidad(unidad) == 'disponible'


def test_plan_editado_que_no_suma_el_inicial_da_400(auth_client, constructora_on, unidad, cliente):
    lineas = [
        {'kind': line.kind, 'order': line.order, 'due_date': line.due_date.isoformat(),
         'amount': str(line.amount)}
        for line in _lineas_canonicas()
    ]
    lineas[5]['amount'] = '600.00'  # una cuota cambiada sin compensar
    datos = {
        'customer': str(cliente.pk), 'unit': str(unidad.pk), 'agreed_price': '133894.00',
        'initial_pct': '25', 'reservation_date': '2026-06-01', 'lines': lineas,
    }
    r = auth_client.post(f'{BASE}/sales/', datos, format='json')
    assert r.status_code == 400
    assert 'no coincide con el inicial' in str(r.json())
    assert Sale.objects.count() == 0
    assert _estado_unidad(unidad) == 'disponible'


def test_plan_editado_que_suma_se_guarda_tal_cual(auth_client, constructora_on, unidad, cliente):
    lineas = [
        {'kind': line.kind, 'order': line.order, 'due_date': line.due_date.isoformat(),
         'amount': str(line.amount)}
        for line in _lineas_canonicas()
    ]
    lineas[4]['amount'] = '411.84'   # una cuota baja 100 …
    lineas[5]['amount'] = '611.84'   # … y la siguiente sube 100
    lineas[2]['due_date'] = '2027-07-15'  # y un adicional se mueve
    datos = {
        'customer': str(cliente.pk), 'unit': str(unidad.pk), 'agreed_price': '133894.00',
        'initial_pct': '25', 'reservation_date': '2026-06-01', 'lines': lineas,
    }
    r = auth_client.post(f'{BASE}/sales/', datos, format='json')
    assert r.status_code == 201, r.json()
    items = {i['order']: i for i in r.json()['items']}
    assert items[5]['amount'] == '411.84' and items[6]['amount'] == '611.84'
    assert items[3]['due_date'] == '2027-07-15'


def test_plan_editado_con_entrega_distinta_al_saldo_da_400(auth_client, constructora_on, unidad, cliente):
    lineas = [
        {'kind': line.kind, 'order': line.order, 'due_date': line.due_date.isoformat(),
         'amount': str(line.amount)}
        for line in _lineas_canonicas()
    ]
    lineas[-1]['amount'] = '90000.00'  # el saldo real es 100,420.50
    datos = {
        'customer': str(cliente.pk), 'unit': str(unidad.pk), 'agreed_price': '133894.00',
        'initial_pct': '25', 'reservation_date': '2026-06-01', 'lines': lineas,
    }
    r = auth_client.post(f'{BASE}/sales/', datos, format='json')
    assert r.status_code == 400
    assert 'entrega' in str(r.json())
    assert Sale.objects.count() == 0


def test_unidad_bloqueada_o_vendida_no_se_puede_tomar(auth_client, constructora_on, unidad, cliente):
    for estado in ('bloqueada', 'vendida'):
        Unit.objects.filter(pk=unidad.pk).update(status=estado)
        r = _crear(auth_client, unidad, cliente)
        assert r.status_code == 400
        assert 'no está disponible' in str(r.json())
    assert Sale.objects.count() == 0
    assert not SaleSequence.objects.exists()  # el número no se consume en un intento fallido


def test_create_sale_rechaza_unidad_tomada(constructora_on, unidad, cliente, admin_user):
    _venta(unidad, cliente, admin_user)
    with pytest.raises(SaleError):
        _venta(unidad, CustomerFactory(), admin_user)
    assert Sale.objects.count() == 1


def test_moneda_de_la_venta_es_la_del_proyecto(auth_client, constructora_on, tenant_schema, cliente):
    proyecto = ProjectFactory(currency='DOP')
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))
    r = _crear(auth_client, unidad, cliente, currency='USD')  # se ignora
    assert r.status_code == 201, r.json()
    venta = Sale.objects.get(pk=r.json()['id'])
    assert venta.currency == 'DOP'
    assert str(venta.agreed_price.currency) == 'DOP'
    assert {str(i.amount.currency) for i in venta.items.all()} == {'DOP'}


def test_vendedor_explicito(auth_client, constructora_on, unidad, cliente, user_factory):
    vendedor = SellerProfile.for_user(user_factory(role='manager'))
    r = _crear(auth_client, unidad, cliente, seller=str(vendedor.pk))
    assert r.status_code == 201, r.json()
    assert r.json()['seller'] == str(vendedor.pk)


def test_vendedor_que_no_entra_al_sistema(auth_client, constructora_on, unidad, cliente):
    luna = SellerProfile.objects.create(name='Corredora Luna', kind='externo')
    r = _crear(auth_client, unidad, cliente, seller=str(luna.pk))
    assert r.status_code == 201, r.json()
    assert (r.json()['seller'], r.json()['seller_name'], r.json()['seller_kind']) == (
        str(luna.pk), 'Corredora Luna', 'externo',
    )


def test_vendedor_dado_de_baja_ajeno_o_inexistente_no_vende(auth_client, constructora_on, unidad, cliente, user_factory):
    baja = SellerProfile.objects.create(name='Ya No Vende', kind='externo', is_active=False)
    sin_usuario_activo = SellerProfile.objects.create(user=user_factory(role='manager', is_active=False))
    ajeno = SellerProfile.objects.create(user=user_factory(tenant=None, role='admin'))
    usuario = user_factory(role='manager')  # el id de un usuario ya no sirve: va el del vendedor
    for vendedor in (baja.pk, sin_usuario_activo.pk, ajeno.pk, usuario.pk, uuid4()):
        r = _crear(auth_client, unidad, cliente, seller=str(vendedor))
        assert r.status_code == 400 and 'seller' in r.json(), vendedor
    assert not Sale.objects.exists()


def test_parametros_omitidos_toman_los_del_proyecto(auth_client, constructora_on, unidad, cliente):
    datos = {
        'customer': str(cliente.pk), 'unit': str(unidad.pk),
        'reservation_date': '2026-06-01', 'first_due': '2026-07-01',
    }
    r = auth_client.post(f'{BASE}/sales/', datos, format='json')
    assert r.status_code == 201, r.json()
    data = r.json()
    assert data['agreed_price'] == '133894.00'  # precio de lista
    assert data['initial_pct'] == '25.00'
    kinds = [i['kind'] for i in data['items']]
    assert kinds == ['separacion', 'firma'] + ['cuota'] * 40 + ['entrega']
    assert data['items'][0]['amount'] == '1000.00' and data['items'][1]['amount'] == '2000.00'
    assert data['items'][-1]['due_date'] == '2029-01-31'  # entrega del proyecto


@pytest.fixture
def datos_concurrencia(transactional_db, tenant):
    """Datos confirmados (no en la transacción del test) para dos hilos con su propia conexión.

    Al terminar borra lo que quedó en el schema público (usuario y filas de AuditLog) y deja
    la conexión en el schema del tenant: el flush de pytest-django vacía sólo el schema
    activo, y así no toca los tenants, dominios ni roles de la sesión.
    """
    connection.set_schema_to_public()
    logs_previos = set(AuditLog.objects.values_list('pk', flat=True))
    connection.set_tenant(tenant)
    proyecto = ProjectFactory()
    unidad = UnitFactory(building=BuildingFactory(project=proyecto))
    clientes = [CustomerFactory(), CustomerFactory()]
    usuario = UserFactory(tenant=tenant, role='manager')
    try:
        yield unidad, clientes, usuario
    finally:
        try:
            connection.set_tenant(tenant)
            Sale.objects.all().delete()
            SaleSequence.objects.all().delete()
            Unit.objects.filter(building__project=proyecto).delete()
            proyecto.delete()
            for c in clientes:
                c.delete()
            usuario.delete()
            connection.set_schema_to_public()
            AuditLog.objects.exclude(pk__in=logs_previos).delete()
        finally:
            connection.set_tenant(tenant)


@pytest.mark.django_db(transaction=True)
def test_dos_ventas_simultaneas_sobre_la_misma_unidad(datos_concurrencia, tenant):
    unidad, clientes, usuario = datos_concurrencia
    barrera = threading.Barrier(2, timeout=10)  # un hilo caído no cuelga al otro
    resultados = []

    def vender(cliente):
        conn = connections['default']
        conn.set_tenant(tenant)
        try:
            barrera.wait()
            create_sale(
                customer=cliente, unit=unidad, seller=usuario, agreed_price=D('133894.00'),
                initial_pct=D('25'), lines=_lineas_canonicas(), reservation_date=date(2026, 6, 1),
                user=usuario,
            )
            resultados.append('ok')
        except SaleError:
            resultados.append('error')
        except Exception as exc:  # noqa: BLE001 — cualquier otra cosa hace fallar el test
            resultados.append(repr(exc))
        finally:
            conn.close()

    hilos = [threading.Thread(target=vender, args=(c,), daemon=True) for c in clientes]
    for h in hilos:
        h.start()
    for h in hilos:
        h.join(timeout=30)

    assert sorted(resultados) == ['error', 'ok']
    vivas = Sale.objects.filter(unit=unidad).exclude(status='cancelada')
    assert vivas.count() == 1
    assert vivas.get().number == 'VT-2026-0001'
    assert _estado_unidad(unidad) == 'bloqueada'


# ---------------------------------------------------------------------------
# Cancelar
# ---------------------------------------------------------------------------


def test_cancelar_exige_motivo_y_libera_la_unidad(auth_client, constructora_on, unidad, cliente):
    venta_id = _crear(auth_client, unidad, cliente).json()['id']
    url = f'{BASE}/sales/{venta_id}/cancel/'
    for cuerpo in ({}, {'reason': '   '}):
        r = auth_client.post(url, cuerpo, format='json')
        assert r.status_code == 400
        assert 'motivo' in str(r.json()).lower()
    assert _estado_unidad(unidad) == 'bloqueada'

    r = auth_client.post(url, {'reason': 'El cliente desistió'}, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['monto_cobrado'] == '0.00'
    assert r.json()['sale']['status'] == 'cancelada'
    venta = Sale.objects.get(pk=venta_id)
    assert venta.status == 'cancelada'
    assert venta.cancel_reason == 'El cliente desistió'
    assert venta.cancelled_by == auth_client.user and venta.cancelled_at is not None
    assert _estado_unidad(unidad) == 'disponible'
    log = AuditLog.objects.get(model_name='Sale', object_id=str(venta.pk), action='update')
    assert log.changes['status'] == {'old': 'separada', 'new': 'cancelada'}
    assert log.extra_data['reason'] == 'El cliente desistió'
    assert log.extra_data['collected'] == '0.00'


def test_cancelar_dos_veces_da_400(auth_client, constructora_on, unidad, cliente):
    venta_id = _crear(auth_client, unidad, cliente).json()['id']
    url = f'{BASE}/sales/{venta_id}/cancel/'
    assert auth_client.post(url, {'reason': 'Desistió'}, format='json').status_code == 200
    r = auth_client.post(url, {'reason': 'Otra vez'}, format='json')
    assert r.status_code == 400
    assert Sale.objects.get(pk=venta_id).cancel_reason == 'Desistió'


def test_cancel_sale_devuelve_lo_cobrado(constructora_on, unidad, cliente, admin_user):
    venta = _venta(unidad, cliente, admin_user)
    # Los pagos llegan en la Task 8; aquí se simula lo cobrado sobre los ítems.
    sep = venta.items.get(kind='separacion')
    sep.paid_amount = Money(D('1000.00'), 'USD')
    sep.status = 'pagado'
    sep.save()
    assert cancel_sale(venta, reason='Desistió', user=admin_user) == D('1000.00')


def test_unidad_cancelada_se_puede_vender_de_nuevo(auth_client, constructora_on, unidad, cliente):
    primera = _crear(auth_client, unidad, cliente).json()
    auth_client.post(f'{BASE}/sales/{primera["id"]}/cancel/', {'reason': 'Desistió'}, format='json')
    r = _crear(auth_client, unidad, CustomerFactory())
    assert r.status_code == 201, r.json()
    assert r.json()['number'] == 'VT-2026-0002'
    assert _estado_unidad(unidad) == 'bloqueada'
    assert Sale.objects.filter(unit=unidad).count() == 2


# ---------------------------------------------------------------------------
# Precio
# ---------------------------------------------------------------------------


def test_precio_pactado_distinto_al_de_lista(auth_client, constructora_on, unidad, cliente):
    r = _crear(auth_client, unidad, cliente, agreed_price='130000.00', extras=[], installments=40)
    assert r.status_code == 201, r.json()
    venta = Sale.objects.get(pk=r.json()['id'])
    assert venta.agreed_price == Money(D('130000.00'), 'USD')
    assert venta.initial_amount == Money(D('32500.00'), 'USD')
    assert venta.delivery_balance == Money(D('97500.00'), 'USD')
    assert Unit.objects.get(pk=unidad.pk).list_price == Money(D('133894.00'), 'USD')


def test_cambiar_el_precio_de_lista_no_toca_la_venta(auth_client, constructora_on, unidad, cliente):
    venta_id = _crear(auth_client, unidad, cliente).json()['id']
    r = auth_client.patch(f'{BASE}/units/{unidad.pk}/', {'list_price': '150000.00'}, format='json')
    assert r.status_code == 200, r.json()
    venta = Sale.objects.get(pk=venta_id)
    assert venta.agreed_price == Money(D('133894.00'), 'USD')
    assert venta.initial_amount == Money(D('33473.50'), 'USD')
    assert auth_client.get(f'{BASE}/sales/{venta_id}/').json()['agreed_price'] == '133894.00'


# ---------------------------------------------------------------------------
# Vista previa y API
# ---------------------------------------------------------------------------


def test_plan_preview_devuelve_el_caso_canonico_sin_guardar(auth_client, constructora_on, unidad, cliente):
    datos = _datos_venta(unidad, cliente)
    del datos['customer']
    r = auth_client.post(f'{BASE}/plan-preview/', datos, format='json')
    assert r.status_code == 200, r.json()
    data = r.json()
    assert data['currency'] == 'USD'
    assert data['initial_amount'] == '33473.50'
    assert data['delivery_balance'] == '100420.50'
    cuotas = [line['amount'] for line in data['lines'] if line['kind'] == 'cuota']
    assert cuotas == ['511.84'] * 39 + ['511.74']
    assert data['lines'][-1] == {'kind': 'entrega', 'order': 45, 'due_date': '2029-01-31', 'amount': '100420.50'}
    assert Sale.objects.count() == 0
    assert PlanItem.objects.count() == 0
    assert not SaleSequence.objects.exists()
    assert _estado_unidad(unidad) == 'disponible'


def test_plan_preview_con_parametros_invalidos_da_400(auth_client, constructora_on, unidad, cliente):
    datos = _datos_venta(unidad, cliente, reservation='40000.00')
    r = auth_client.post(f'{BASE}/plan-preview/', datos, format='json')
    assert r.status_code == 400
    assert 'superan el inicial' in str(r.json())


def test_venta_de_cliente_que_tambien_tiene_prestamo(auth_client, constructora_on, unidad, cliente):
    from apps.loans.models import Loan

    prestamo = Loan.objects.create(
        customer=cliente, loan_type='personal', principal_amount=Money(D('25000.00'), 'DOP'),
        interest_rate=D('5.00'), interest_type='french', term_months=6,
        payment_frequency='monthly', payment_amount=Money(D('1.00'), 'DOP'), status='active',
        disbursement_date=date(2026, 1, 1), first_payment_date=date(2026, 2, 1),
    )
    r = _crear(auth_client, unidad, cliente)
    assert r.status_code == 201, r.json()
    assert Loan.objects.filter(customer=cliente).get() == prestamo
    assert Sale.objects.filter(customer=cliente).count() == 1
    assert Loan.objects.get(pk=prestamo.pk).status == 'active'


def test_listado_y_detalle(auth_client, constructora_on, unidad, cliente):
    venta_id = _crear(auth_client, unidad, cliente).json()['id']
    r = auth_client.get(f'{BASE}/sales/')
    assert r.status_code == 200
    assert [v['id'] for v in r.json()['results']] == [venta_id]
    r = auth_client.get(f'{BASE}/sales/{venta_id}/')
    assert r.status_code == 200
    assert r.json()['number'] == 'VT-2026-0001'
    assert r.json()['unit_number'] == unidad.number
    assert r.json()['project_name'] == unidad.building.project.name
    assert len(r.json()['items']) == 45


def test_ventas_sin_patch_ni_delete(auth_client, constructora_on, unidad, cliente):
    venta_id = _crear(auth_client, unidad, cliente).json()['id']
    assert auth_client.patch(f'{BASE}/sales/{venta_id}/', {'status': 'activa'}, format='json').status_code == 405
    assert auth_client.delete(f'{BASE}/sales/{venta_id}/').status_code == 405
    assert Sale.objects.get(pk=venta_id).status == 'separada'


def test_permisos_de_ventas(api_client, constructora_on, unidad, cliente, user_factory):
    api_client.force_authenticate(user=user_factory(role='cashier'))
    assert api_client.get(f'{BASE}/sales/').status_code == 200          # sales.view
    assert _crear(api_client, unidad, cliente).status_code == 403          # sin sales.create
    r = api_client.post(f'{BASE}/plan-preview/', _datos_venta(unidad, cliente), format='json')
    assert r.status_code == 403


def test_modulo_apagado_ventas_da_404(auth_client, unidad):
    assert auth_client.get(f'{BASE}/sales/').status_code == 404
    assert auth_client.post(f'{BASE}/plan-preview/', {}, format='json').status_code == 404


# ---------------------------------------------------------------------------
# Estado de la venta
# ---------------------------------------------------------------------------


def _pagar(item):
    item.paid_amount = item.amount
    item.status = 'pagado'
    item.save()


def test_refresh_sin_pago_confirmado_queda_separada(constructora_on, unidad, cliente, admin_user):
    venta = _venta(unidad, cliente, admin_user)
    _pagar(venta.items.get(kind='separacion'))
    sales_service.refresh_sale_status(venta, user=admin_user)
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    assert _estado_unidad(unidad) == 'bloqueada'


def test_refresh_activa_salda_y_retrocede(constructora_on, unidad, cliente, admin_user, monkeypatch):
    monkeypatch.setattr(sales_service, 'separation_confirmed', lambda item: True)
    venta = _venta(unidad, cliente, admin_user)

    _pagar(venta.items.get(kind='separacion'))
    sales_service.refresh_sale_status(venta, user=admin_user)
    assert Sale.objects.get(pk=venta.pk).status == 'activa'
    assert _estado_unidad(unidad) == 'vendida'

    for item in venta.items.exclude(kind='entrega'):
        _pagar(item)
    sales_service.refresh_sale_status(venta, user=admin_user)
    venta.refresh_from_db()
    assert venta.status == 'inicial_saldado'
    assert venta.pending_total == D('0') and venta.paid_total == D('33473.50')

    # Un pago anulado (Task 9) deja una cuota pendiente: la venta retrocede.
    cuota = venta.items.filter(kind='cuota').last()
    cuota.paid_amount = Money(D('0'), 'USD')
    cuota.status = 'pendiente'
    cuota.save()
    sales_service.refresh_sale_status(venta, user=admin_user)
    assert Sale.objects.get(pk=venta.pk).status == 'activa'

    # Y si se anula la separación, vuelve a separada y la unidad a bloqueada.
    sep = venta.items.get(kind='separacion')
    sep.paid_amount = Money(D('0'), 'USD')
    sep.status = 'pendiente'
    sep.save()
    sales_service.refresh_sale_status(venta, user=admin_user)
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    assert _estado_unidad(unidad) == 'bloqueada'
    cambios = list(
        AuditLog.objects.filter(model_name='Sale', object_id=str(venta.pk), action='update')
        .order_by('timestamp').values_list('changes__status__new', flat=True)
    )
    assert cambios == ['activa', 'inicial_saldado', 'activa', 'separada']


def test_entregar_solo_desde_inicial_saldado(auth_client, constructora_on, unidad, cliente, monkeypatch):
    venta_id = _crear(auth_client, unidad, cliente).json()['id']
    url = f'{BASE}/sales/{venta_id}/deliver/'
    r = auth_client.post(url, format='json')
    assert r.status_code == 400
    assert Sale.objects.get(pk=venta_id).status == 'separada'

    monkeypatch.setattr(sales_service, 'separation_confirmed', lambda item: True)
    venta = Sale.objects.get(pk=venta_id)
    for item in venta.items.exclude(kind='entrega'):
        _pagar(item)
    sales_service.refresh_sale_status(venta, user=auth_client.user)
    r = auth_client.post(url, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['status'] == 'entregada'
    assert _estado_unidad(unidad) == 'vendida'
    assert AuditLog.objects.filter(
        model_name='Sale', object_id=venta_id, changes__status__new='entregada'
    ).exists()
    # Entregada no se cancela.
    assert auth_client.post(f'{BASE}/sales/{venta_id}/cancel/', {'reason': 'x'}, format='json').status_code == 400


# ---------------------------------------------------------------------------
# Unidad con venta
# ---------------------------------------------------------------------------


def test_unidad_con_venta_no_cambia_de_edificio_ni_de_tipo(auth_client, constructora_on, unidad, cliente):
    from tests.factories import UnitTypeFactory

    proyecto = unidad.building.project
    otro_edificio = BuildingFactory(project=proyecto)
    otro_tipo = UnitTypeFactory(project=proyecto)
    url = f'{BASE}/units/{unidad.pk}/'
    # Sin ventas sí se puede (control).
    r = auth_client.patch(url, {'unit_type': str(otro_tipo.pk)}, format='json')
    assert r.status_code == 200, r.json()
    tipo = otro_tipo

    assert _crear(auth_client, unidad, cliente).status_code == 201
    r = auth_client.patch(url, {'building': str(otro_edificio.pk)}, format='json')
    assert r.status_code == 400 and 'building' in r.json()
    r = auth_client.patch(url, {'unit_type': str(UnitTypeFactory(project=proyecto).pk)}, format='json')
    assert r.status_code == 400 and 'unit_type' in r.json()
    unidad.refresh_from_db()
    assert unidad.building_id != otro_edificio.pk and unidad.unit_type_id == tipo.pk
    # Reenviar los mismos valores y cambiar otros campos sigue valiendo.
    r = auth_client.patch(url, {
        'building': str(unidad.building_id), 'unit_type': str(tipo.pk), 'area_m2': '90.00',
    }, format='json')
    assert r.status_code == 200, r.json()


def test_no_se_borra_unidad_con_venta(auth_client, constructora_on, unidad, cliente):
    venta_id = _crear(auth_client, unidad, cliente).json()['id']
    r = auth_client.delete(f'{BASE}/units/{unidad.pk}/')
    assert r.status_code == 400
    assert 'venta' in r.json()['detail']

    # Cancelada la venta la unidad vuelve a estar disponible, pero la venta sigue apuntándola.
    auth_client.post(f'{BASE}/sales/{venta_id}/cancel/', {'reason': 'Desistió'}, format='json')
    r = auth_client.delete(f'{BASE}/units/{unidad.pk}/')
    assert r.status_code == 400
    assert Unit.objects.filter(pk=unidad.pk).exists()
    with pytest.raises(ProtectedError):
        Unit.objects.get(pk=unidad.pk).delete()


def test_no_se_borra_unidad_que_no_esta_disponible(auth_client, constructora_on, unidad):
    Unit.objects.filter(pk=unidad.pk).update(status='bloqueada')
    r = auth_client.delete(f'{BASE}/units/{unidad.pk}/')
    assert r.status_code == 400
    assert 'disponible' in r.json()['detail']
    Unit.objects.filter(pk=unidad.pk).update(status='disponible')
    assert auth_client.delete(f'{BASE}/units/{unidad.pk}/').status_code == 204


@pytest.mark.parametrize('cambio', ['monto', 'dos'])
def test_create_sale_valida_la_entrega_igual_que_el_serializer(unidad, cliente, admin_user, cambio):
    """La regla «una sola entrega por el saldo» vive en plan.validate_delivery y la usa el servicio."""
    from dataclasses import replace

    lineas = _lineas_canonicas()
    entrega = lineas[-1]
    assert entrega.kind == 'entrega'
    if cambio == 'monto':
        lineas[-1] = replace(entrega, amount=entrega.amount + 1)
    else:
        lineas.append(replace(entrega, order=entrega.order + 1, amount=D('0.01')))
    with pytest.raises(SaleError, match='entrega'):
        create_sale(
            customer=cliente, unit=unidad, seller=admin_user, agreed_price=D('133894.00'),
            initial_pct=D('25'), lines=lineas, reservation_date=date(2026, 6, 1), user=admin_user,
        )
    assert not Sale.objects.exists()
