"""Reacomodar el plan de una venta: lo pendiente del inicial se reparte de nuevo.

Caso canónico (venta de 133,894.00 al 25 % = 33,473.50): pagadas la separación, la firma y 5
cuotas, y 2,500 del primer adicional. Lo pendiente es 25,414.30: 7,500 de adicionales y
17,914.30 en 35 cuotas. Cada reacomodo guarda una `PlanRevision` con el plan anterior.
"""
from datetime import date
from decimal import Decimal as D

import pytest
from djmoney.money import Money
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.cashbox.models import BankAccount
from apps.constructora.models import PaymentAllocation, PlanItem, PlanRevision, Sale, SalePayment, Unit
from apps.constructora.payments import confirm_deposit, register_payment, void_payment
from apps.constructora.plan import PlanError, PlanLine, build_plan
from apps.constructora.replan import (
    ReplanError,
    ReplanWarnings,
    Tramo,
    apply_replan,
    preview_replan,
    tramos_to_lines,
)
from apps.constructora.sales import PlanInvariantError, create_sale
from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

BASE = '/api/constructora'
HOST = 'tenant.test.localhost'
INICIAL = D('33473.50')


def _lineas():
    """133,894.00 al 25 %: 1,000 + 2,000 + 2 × 5,000 y 40 cuotas de 511.84 (la última 511.74)."""
    return build_plan(
        price=D('133894.00'), initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(date(2027, 6, 15), D('5000')), (date(2027, 12, 15), D('5000'))],
        installments=40, first_due=date(2026, 9, 30), reservation_date=date(2026, 6, 1),
        signing_date=date(2026, 8, 1), delivery_date=date(2029, 1, 31),
    )


@pytest.fixture
def venta(constructora_on, tenant_schema, admin_user):
    """Proyecto en US$ sin fecha de entrega ni cuota mínima (sin avisos salvo que el test los ponga)."""
    proyecto = ProjectFactory(currency='USD', delivery_date=None, min_installment=None)
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))
    return create_sale(
        customer=CustomerFactory(), unit=unidad, seller=admin_user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas(), reservation_date=date(2026, 6, 1), user=admin_user,
    )


@pytest.fixture
def cuenta(tenant_schema):
    return BankAccount.objects.create(
        bank_name='Banco Popular', name='Operativa US$', number_last4='1234', currency='USD',
    )


def _pagar(venta, cuenta, user, monto, items=None):
    return register_payment(
        sale=venta, amount=Money(D(monto), 'USD'), date=date(2026, 11, 30), method='transfer',
        destination='banco', bank_account=cuenta, reference='', rate=None,
        item_ids=[i.pk for i in items] if items else None, user=user,
    )


def _item(venta, order):
    return PlanItem.objects.get(sale=venta, order=order)


def _adicional(venta, n=0):
    return list(PlanItem.objects.filter(sale=venta, kind='adicional').order_by('due_date'))[n]


def _cuotas_pendientes(venta):
    return [
        i for i in PlanItem.objects.filter(sale=venta, kind='cuota').order_by('due_date', 'order')
        if i.pending.amount > 0
    ]


def _cobrables(venta):
    return PlanItem.objects.filter(sale=venta).exclude(kind='entrega')


def _suma_plan(venta):
    return sum((i.amount.amount for i in _cobrables(venta)), D('0'))


def _pendiente(venta):
    return Sale.objects.get(pk=venta.pk).pending_total


@pytest.fixture
def canonico(venta, cuenta, admin_user):
    """Separación + firma + 5 cuotas (5,559.20) y 2,500 del primer adicional."""
    _pagar(venta, cuenta, admin_user, '5559.20')
    _pagar(venta, cuenta, admin_user, '2500.00', items=[_adicional(venta)])
    assert _pendiente(venta) == D('25414.30')
    return venta


