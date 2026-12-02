"""Pagos de ventas: conversión, reparto en el plan, caja o banco, confirmación del depósito.

La caja sólo recibe efectivo en RD$ (su cuadre suma montos sin mirar la moneda): los pagos en
US$ de estos tests van a una cuenta de banco en US$, y los de caja son en RD$, a un proyecto
en RD$ (`venta_rd`) o convertidos con la tasa de venta a un proyecto en US$ (`venta`).
"""
import threading
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from django.db import connection, connections
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from djmoney.money import Money
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.cashbox.models import BankAccount, BankMovement, CashMovement, CashRegister, CashSession
from apps.constructora.models import (
    PaymentAllocation,
    PlanItem,
    Sale,
    SaleNotification,
    SalePayment,
    SaleSequence,
    Unit,
)
from apps.constructora.payments import PaymentError, register_payment
from apps.constructora.plan import build_plan
from apps.constructora.sales import cancel_sale, create_sale, refresh_sale_status
from apps.core.models import ReferenceRate
from tests.factories import (
    BuildingFactory,
    CustomerFactory,
    ProjectFactory,
    UnitFactory,
    UserFactory,
)

BASE = '/api/constructora'
HOST = 'tenant.test.localhost'
TASA_COMPRA = '60.6460'  # la precargada (`tasa_bcrd`): enviarla tal cual no es una edición
TASA_VENTA = '61.1019'


def _hoy():
    return timezone.localdate()


def _lineas():
    """Caso canónico: 133,894.00 al 25 %, 1,000 + 2,000 + 2 × 5,000 y 40 cuotas de 511.84."""
    return build_plan(
        price=D('133894.00'), initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(date(2027, 6, 15), D('5000')), (date(2027, 12, 15), D('5000'))],
        installments=40, first_due=date(2026, 9, 30), reservation_date=date(2026, 6, 1),
        signing_date=date(2026, 8, 1), delivery_date=date(2029, 1, 31),
    )


def _nueva_venta(user, currency='USD'):
    proyecto = ProjectFactory(currency=currency)
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))
    return create_sale(
        customer=CustomerFactory(), unit=unidad, seller=user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas(), reservation_date=date(2026, 6, 1), user=user,
    )


@pytest.fixture
def venta(constructora_on, tenant_schema, admin_user):
    """Venta del caso canónico en un proyecto en US$."""
    return _nueva_venta(admin_user)


@pytest.fixture
def venta_rd(constructora_on, tenant_schema, admin_user):
    """El mismo plan en un proyecto en RD$: el efectivo en pesos se aplica sin conversión."""
    return _nueva_venta(admin_user, currency='DOP')


@pytest.fixture
def turno(tenant_schema, admin_user):
    caja = CashRegister.objects.create(name='Caja principal', code='CAJA-01')
    return CashSession.objects.create(
        register=caja, cashier=admin_user, opening_balance=Money(D('0'), 'DOP'),
    )


@pytest.fixture
def cuenta_usd(tenant_schema):
    return BankAccount.objects.create(
        bank_name='Banco Popular', name='Operativa US$', number_last4='1234', currency='USD',
    )


@pytest.fixture
def tasa_bcrd(tenant_schema):
    return ReferenceRate.objects.create(date=_hoy(), buy=D('60.6460'), sell=D('61.1019'))


@pytest.fixture
def cajero_client(tenant_schema, user_factory):
    """Cliente propio (no el `api_client` que comparte `auth_client`) autenticado como cajero."""
    cajero = user_factory(role='cashier')
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=cajero)
    client.user = cajero
    return client


def _pagar(client, venta, **datos):
    """Por defecto, efectivo en RD$ a la caja."""
    cuerpo = {
        'amount': '1000.00', 'currency': 'DOP', 'method': 'cash', 'destination': 'caja',
        'date': _hoy().isoformat(), **datos,
    }
    return client.post(f'{BASE}/sales/{venta.pk}/payments/', cuerpo, format='json')


def _banco(cuenta, **extra):
    """Transferencia en US$ a la cuenta dada."""
    return {
        'currency': 'USD', 'method': 'transfer', 'destination': 'banco',
        'bank_account': str(cuenta.pk), **extra,
    }


def _usd_en_pesos(usd):
    """Pesos que, a la tasa de venta 61.1019, convierten exacto a `usd` dólares."""
    return f"{(D(usd) * D('61.1019')).quantize(D('0.01'))}"


def _item(venta, order):
    return PlanItem.objects.get(sale=venta, order=order)


def _estado(venta):
    return Sale.objects.get(pk=venta.pk).status


def _estado_unidad(venta):
    return Unit.objects.get(pk=venta.unit_id).status


def _cuotas(venta):
    return list(PlanItem.objects.filter(sale=venta, kind='cuota').order_by('order'))


# ---------------------------------------------------------------------------
# Activación de la venta
# ---------------------------------------------------------------------------


def test_pago_de_la_separacion_en_efectivo_activa_la_venta(auth_client, venta, turno, tasa_bcrd):
    r = _pagar(auth_client, venta, amount=_usd_en_pesos('1000'), rate=TASA_VENTA)  # 61,101.90 RD$
    assert r.status_code == 201, r.json()
    data = r.json()
    assert data['number'] == f'PV-{_hoy().year}-000001'
    assert data['status'] == 'completado'
    assert (data['amount'], data['currency']) == ('61101.90', 'DOP')
    assert (data['converted_amount'], data['converted_currency']) == ('1000.00', 'USD')
    assert (data['rate'], data['rate_source'], data['rate_edited']) == ('61.1019', 'bcrd', False)
    sep = _item(venta, 1)
    assert data['allocations'] == [
        {'position': 1, 'item': str(sep.pk), 'item_kind': 'separacion', 'item_order': 1, 'amount': '1000.00'},
    ]

    assert (sep.paid_amount, sep.status) == (Money(D('1000'), 'USD'), 'pagado')
    assert _estado(venta) == 'activa'
    assert _estado_unidad(venta) == 'vendida'

    pago = SalePayment.objects.get(pk=data['id'])
    mov = CashMovement.objects.get()
    assert pago.cash_movement == mov and pago.bank_movement is None
    assert (mov.session, mov.movement_type, mov.category) == (turno, 'inflow', 'sale_payment')
    assert mov.amount == Money(D('61101.90'), 'DOP')  # en la moneda recibida
    assert mov.reference == pago.number
    assert mov.customer_name == venta.customer.get_full_name()
    assert mov.recorded_by == auth_client.user

    assert AuditLog.objects.filter(model_name='SalePayment', object_id=str(pago.pk), action='create').exists()
    log = AuditLog.objects.get(model_name='Sale', object_id=str(venta.pk), action='update')
    assert log.changes['status'] == {'old': 'separada', 'new': 'activa'}


def test_efectivo_en_pesos_a_proyecto_en_pesos_no_convierte(auth_client, venta_rd, turno):
    r = _pagar(auth_client, venta_rd)
    assert r.status_code == 201, r.json()
    assert (r.json()['rate'], r.json()['rate_source'], r.json()['converted_amount']) == ('1.0000', 'none', '1000.00')
    assert CashMovement.objects.get().amount == Money(D('1000.00'), 'DOP')
    assert _estado(venta_rd) == 'activa'


def test_efectivo_en_dolares_da_400_y_no_crea_nada(auth_client, venta, venta_rd, turno, tasa_bcrd):
    for destino in (venta, venta_rd):  # a un proyecto en US$ y a uno en RD$
        r = _pagar(auth_client, destino, currency='USD')
        assert r.status_code == 400
        assert r.json()['code'] == 'efectivo_moneda'
        assert r.json()['detail'] == (
            'Por ahora la caja sólo recibe efectivo en RD$. '
            'Registra los US$ como depósito a una cuenta de banco en US$.'
        )
    assert not SalePayment.objects.exists()
    assert not PaymentAllocation.objects.exists()
    assert not CashMovement.objects.exists()
    assert not SaleSequence.objects.filter(kind='pago').exists()
    assert _item(venta, 1).paid_amount == Money(D('0'), 'USD')
    assert _estado(venta) == 'separada'