def _cliente(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    return client


@pytest.fixture
def gerente_client(tenant_schema, user_factory):
    return _cliente(user_factory(role='manager'))


@pytest.fixture
def cajero_client(tenant_schema, user_factory):
    return _cliente(user_factory(role='cashier'))


TRAMOS_300 = [{'count': 3, 'amount': '300.00'}, {'count': 32, 'amount': None}]


def _reacomodar(client, venta, **cuerpo):
    cuerpo.setdefault('reason', 'El comprador pidió bajar las primeras cuotas')
    return client.post(f'{BASE}/sales/{venta.pk}/plan/', cuerpo, format='json')


# ---------------------------------------------------------------------------
# tramos_to_lines (puro)
# ---------------------------------------------------------------------------


def _fechas(n):
    return [date(2027 + (m // 12), m % 12 + 1, 15) for m in range(n)]


def test_tramos_caso_canonico():
    fechas = _fechas(35)
    lineas = tramos_to_lines(total=D('17914.30'), dates=fechas, tramos=[Tramo(3, D('300')), Tramo(32, None)])
    montos = [line.amount for line in lineas]
    assert montos == [D('300.00')] * 3 + [D('531.70')] * 31 + [D('531.60')]
    assert sum(montos) == D('17914.30')
    assert [line.due_date for line in lineas] == fechas
    assert {line.kind for line in lineas} == {'cuota'}


def test_tramos_solo_fijos_deben_sumar_el_total():
    lineas = tramos_to_lines(total=D('900'), dates=_fechas(3), tramos=[Tramo(3, D('300'))])
    assert [line.amount for line in lineas] == [D('300')] * 3
    with pytest.raises(PlanError, match='suman'):
        tramos_to_lines(total=D('901'), dates=_fechas(3), tramos=[Tramo(3, D('300'))])


@pytest.mark.parametrize('tramos, mensaje', [
    ([Tramo(3, D('10000')), Tramo(32, None)], 'cubren más'),
    ([Tramo(35, D('511.84'))], 'cubren más'),
    ([Tramo(3, None), Tramo(32, D('100'))], 'último tramo'),
    ([Tramo(3, D('300')), Tramo(31, None)], 'fechas'),
    ([Tramo(3, D('0')), Tramo(32, None)], 'mayor que cero'),
    ([Tramo(3, D('300.001')), Tramo(32, None)], 'centavo'),
    ([Tramo(0, D('300')), Tramo(35, None)], 'al menos una'),
    ([], 'al menos un tramo'),
])
def test_tramos_invalidos(tramos, mensaje):
    with pytest.raises(PlanError, match=mensaje):
        tramos_to_lines(total=D('17914.30'), dates=_fechas(35), tramos=tramos)


def test_tramo_resto_sin_saldo():
    with pytest.raises(PlanError, match='saldo'):
        tramos_to_lines(total=D('900'), dates=_fechas(4), tramos=[Tramo(3, D('300')), Tramo(1, None)])


# ---------------------------------------------------------------------------
# Reacomodo
# ---------------------------------------------------------------------------


def test_reacomodo_canonico_por_la_api(gerente_client, canonico):
    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300)
    assert r.status_code == 201, r.json()
    cuotas = _cuotas_pendientes(canonico)
    assert [c.amount.amount for c in cuotas] == [D('300.00')] * 3 + [D('531.70')] * 31 + [D('531.60')]
    assert all(c.status == 'pendiente' and c.paid_amount.amount == 0 for c in cuotas)
    assert r.json()['revision']['version'] == 1
    assert r.json()['sale']['pending_total'] == '25414.30'
    assert _suma_plan(canonico) == INICIAL


def test_reacomodo_conserva_adicionales_pendientes(canonico, admin_user):
    adicionales_antes = {
        i.pk: (i.amount, i.paid_amount, i.status, i.due_date)
        for i in PlanItem.objects.filter(sale=canonico, kind='adicional')
    }
    apply_replan(canonico, tramos=[Tramo(3, D('300')), Tramo(32, None)], reason='Pedido del cliente',
                 confirm_warnings=False, user=admin_user)
    adicionales = {
        i.pk: (i.amount, i.paid_amount, i.status, i.due_date)
        for i in PlanItem.objects.filter(sale=canonico, kind='adicional')
    }
    assert adicionales == adicionales_antes
    assert _pendiente(canonico) == D('25414.30')
    assert sum(c.pending.amount for c in _cuotas_pendientes(canonico)) == D('17914.30')
    assert _suma_plan(canonico) == INICIAL


def test_reacomodo_no_toca_items_pagados(canonico, admin_user):
    pagados = {
        i.pk: (i.kind, i.order, i.due_date, i.amount, i.paid_amount)
        for i in _cobrables(canonico).filter(status='pagado')
    }
    assert len(pagados) == 7  # separación, firma y 5 cuotas
    apply_replan(canonico, tramos=[Tramo(3, D('300')), Tramo(32, None)], reason='Pedido del cliente',
                 confirm_warnings=False, user=admin_user)
    despues = {
        i.pk: (i.kind, i.order, i.due_date, i.amount, i.paid_amount)
        for i in _cobrables(canonico).filter(pk__in=pagados)
    }
    assert despues == pagados
    # La entrega conserva su monto y pasa a ser el último ítem (las cuotas nuevas se numeran antes).
    entrega = PlanItem.objects.get(sale=canonico, kind='entrega')
    assert entrega.amount.amount == D('100420.50')
    assert entrega.order == PlanItem.objects.filter(sale=canonico).order_by('-order').first().order
    nuevas = _cuotas_pendientes(canonico)
    assert [c.order for c in nuevas] == list(range(46, 81))
    assert len({i.order for i in PlanItem.objects.filter(sale=canonico)}) == PlanItem.objects.filter(sale=canonico).count()


def test_item_parcial_se_cierra_y_su_resto_se_reparte(canonico, cuenta, admin_user):
    _pagar(canonico, cuenta, admin_user, '200.00')  # cae en la sexta cuota
    parcial = PlanItem.objects.get(sale=canonico, status='parcial', kind='cuota')
    assert parcial.paid_amount.amount == D('200.00')

    apply_replan(canonico, tramos=[Tramo(3, D('300')), Tramo(32, None)], reason='Pedido del cliente',
                 confirm_warnings=False, user=admin_user)

    parcial.refresh_from_db()
    assert (parcial.amount.amount, parcial.paid_amount.amount, parcial.status) == (D('200.00'), D('200.00'), 'pagado')
    assert PaymentAllocation.objects.filter(item=parcial).exists()
    nuevas = _cuotas_pendientes(canonico)
    assert len(nuevas) == 35
    assert sum(c.amount.amount for c in nuevas) == D('17714.30')
    assert nuevas[3].amount.amount == D('525.45')  # (17,714.30 − 900) / 32
    assert _pendiente(canonico) == D('25214.30')
    assert _suma_plan(canonico) == INICIAL


def test_reacomodo_por_lineas(gerente_client, canonico):
    lineas = [
        {'kind': 'adicional', 'due_date': '2027-03-15', 'amount': '10000.00'},
        {'kind': 'cuota', 'due_date': '2027-04-30', 'amount': '7707.15'},
        {'kind': 'cuota', 'due_date': '2027-05-30', 'amount': '7707.15'},
    ]
    primer_adicional = _adicional(canonico)
    r = _reacomodar(gerente_client, canonico, lines=lineas)
    assert r.status_code == 201, r.json()
    primer_adicional.refresh_from_db()
    # El adicional parcial se cerró por lo pagado y su resto entró al reparto.
    assert (primer_adicional.amount.amount, primer_adicional.status) == (D('2500.00'), 'pagado')
    pendientes = [i for i in _cobrables(canonico).order_by('order') if i.pending.amount > 0]
    assert [(i.kind, i.due_date, i.amount.amount) for i in pendientes] == [
        ('adicional', date(2027, 3, 15), D('10000.00')),
        ('cuota', date(2027, 4, 30), D('7707.15')),
        ('cuota', date(2027, 5, 30), D('7707.15')),
    ]
    assert _cobrables(canonico).count() == 7 + 1 + 3
    assert _suma_plan(canonico) == INICIAL


def test_lineas_de_separacion_solo_si_sigue_pendiente(gerente_client, canonico):
    r = _reacomodar(gerente_client, canonico, lines=[
        {'kind': 'separacion', 'due_date': '2027-03-15', 'amount': '25414.30'},
    ])
    assert r.status_code == 400
    assert r.json()['code'] == 'linea_invalida'


def test_suma_distinta_da_400(gerente_client, canonico):
    antes = list(_cobrables(canonico).values_list('pk', 'amount', 'paid_amount'))
    r = _reacomodar(gerente_client, canonico, lines=[
        {'kind': 'cuota', 'due_date': '2027-04-30', 'amount': '25414.29'},
    ])
    assert r.status_code == 400
    assert r.json()['code'] == 'suma_distinta'
    assert list(_cobrables(canonico).values_list('pk', 'amount', 'paid_amount')) == antes
    assert not PlanRevision.objects.exists()


def test_tramos_que_cubren_mas_que_el_total_dan_400(gerente_client, canonico):
    r = _reacomodar(gerente_client, canonico, tramos=[{'count': 3, 'amount': '10000.00'}, {'count': 32, 'amount': None}])
    assert r.status_code == 400
    assert r.json()['code'] == 'plan_invalido'
    assert 'cubren más' in r.json()['detail']
    assert not PlanRevision.objects.exists()


def test_tramos_y_lineas_son_excluyentes(gerente_client, canonico):
    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300, lines=[
        {'kind': 'cuota', 'due_date': '2027-04-30', 'amount': '25414.30'},
    ])
    assert r.status_code == 400
    r = _reacomodar(gerente_client, canonico)
    assert r.status_code == 400
    assert not PlanRevision.objects.exists()


def test_aviso_si_termina_despues_de_la_entrega(gerente_client, canonico):
    proyecto = canonico.unit.building.project
    proyecto.delivery_date = date(2029, 1, 31)  # la última cuota vence el 30/12/2029
    proyecto.save()
    antes = list(_cobrables(canonico).values_list('pk', 'amount'))

    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300)
    assert r.status_code == 409
    assert r.json() == {'warnings': ['termina_despues_de_la_entrega']}
    assert list(_cobrables(canonico).values_list('pk', 'amount')) == antes
    assert not PlanRevision.objects.exists()

    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300, confirm_warnings=True)
    assert r.status_code == 201, r.json()
    assert PlanRevision.objects.filter(sale=canonico).count() == 1


def test_aviso_si_la_cuota_baja_del_minimo(gerente_client, canonico):
    proyecto = canonico.unit.building.project
    proyecto.min_installment = D('400')
    proyecto.save()

    r = gerente_client.post(f'{BASE}/sales/{canonico.pk}/plan/preview/', {'tramos': TRAMOS_300}, format='json')
    assert r.status_code == 200
    assert r.json()['warnings'] == ['cuota_bajo_el_minimo']
    assert len(r.json()['lines']) == 35
    assert r.json()['lines'][0] == {'kind': 'cuota', 'order': 46, 'due_date': '2027-02-28', 'amount': '300.00'}
    assert not PlanRevision.objects.exists()

    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300)
    assert r.status_code == 409
    assert r.json() == {'warnings': ['cuota_bajo_el_minimo']}

    # Sin cuotas bajo el mínimo no hay aviso.
    r = _reacomodar(gerente_client, canonico, tramos=[{'count': 35, 'amount': None}])
    assert r.status_code == 201, r.json()


def test_preview_no_guarda(canonico):
    antes = list(_cobrables(canonico).values_list('pk', 'amount', 'paid_amount', 'status'))
    resultado = preview_replan(canonico, tramos=[Tramo(3, D('300')), Tramo(32, None)])
    assert resultado['warnings'] == []
    assert sum(line.amount for line in resultado['lines']) == D('17914.30')
    assert all(isinstance(line, PlanLine) for line in resultado['lines'])
    assert list(_cobrables(canonico).values_list('pk', 'amount', 'paid_amount', 'status')) == antes