def test_deposito_no_activa_hasta_confirmar(auth_client, venta, cuenta_usd, turno, tasa_bcrd):
    r = _pagar(auth_client, venta, **_banco(cuenta_usd, reference='TRF-001'))
    assert r.status_code == 201, r.json()
    pago = SalePayment.objects.get(pk=r.json()['id'])
    assert _item(venta, 1).status == 'pagado'
    assert _estado(venta) == 'separada'
    assert _estado_unidad(venta) == 'bloqueada'
    mov = pago.bank_movement
    assert (mov.account, mov.movement_type, mov.category) == (cuenta_usd, 'inflow', 'sale_payment')
    assert (mov.amount, mov.date, mov.reference) == (Money(D('1000.00'), 'USD'), _hoy(), 'TRF-001')
    assert mov.confirmed is False and pago.deposit_confirmed is False
    assert not CashMovement.objects.exists()

    url = f'{BASE}/payments/{pago.pk}/confirm-deposit/'
    r = auth_client.post(url, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['deposit_confirmed'] is True
    pago.refresh_from_db()
    mov.refresh_from_db()
    assert pago.deposit_confirmed_by == auth_client.user and pago.deposit_confirmed_at is not None
    assert mov.confirmed is True and mov.confirmed_by == auth_client.user and mov.confirmed_at is not None
    assert _estado(venta) == 'activa'
    assert _estado_unidad(venta) == 'vendida'
    assert AuditLog.objects.filter(
        model_name='SalePayment', object_id=str(pago.pk), action='update',
        changes__deposit_confirmed__new=True,
    ).exists()

    # Confirmar dos veces, o confirmar un pago de caja, no procede.
    r = auth_client.post(url, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'ya_confirmado'
    en_caja = _pagar(auth_client, venta, amount=_usd_en_pesos('100'), rate=TASA_VENTA).json()['id']
    r = auth_client.post(f'{BASE}/payments/{en_caja}/confirm-deposit/', format='json')
    assert r.status_code == 400 and r.json()['code'] == 'no_es_deposito'


def test_deposito_anulado_no_se_confirma(auth_client, venta, cuenta_usd):
    r = _pagar(auth_client, venta, **_banco(cuenta_usd, method='deposit'))
    pago = SalePayment.objects.get(pk=r.json()['id'])
    SalePayment.objects.filter(pk=pago.pk).update(status='anulado')  # la anulación llega en la Task 9
    r = auth_client.post(f'{BASE}/payments/{pago.pk}/confirm-deposit/', format='json')
    assert r.status_code == 400 and r.json()['code'] == 'pago_anulado'
    assert BankMovement.objects.get().confirmed is False


def test_separacion_pagada_con_caja_y_deposito_espera_la_confirmacion(auth_client, venta, turno, cuenta_usd,
                                                                      tasa_bcrd):
    _pagar(auth_client, venta, amount=_usd_en_pesos('400'), rate=TASA_VENTA)
    r = _pagar(auth_client, venta, **_banco(cuenta_usd, amount='600.00'))
    assert _item(venta, 1).status == 'pagado'
    assert _estado(venta) == 'separada'
    auth_client.post(f"{BASE}/payments/{r.json()['id']}/confirm-deposit/", format='json')
    assert _estado(venta) == 'activa'


# ---------------------------------------------------------------------------
# Conversión y reparto
# ---------------------------------------------------------------------------


def test_pago_en_pesos_a_proyecto_en_dolares(auth_client, venta, turno, tasa_bcrd):
    # Separación y firma: 3,000.00 US$ pagados en pesos.
    assert _pagar(auth_client, venta, amount=_usd_en_pesos('3000'), rate=TASA_VENTA).status_code == 201
    r = _pagar(auth_client, venta, amount='31000.00', currency='DOP', rate=TASA_VENTA)
    assert r.status_code == 201, r.json()
    data = r.json()
    assert (data['amount'], data['currency']) == ('31000.00', 'DOP')
    assert (data['converted_amount'], data['converted_currency']) == ('507.35', 'USD')
    assert (data['rate'], data['rate_source'], data['rate_edited'], data['rate_original']) == (
        '61.1019', 'bcrd', False, None,
    )
    cuota1 = _cuotas(venta)[0]
    assert cuota1.amount == Money(D('511.84'), 'USD')
    assert (cuota1.paid_amount, cuota1.status) == (Money(D('507.35'), 'USD'), 'parcial')
    assert [a['amount'] for a in data['allocations']] == ['507.35']
    mov = CashMovement.objects.get(reference=data['number'])
    assert mov.amount == Money(D('31000.00'), 'DOP')


def test_pago_en_dolares_a_proyecto_en_pesos_usa_la_compra(auth_client, venta_rd, tasa_bcrd):
    cuenta = BankAccount.objects.create(bank_name='BHD', name='US$', number_last4='5555', currency='USD')
    r = _pagar(auth_client, venta_rd, **_banco(cuenta, amount='10.00', rate=TASA_COMPRA))
    assert r.status_code == 201, r.json()
    assert (r.json()['converted_amount'], r.json()['rate']) == ('606.46', '60.6460')
    assert _item(venta_rd, 1).paid_amount == Money(D('606.46'), 'DOP')
    assert BankMovement.objects.get().amount == Money(D('10.00'), 'USD')


def test_pago_parcial_y_luego_completa(auth_client, venta_rd, turno):
    r = _pagar(auth_client, venta_rd, amount='400.00')
    assert r.status_code == 201, r.json()
    sep = _item(venta_rd, 1)
    assert (sep.paid_amount, sep.status) == (Money(D('400'), 'DOP'), 'parcial')
    assert _estado(venta_rd) == 'separada'

    r = _pagar(auth_client, venta_rd, amount='600.00')
    assert r.status_code == 201, r.json()
    assert [a['amount'] for a in r.json()['allocations']] == ['600.00']
    sep.refresh_from_db()
    assert (sep.paid_amount, sep.status) == (Money(D('1000'), 'DOP'), 'pagado')
    assert _item(venta_rd, 2).status == 'pendiente'
    assert _estado(venta_rd) == 'activa'
    assert r.json()['number'] == f'PV-{_hoy().year}-000002'


def test_sobrepago_pasa_al_siguiente(auth_client, venta, cuenta_usd):
    _pagar(auth_client, venta, **_banco(cuenta_usd, amount='3000.00'))
    r = _pagar(auth_client, venta, **_banco(cuenta_usd, amount='1100.00'))
    assert r.status_code == 201, r.json()
    c1, c2, c3 = _cuotas(venta)[:3]
    assert [(a['position'], a['item'], a['amount']) for a in r.json()['allocations']] == [
        (1, str(c1.pk), '511.84'), (2, str(c2.pk), '511.84'), (3, str(c3.pk), '76.32'),
    ]
    c1, c2, c3 = _cuotas(venta)[:3]
    assert [(c.paid_amount.amount, c.status) for c in (c1, c2, c3)] == [
        (D('511.84'), 'pagado'), (D('511.84'), 'pagado'), (D('76.32'), 'parcial'),
    ]
    assert {c.amount.amount for c in (c1, c2, c3)} == {D('511.84')}  # montos del plan intactos
    assert sum(i.amount.amount for i in PlanItem.objects.filter(sale=venta).exclude(kind='entrega')) == D('33473.50')
    assert Sale.objects.get(pk=venta.pk).paid_total == D('4100.00')
    pago = SalePayment.objects.get(pk=r.json()['id'])
    assert [a.position for a in pago.allocations.all()] == [1, 2, 3]


def test_adelantar_un_adicional_por_seleccion(auth_client, venta_rd, turno):
    adicional = _item(venta_rd, 3)
    assert adicional.kind == 'adicional'
    r = _pagar(auth_client, venta_rd, amount='1000.00', item_ids=[str(adicional.pk)])
    assert r.status_code == 201, r.json()
    adicional.refresh_from_db()
    assert (adicional.paid_amount, adicional.status) == (Money(D('1000'), 'DOP'), 'parcial')
    assert _item(venta_rd, 1).status == 'pendiente'  # la separación sigue pendiente
    assert _estado(venta_rd) == 'separada'

    # Lo que sobra del elegido va al resto en orden de fecha: separación y firma.
    r = _pagar(auth_client, venta_rd, amount='6000.00', item_ids=[str(adicional.pk)])
    assert r.status_code == 201, r.json()
    assert [(a['position'], a['item_order'], a['amount']) for a in r.json()['allocations']] == [
        (1, 3, '4000.00'), (2, 1, '1000.00'), (3, 2, '1000.00'),
    ]
    assert _item(venta_rd, 3).status == 'pagado'
    assert _item(venta_rd, 2).status == 'parcial'
    assert _estado(venta_rd) == 'activa'


def test_item_ids_que_no_son_cobrables_de_la_venta_dan_400(auth_client, venta_rd, turno, admin_user):
    otra = _nueva_venta(admin_user, currency='DOP')
    _pagar(auth_client, venta_rd, amount='1000.00')  # separación pagada
    for item in (_item(venta_rd, 45), _item(otra, 2), _item(venta_rd, 1)):  # entrega, ajeno, ya pagado
        r = _pagar(auth_client, venta_rd, amount='10.00', item_ids=[str(item.pk)])
        assert r.status_code == 400, item.kind
        assert r.json()['code'] == 'items_invalidos'
    assert SalePayment.objects.count() == 1


def test_item_de_entrega_nunca_recibe_dinero(auth_client, venta_rd, turno):
    entrega = _item(venta_rd, 45)
    assert entrega.kind == 'entrega'
    r = _pagar(auth_client, venta_rd, amount='100.00', item_ids=[str(entrega.pk)])
    assert r.status_code == 400 and r.json()['code'] == 'items_invalidos'

    r = _pagar(auth_client, venta_rd, amount='33473.50')
    assert r.status_code == 201, r.json()
    entrega.refresh_from_db()
    assert (entrega.paid_amount, entrega.status) == (Money(D('0'), 'DOP'), 'pendiente')
    assert not PaymentAllocation.objects.filter(item=entrega).exists()
    assert len(r.json()['allocations']) == 44


# ---------------------------------------------------------------------------
# Errores
# ---------------------------------------------------------------------------


def test_pago_mayor_que_lo_pendiente_da_400(auth_client, venta, turno, tasa_bcrd, cuenta_usd):
    r = _pagar(auth_client, venta, **_banco(cuenta_usd, amount='33473.51'))
    assert r.status_code == 400
    assert r.json()['code'] == 'excede'
    assert 'US$ 33,473.50' in r.json()['detail']

    # En otra moneda, el máximo también se dice en la moneda del proyecto.
    _pagar(auth_client, venta, **_banco(cuenta_usd, amount='33000.00'))
    r = _pagar(auth_client, venta, amount='31000.00', currency='DOP', rate=TASA_VENTA)  # 507.35 > 473.50
    assert r.status_code == 400 and r.json()['code'] == 'excede'
    assert 'US$ 473.50' in r.json()['detail']

    assert SalePayment.objects.count() == 1
    assert BankMovement.objects.count() == 1
    assert not CashMovement.objects.exists()
    assert SaleSequence.objects.get(kind='pago').last == 1  # el número no se consume


def test_efectivo_sin_turno_da_400_y_no_crea_pago(auth_client, venta_rd):
    r = _pagar(auth_client, venta_rd)
    assert r.status_code == 400
    assert r.json()['code'] == 'sin_turno'
    assert 'turno' in r.json()['detail'].lower()
    assert not SalePayment.objects.exists()
    assert not PaymentAllocation.objects.exists()
    assert not CashMovement.objects.exists()
    assert _item(venta_rd, 1).paid_amount == Money(D('0'), 'DOP')
    assert not SaleSequence.objects.filter(kind='pago').exists()


def test_caja_exige_metodo_efectivo(auth_client, venta_rd, turno):
    r = _pagar(auth_client, venta_rd, method='transfer')
    assert r.status_code == 400
    assert r.json()['code'] == 'metodo_invalido'
    assert not SalePayment.objects.exists()


def test_otra_moneda_sin_tasa_da_400(auth_client, cajero_client, venta, turno):
    r = _pagar(auth_client, venta, amount='31000.00', currency='DOP')
    assert r.status_code == 400
    assert r.json()['code'] == 'sin_tasa'
    assert r.json()['detail'].startswith('El pago es en RD$ y el proyecto en US$:')
    assert not SalePayment.objects.exists()

    # Sin tasa precargada, la del cuerpo sólo vale con permiso de cambiar la tasa.
    r = _pagar(cajero_client, venta, amount='31000.00', currency='DOP', rate='62.0000')
    assert r.status_code == 403 and r.json()['code'] == 'tasa_sin_permiso'
    r = _pagar(auth_client, venta, amount='31000.00', currency='DOP', rate='62.0000')
    assert r.status_code == 201, r.json()
    data = r.json()
    assert (data['rate'], data['rate_source'], data['rate_edited'], data['rate_original']) == (
        '62.0000', 'manual', True, None,
    )
    assert data['converted_amount'] == '500.00'


def test_otra_moneda_sin_tasa_en_el_cuerpo_da_400_aunque_haya_precargada(auth_client, venta, venta_rd, turno,
                                                                       tasa_bcrd):
    """El servidor nunca elige la tasa: en otra moneda el cuerpo debe traerla."""
    cuenta = BankAccount.objects.create(bank_name='BHD', name='US$', number_last4='5555', currency='USD')
    for r in (
        _pagar(auth_client, venta, amount='31000.00', currency='DOP'),       # pesos a proyecto en US$
        _pagar(auth_client, venta_rd, **_banco(cuenta, amount='10.00')),     # dólares a proyecto en RD$
        _pagar(auth_client, venta, amount='31000.00', currency='DOP', rate=None),
    ):
        assert r.status_code == 400
        assert r.json()['code'] == 'sin_tasa'
        assert 'tasa' in r.json()['detail']
    assert not SalePayment.objects.exists()
    assert not PaymentAllocation.objects.exists()
    assert not CashMovement.objects.exists()
    assert not BankMovement.objects.exists()
    assert not SaleSequence.objects.filter(kind='pago').exists()
    assert not AuditLog.objects.filter(model_name='SalePayment').exists()
    assert _item(venta, 1).paid_amount == Money(D('0'), 'USD')
    assert _estado(venta) == 'separada'

    # La misma moneda del proyecto no necesita tasa.
    r = _pagar(auth_client, venta_rd)
    assert r.status_code == 201, r.json()


def test_fecha_del_pago_anterior_al_2000_da_400(auth_client, venta_rd, turno):
    r = _pagar(auth_client, venta_rd, date='1999-12-31')
    assert r.status_code == 400
    assert 'date' in r.json()
    assert not SalePayment.objects.exists()
    assert not SaleSequence.objects.filter(kind='pago').exists()
    # El servicio también la rechaza (no deja contadores PV-1900-…).
    with pytest.raises(PaymentError) as error:
        register_payment(
            sale=venta_rd, amount=Money(D('1000'), 'DOP'), date=date(1900, 1, 1), method='cash',
            destination='caja', bank_account=None, reference='', rate=None, item_ids=None,
            user=auth_client.user,
        )
    assert error.value.code == 'fecha_invalida'
    assert not SaleSequence.objects.filter(kind='pago').exists()
    assert _pagar(auth_client, venta_rd, date='2000-01-01').status_code == 201


def test_no_se_entrega_con_depositos_sin_confirmar(auth_client, venta_rd, turno):
    """Saldado con un depósito sin confirmar: llega a inicial_saldado pero no se entrega."""
    cuenta = BankAccount.objects.create(bank_name='BHD', name='Pesos', number_last4='9876', currency='DOP')
    assert _pagar(auth_client, venta_rd).status_code == 201  # separación en caja: asegurada
    r = _pagar(auth_client, venta_rd, amount='32473.50', currency='DOP', method='transfer', destination='banco',
               bank_account=str(cuenta.pk))
    assert r.status_code == 201, r.json()
    deposito = r.json()['id']
    assert _estado(venta_rd) == 'inicial_saldado'

    url = f'{BASE}/sales/{venta_rd.pk}/deliver/'
    r = auth_client.post(url, format='json')
    assert r.status_code == 400
    assert 'depósito' in r.json()['detail'] and 'confirm' in r.json()['detail']
    assert _estado(venta_rd) == 'inicial_saldado'
    assert not AuditLog.objects.filter(model_name='Sale', changes__status__new='entregada').exists()

    r = auth_client.post(f'{BASE}/payments/{deposito}/confirm-deposit/', format='json')
    assert r.status_code == 200, r.json()
    r = auth_client.post(url, format='json')
    assert r.status_code == 200, r.json()
    assert r.json()['status'] == 'entregada'


def test_tasa_editada_sin_permiso_da_403(cajero_client, venta, turno, tasa_bcrd):
    r = _pagar(cajero_client, venta, amount='31000.00', currency='DOP', rate='60.0000')
    assert r.status_code == 403
    assert r.json()['code'] == 'tasa_sin_permiso'
    assert not SalePayment.objects.exists()

    # La misma tasa precargada no es una edición.
    r = _pagar(cajero_client, venta, amount='31000.00', currency='DOP', rate='61.1019')
    assert r.status_code == 201, r.json()
    assert r.json()['rate_edited'] is False


def test_tasa_editada_con_permiso_queda_en_auditoria(auth_client, venta, turno, tasa_bcrd):
    r = _pagar(auth_client, venta, amount='31000.00', currency='DOP', rate='60.0000')
    assert r.status_code == 201, r.json()
    data = r.json()
    assert (data['rate'], data['rate_source'], data['rate_edited'], data['rate_original']) == (
        '60.0000', 'manual', True, '61.1019',
    )
    assert data['converted_amount'] == '516.67'
    pago = SalePayment.objects.get(pk=data['id'])
    assert (pago.rate, pago.rate_original, pago.rate_edited) == (D('60.0000'), D('61.1019'), True)
    log = AuditLog.objects.get(model_name='SalePayment', object_id=str(pago.pk), action='create')
    assert log.user == auth_client.user
    assert log.changes['rate'] == {'old': '61.1019', 'new': '60.0000'}
    assert log.extra_data['rate_edited'] is True


def test_saldar_todo_pasa_a_inicial_saldado(auth_client, venta_rd, turno):
    r = _pagar(auth_client, venta_rd, amount='33473.50')
    assert r.status_code == 201, r.json()
    venta = Sale.objects.get(pk=venta_rd.pk)
    assert venta.status == 'inicial_saldado'
    assert venta.pending_total == D('0') and venta.paid_total == D('33473.50')
    assert _estado_unidad(venta) == 'vendida'
    assert not PlanItem.objects.filter(sale=venta).exclude(kind='entrega').exclude(status='pagado').exists()

    r = _pagar(auth_client, venta, amount='1.00')
    assert r.status_code == 400 and r.json()['code'] == 'venta_cerrada'


def test_pago_a_venta_cancelada_da_400(auth_client, venta_rd, turno, admin_user):
    cancel_sale(venta_rd, reason='El cliente desistió', user=admin_user)
    r = _pagar(auth_client, venta_rd)
    assert r.status_code == 400
    assert r.json()['code'] == 'venta_cerrada'
    assert not SalePayment.objects.exists()


def test_banco_exige_cuenta_activa(auth_client, venta, cuenta_usd):
    sin_cuenta = _banco(cuenta_usd)
    del sin_cuenta['bank_account']
    r = _pagar(auth_client, venta, **sin_cuenta)
    assert r.status_code == 400 and r.json()['code'] == 'cuenta_invalida'

    cuenta_usd.is_active = False
    cuenta_usd.save()
    r = _pagar(auth_client, venta, **_banco(cuenta_usd))
    assert r.status_code == 400
    assert r.json()['code'] == 'cuenta_invalida'
    assert 'activa' in r.json()['detail']

    en_pesos = BankAccount.objects.create(bank_name='BHD', name='Pesos', number_last4='9876', currency='DOP')
    r = _pagar(auth_client, venta, **_banco(en_pesos))
    assert r.status_code == 400
    assert r.json()['code'] == 'cuenta_invalida'
    assert 'La cuenta de banco es en RD$ y el pago en US$' in r.json()['detail']

    assert not SalePayment.objects.exists()
    assert not BankMovement.objects.exists()


@pytest.mark.parametrize('cambios', [
    {'amount': '0'}, {'amount': '0.00'}, {'amount': '-5.00'}, {'amount': '10.001'},
    {'currency': 'EUR'}, {'date': 'futura'}, {'method': 'bitcoin'}, {'destination': 'otro'},
])
def test_monto_cero_o_negativo_da_400(auth_client, venta_rd, turno, cambios):
    if cambios.get('date') == 'futura':
        cambios = {'date': (timezone.localdate() + timedelta(days=1)).isoformat()}
    r = _pagar(auth_client, venta_rd, **cambios)
    assert r.status_code == 400, cambios
    assert not SalePayment.objects.exists()


def test_register_payment_rechaza_monto_no_positivo(venta_rd, admin_user, turno):
    for monto in (D('0'), D('-1')):
        with pytest.raises(PaymentError) as error:
            register_payment(
                sale=venta_rd, amount=Money(monto, 'DOP'), date=_hoy(), method='cash', destination='caja',
                bank_account=None, reference='', rate=None, item_ids=None, user=admin_user,
            )
        assert error.value.code == 'monto_invalido'
    assert not SalePayment.objects.exists()


# ---------------------------------------------------------------------------
# API: lectura, permisos y estado
# ---------------------------------------------------------------------------


def test_listado_y_detalle_con_pagos_sin_n_mas_1(auth_client, venta_rd, turno):
    _pagar(auth_client, venta_rd, amount='1500.00')
    r = auth_client.get(f'{BASE}/sales/{venta_rd.pk}/payments/')
    assert r.status_code == 200
    assert [p['amount'] for p in r.json()] == ['1500.00']
    assert [(a['position'], a['amount']) for a in r.json()[0]['allocations']] == [(1, '1000.00'), (2, '500.00')]

    url = f'{BASE}/sales/{venta_rd.pk}/'
    with CaptureQueriesContext(connection) as uno:
        r = auth_client.get(url)
    assert [p['number'] for p in r.json()['payments']] == [f'PV-{_hoy().year}-000001']
    pago = r.json()['payments'][0]
    for campo in ('date', 'amount', 'currency', 'converted_amount', 'rate', 'method', 'destination',
                  'status', 'allocations'):
        assert campo in pago
    for _ in range(3):
        _pagar(auth_client, venta_rd, amount='511.84')
    with CaptureQueriesContext(connection) as cuatro:
        r = auth_client.get(url)
    assert len(r.json()['payments']) == 4
    assert len(cuatro.captured_queries) == len(uno.captured_queries)


def test_permisos_de_pagos(cajero_client, venta, turno, cuenta_usd):
    assert cajero_client.get(f'{BASE}/sales/{venta.pk}/payments/').status_code == 200
    r = _pagar(cajero_client, venta, **_banco(cuenta_usd))
    assert r.status_code == 201, r.json()
    r = cajero_client.post(f"{BASE}/payments/{r.json()['id']}/confirm-deposit/", format='json')
    assert r.status_code == 403  # confirmar depósitos es del gerente
    assert SalePayment.objects.get().deposit_confirmed is False


def test_modulo_apagado_pagos_da_404(auth_client, tenant_schema, admin_user):
    venta = _nueva_venta(admin_user)
    assert auth_client.get(f'{BASE}/sales/{venta.pk}/payments/').status_code == 404


def test_refresh_sin_usuario_no_toca_updated_by(venta_rd, admin_user, turno):
    register_payment(
        sale=venta_rd, amount=Money(D('1000'), 'DOP'), date=_hoy(), method='cash', destination='caja',
        bank_account=None, reference='', rate=None, item_ids=None, user=admin_user,
    )
    Sale.objects.filter(pk=venta_rd.pk).update(status='separada')
    refresh_sale_status(venta_rd)
    venta = Sale.objects.get(pk=venta_rd.pk)
    assert venta.status == 'activa'
    assert venta.updated_by == admin_user


# ---------------------------------------------------------------------------
# Concurrencia
# ---------------------------------------------------------------------------


@pytest.fixture
def datos_concurrencia(transactional_db, tenant):
    """Venta y cuenta confirmadas (fuera de la transacción del test) para dos hilos.

    Igual que en test_sales: al terminar borra lo creado, incluido lo del schema público.
    """
    connection.set_schema_to_public()
    logs_previos = set(AuditLog.objects.values_list('pk', flat=True))
    connection.set_tenant(tenant)
    usuario = UserFactory(tenant=tenant, role='manager')
    venta = _nueva_venta(usuario)
    cuenta = BankAccount.objects.create(bank_name='Popular', name='US$', number_last4='1111', currency='USD')
    try:
        yield venta, cuenta, usuario
    finally:
        try:
            connection.set_tenant(tenant)
            # Avisos al comprador que el on_commit real (transactional_db) dejó al confirmar pagos.
            SaleNotification.objects.all().delete()
            PaymentAllocation.objects.all().delete()
            SalePayment.objects.all().delete()
            BankMovement.objects.all().delete()
            cuenta.delete()
            proyecto = venta.unit.building.project
            customer = venta.customer
            Sale.objects.all().delete()
            SaleSequence.objects.all().delete()
            Unit.objects.filter(building__project=proyecto).delete()
            proyecto.delete()
            customer.delete()
            usuario.delete()
            connection.set_schema_to_public()
            AuditLog.objects.exclude(pk__in=logs_previos).delete()
        finally:
            connection.set_tenant(tenant)


@pytest.mark.django_db(transaction=True)
def test_dos_pagos_simultaneos_no_sobreasignan(datos_concurrencia, tenant):
    venta, cuenta, usuario = datos_concurrencia
    barrera = threading.Barrier(2, timeout=10)
    resultados = []

    def pagar():
        conn = connections['default']
        conn.set_tenant(tenant)
        try:
            barrera.wait()
            register_payment(
                sale=venta, amount=Money(D('20000.00'), 'USD'), date=_hoy(), method='transfer',
                destination='banco', bank_account=cuenta, reference='', rate=None, item_ids=None,
                user=usuario,
            )
            resultados.append('ok')
        except PaymentError as exc:
            resultados.append(exc.code)
        except Exception as exc:  # noqa: BLE001 — cualquier otra cosa hace fallar el test
            resultados.append(repr(exc))
        finally:
            conn.close()

    hilos = [threading.Thread(target=pagar) for _ in range(2)]
    for h in hilos:
        h.start()
    for h in hilos:
        h.join(timeout=30)

    assert sorted(resultados) == ['excede', 'ok']
    assert SalePayment.objects.count() == 1
    assert Sale.objects.get(pk=venta.pk).paid_total == D('20000.00')
    total = sum(a.amount.amount for a in PaymentAllocation.objects.all())
    assert total == D('20000.00')
    assert BankMovement.objects.count() == 1


def test_errores_de_moneda_usan_el_simbolo(venta_rd, admin_user, turno):
    # Ola final B10: nunca «USD»/«DOP» sueltos en un mensaje; el `code` no cambia.
    with pytest.raises(PaymentError) as error:
        register_payment(
            sale=venta_rd, amount=Money(D('10'), 'EUR'), date=_hoy(), method='cash', destination='caja',
            bank_account=None, reference='', rate=None, item_ids=None, user=admin_user,
        )
    assert error.value.code == 'moneda_invalida'
    assert str(error.value) == 'La moneda del pago debe ser US$ o RD$.'