def test_guarda_revision_con_el_plan_anterior(gerente_client, canonico):
    antes = {
        str(i.pk): (i.kind, i.order, i.due_date.isoformat(), f'{i.amount.amount:.2f}', f'{i.paid_amount.amount:.2f}', i.status)
        for i in _cobrables(canonico)
    }
    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300, reason='Pidió cuotas más bajas al inicio')
    assert r.status_code == 201

    revision = PlanRevision.objects.get(sale=canonico)
    assert revision.version == 1
    assert revision.reason == 'Pidió cuotas más bajas al inicio'
    assert revision.created_by is not None
    previos = revision.previous_items
    assert len(previos) == 44  # todos los cobrables: separación, firma, 2 adicionales y 40 cuotas
    assert sum(1 for p in previos if p['kind'] == 'cuota' and p['status'] != 'pagado') == 35
    assert {
        p['id']: (p['kind'], p['order'], p['due_date'], p['amount'], p['paid_amount'], p['status']) for p in previos
    } == antes

    log = AuditLog.objects.get(model_name='Sale', object_id=str(canonico.pk), extra_data__plan_version=1)
    assert log.action == 'update'
    assert log.extra_data['reason'] == 'Pidió cuotas más bajas al inicio'
    assert log.extra_data['revision'] == str(revision.pk)


def test_segundo_reacomodo_es_version_2(gerente_client, canonico):
    assert _reacomodar(gerente_client, canonico, tramos=TRAMOS_300).status_code == 201
    r = _reacomodar(gerente_client, canonico, tramos=[{'count': 35, 'amount': None}], reason='Vuelve a cuotas iguales')
    assert r.status_code == 201
    assert r.json()['revision']['version'] == 2
    revision = PlanRevision.objects.get(sale=canonico, version=2)
    # El plan anterior de la versión 2 es el que dejó la versión 1.
    assert sorted(p['amount'] for p in revision.previous_items if p['kind'] == 'cuota' and p['status'] == 'pendiente')[:3] == ['300.00'] * 3
    assert [c.amount.amount for c in _cuotas_pendientes(canonico)] == [D('511.84')] * 34 + [D('511.74')]
    assert _suma_plan(canonico) == INICIAL

    r = gerente_client.get(f'{BASE}/sales/{canonico.pk}/plan/revisions/')
    assert r.status_code == 200
    assert [rev['version'] for rev in r.json()] == [1, 2]
    assert r.json()[1]['reason'] == 'Vuelve a cuotas iguales'


def test_exige_motivo_y_permiso(gerente_client, cajero_client, canonico):
    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300, reason='   ')
    assert r.status_code == 400
    assert r.json() == {'reason': ['Indica el motivo del reacomodo.']}

    for url in ('plan/', 'plan/preview/'):
        r = cajero_client.post(f'{BASE}/sales/{canonico.pk}/{url}', {'tramos': TRAMOS_300, 'reason': 'x'}, format='json')
        assert r.status_code == 403
        assert r.json()['required_permission'] == 'constructora.sales.edit_plan'
    # El cajero ve las ventas, así que ve el historial de reacomodos.
    assert cajero_client.get(f'{BASE}/sales/{canonico.pk}/plan/revisions/').status_code == 200
    assert not PlanRevision.objects.exists()


def test_cuerpo_que_no_es_un_objeto_da_400(gerente_client, canonico):
    for url in ('plan/', 'plan/preview/'):
        r = gerente_client.post(f'{BASE}/sales/{canonico.pk}/{url}', [], format='json')
        assert r.status_code == 400, url
    assert not PlanRevision.objects.exists()


def test_motivo_obligatorio_en_el_servicio(canonico, admin_user):
    with pytest.raises(ReplanError) as exc:
        apply_replan(canonico, tramos=[Tramo(35, None)], reason=' ', confirm_warnings=False, user=admin_user)
    assert exc.value.code == 'sin_motivo'


def test_avisos_en_el_servicio(canonico, admin_user):
    proyecto = canonico.unit.building.project
    proyecto.min_installment = D('400')
    proyecto.save()
    with pytest.raises(ReplanWarnings) as exc:
        apply_replan(canonico, tramos=[Tramo(3, D('300')), Tramo(32, None)], reason='x',
                     confirm_warnings=False, user=admin_user)
    assert exc.value.warnings == ['cuota_bajo_el_minimo']
    assert not PlanRevision.objects.exists()


@pytest.mark.parametrize('estado', ['cancelada', 'inicial_saldado', 'entregada', 'borrador'])
def test_no_se_reacomoda_venta_cancelada_ni_saldada(gerente_client, canonico, estado):
    Sale.objects.filter(pk=canonico.pk).update(status=estado)
    r = _reacomodar(gerente_client, canonico, tramos=TRAMOS_300)
    assert r.status_code == 400
    assert r.json()['code'] == 'venta_cerrada'
    r = gerente_client.post(f'{BASE}/sales/{canonico.pk}/plan/preview/', {'tramos': TRAMOS_300}, format='json')
    assert r.status_code == 400
    assert not PlanRevision.objects.exists()


def test_sin_pendiente_no_se_reacomoda(canonico, admin_user):
    # Activa pero sin pendiente (estado aún no recalculado): igual se rechaza.
    for item in _cobrables(canonico):
        item.paid_amount = item.amount
        item.status = 'pagado'
        item.save()
    Sale.objects.filter(pk=canonico.pk).update(status='activa')
    with pytest.raises(ReplanError) as exc:
        apply_replan(Sale.objects.get(pk=canonico.pk), tramos=[Tramo(1, None)], reason='x',
                     confirm_warnings=False, user=admin_user)
    assert exc.value.code == 'venta_cerrada'


@pytest.fixture
def separacion_parcial(venta, cuenta, admin_user):
    """600 de los 1,000 de la separación, confirmados: la venta sigue separada; pendiente 32,873.50."""
    pago = _pagar(venta, cuenta, admin_user, '600.00')
    confirm_deposit(pago, admin_user)
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    assert _pendiente(venta) == D('32873.50')
    return venta


@pytest.mark.parametrize('lineas', [
    # Sin la separación: el reacomodo la cerraría por lo pagado y activaría la venta.
    [{'kind': 'cuota', 'due_date': '2027-01-30', 'amount': '32873.50'}],
    # Con otro monto (encogida o agrandada).
    [{'kind': 'separacion', 'due_date': '2026-12-15', 'amount': '100.00'},
     {'kind': 'cuota', 'due_date': '2027-01-30', 'amount': '32773.50'}],
    [{'kind': 'separacion', 'due_date': '2026-12-15', 'amount': '1000.00'},
     {'kind': 'cuota', 'due_date': '2027-01-30', 'amount': '31873.50'}],
    # Dos líneas de separación.
    [{'kind': 'separacion', 'due_date': '2026-12-15', 'amount': '200.00'},
     {'kind': 'separacion', 'due_date': '2026-12-20', 'amount': '200.00'},
     {'kind': 'cuota', 'due_date': '2027-01-30', 'amount': '32473.50'}],
])
def test_reacomodo_por_lineas_no_toca_la_separacion_pendiente(gerente_client, separacion_parcial, lineas):
    venta = separacion_parcial
    antes = list(_cobrables(venta).values_list('pk', 'amount', 'paid_amount', 'status', 'due_date'))
    r = _reacomodar(gerente_client, venta, lines=lineas)
    assert r.status_code == 400
    assert r.json()['code'] == 'separacion_pendiente'
    assert 'separación' in r.json()['detail'] and '400.00' in r.json()['detail']
    assert list(_cobrables(venta).values_list('pk', 'amount', 'paid_amount', 'status', 'due_date')) == antes
    assert not PlanRevision.objects.exists()
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    # La vista previa dice lo mismo.
    r = gerente_client.post(f'{BASE}/sales/{venta.pk}/plan/preview/', {'lines': lineas}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'separacion_pendiente'


def test_reacomodo_conserva_la_separacion_parcial_por_lo_pendiente(gerente_client, separacion_parcial):
    venta = separacion_parcial
    sep = _item(venta, 1)
    r = _reacomodar(gerente_client, venta, lines=[
        {'kind': 'separacion', 'due_date': '2026-12-15', 'amount': '400.00'},
        {'kind': 'cuota', 'due_date': '2027-01-30', 'amount': '32473.50'},
    ])
    assert r.status_code == 201, r.json()
    sep.refresh_from_db()
    # Es el mismo ítem, con lo pagado y lo pendiente intactos; sólo toma la fecha de la línea.
    assert (sep.kind, sep.order, sep.amount.amount, sep.paid_amount.amount, sep.status) == (
        'separacion', 1, D('1000.00'), D('600.00'), 'parcial',
    )
    assert sep.due_date == date(2026, 12, 15)
    assert PlanItem.objects.filter(sale=venta, kind='separacion').count() == 1
    pendientes = [i for i in _cobrables(venta).order_by('order') if i.pending.amount > 0]
    assert [(i.kind, i.pending.amount) for i in pendientes] == [
        ('separacion', D('400.00')), ('cuota', D('32473.50')),
    ]
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    assert Unit.objects.get(pk=venta.unit_id).status == 'bloqueada'
    assert _suma_plan(venta) == INICIAL


def test_reacomodo_por_tramos_no_toca_la_separacion(separacion_parcial, admin_user):
    venta = separacion_parcial
    sep = _item(venta, 1)
    apply_replan(venta, tramos=[Tramo(40, None)], reason='Cuotas iguales', confirm_warnings=False, user=admin_user)
    sep.refresh_from_db()
    assert (sep.amount.amount, sep.paid_amount.amount, sep.status) == (D('1000.00'), D('600.00'), 'parcial')
    assert Sale.objects.get(pk=venta.pk).status == 'separada'


def test_reacomodo_recalcula_el_estado(venta, cuenta, admin_user):
    """El reacomodo deja el estado recalculado: separación y firma pagadas y confirmadas → activa."""
    pago = _pagar(venta, cuenta, admin_user, '3000.00')  # depósito sin confirmar: sigue separada
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    SalePayment.objects.filter(pk=pago.pk).update(deposit_confirmed=True)  # confirmado sin recalcular
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    apply_replan(venta, tramos=[Tramo(40, None)], reason='Cuotas iguales', confirm_warnings=False, user=admin_user)
    assert Sale.objects.get(pk=venta.pk).status == 'activa'
    assert Unit.objects.get(pk=venta.unit_id).status == 'vendida'
    assert _suma_plan(venta) == INICIAL


# ---------------------------------------------------------------------------
# Anular después de un reacomodo (la reversión simple de Task 9)
# ---------------------------------------------------------------------------


def test_anular_tras_un_reacomodo(venta, cuenta, admin_user):
    # Separación, firma, 5 cuotas y 200 de la sexta, confirmado: venta activa.
    pago = _pagar(venta, cuenta, admin_user, '5759.20')
    confirm_deposit(pago, admin_user)
    assert Sale.objects.get(pk=venta.pk).status == 'activa'
    parcial = PlanItem.objects.get(sale=venta, status='parcial')

    apply_replan(venta, tramos=[Tramo(35, None)], reason='Cuotas iguales', confirm_warnings=False, user=admin_user)
    parcial.refresh_from_db()
    assert (parcial.amount.amount, parcial.status) == (D('200.00'), 'pagado')
    items_antes = set(PlanItem.objects.filter(sale=venta).values_list('pk', flat=True))
    pendiente_antes = _pendiente(venta)

    void_payment(pago, reason='Transferencia rechazada', authorizer=admin_user, user=admin_user)

    parcial.refresh_from_db()
    assert (parcial.amount.amount, parcial.paid_amount.amount, parcial.status) == (D('200.00'), D('0'), 'pendiente')
    assert parcial.due_date == date(2027, 2, 28)  # conserva su fecha
    assert set(PlanItem.objects.filter(sale=venta).values_list('pk', flat=True)) == items_antes
    assert _suma_plan(venta) == INICIAL
    assert _pendiente(venta) == pendiente_antes + D('5759.20')
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    assert Unit.objects.get(pk=venta.unit_id).status == 'bloqueada'


def _dos_cuotas_encogidas(venta, cuenta, user):
    """A y B encogidas por un reacomodo y pagadas sólo por P2 (P1 anulado antes)."""
    sep, firma = _item(venta, 1), _item(venta, 2)
    _pagar(venta, cuenta, user, '3000.00', items=[sep, firma])
    a, b = _cuotas_pendientes(venta)[:2]
    p1 = _pagar(venta, cuenta, user, '400.00', items=[a])
    p2 = _pagar(venta, cuenta, user, '311.84', items=[a, b])
    void_payment(p1, reason='Duplicado', authorizer=user, user=user)
    a.refresh_from_db()
    b.refresh_from_db()
    assert (a.paid_amount.amount, a.status, b.paid_amount.amount, b.status) == (D('111.84'), 'parcial', D('200.00'), 'parcial')
    apply_replan(venta, tramos=[Tramo(40, None)], reason='Cuotas iguales', confirm_warnings=False, user=user)
    a.refresh_from_db()
    b.refresh_from_db()
    assert (a.amount.amount, a.status, b.amount.amount, b.status) == (D('111.84'), 'pagado', D('200.00'), 'pagado')
    return a, b, p2


def test_anular_tras_un_reacomodo_dos_items_encogidos(venta, cuenta, admin_user):
    a, b, p2 = _dos_cuotas_encogidas(venta, cuenta, admin_user)
    pendiente_antes = _pendiente(venta)

    void_payment(p2, reason='Duplicado', authorizer=admin_user, user=admin_user)

    a.refresh_from_db()
    b.refresh_from_db()
    assert (a.amount.amount, a.paid_amount.amount, a.status) == (D('111.84'), D('0'), 'pendiente')
    assert (b.amount.amount, b.paid_amount.amount, b.status) == (D('200.00'), D('0'), 'pendiente')
    assert _suma_plan(venta) == INICIAL
    assert _pendiente(venta) == pendiente_antes + D('311.84')


def test_reacomodo_reusa_items_con_pagos_anulados(venta, cuenta, admin_user):
    """Un ítem sin nada pagado pero con asignaciones (de pagos anulados) no se borra: se reusa."""
    a, b, p2 = _dos_cuotas_encogidas(venta, cuenta, admin_user)
    void_payment(p2, reason='Duplicado', authorizer=admin_user, user=admin_user)
    cuotas = len(_cuotas_pendientes(venta))
    assert cuotas == 40 + 2

    apply_replan(venta, tramos=[Tramo(cuotas, None)], reason='Reparte lo anulado', confirm_warnings=False, user=admin_user)

    a.refresh_from_db()
    b.refresh_from_db()
    assert a.status == b.status == 'pendiente'
    assert a.paid_amount.amount == b.paid_amount.amount == 0
    assert PaymentAllocation.objects.filter(item__in=[a, b]).count() == 3  # la historia sigue en su sitio
    assert len(_cuotas_pendientes(venta)) == cuotas
    assert _suma_plan(venta) == INICIAL
    assert all(c.amount.amount > 0 for c in _cobrables(venta))


def test_lineas_insuficientes_para_items_con_historia_dan_400(venta, cuenta, admin_user):
    a, b, p2 = _dos_cuotas_encogidas(venta, cuenta, admin_user)
    void_payment(p2, reason='Duplicado', authorizer=admin_user, user=admin_user)
    with pytest.raises(ReplanError) as exc:
        apply_replan(venta, lines=[PlanLine('cuota', 1, date(2027, 1, 30), _pendiente(venta))],
                     reason='Todo junto', confirm_warnings=False, user=admin_user)
    assert exc.value.code == 'items_con_historia'


def test_anular_verifica_que_el_plan_sume_el_inicial(venta, cuenta, admin_user):
    pago = _pagar(venta, cuenta, admin_user, '1000.00')
    item = _item(venta, 5)
    PlanItem.objects.filter(pk=item.pk).update(amount=item.amount.amount + 1)  # plan corrupto
    with pytest.raises(PlanInvariantError):
        void_payment(pago, reason='Duplicado', authorizer=admin_user, user=admin_user)
    pago.refresh_from_db()
    assert pago.status == 'completado'
    assert _item(venta, 1).paid_amount.amount == D('1000.00')
