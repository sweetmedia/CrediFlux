"""Anular un pago de venta: `payments.void`, motivo y el TOTP de un dueño o administrador.

La anulación revierte el reparto en el plan (las asignaciones quedan como historia), saca el
dinero de la caja (turno abierto) o del banco con un movimiento `outflow`/`refund`, marca el
pago `anulado` y recalcula el estado de la venta y de la unidad.
"""
from datetime import date
from decimal import Decimal as D
from types import SimpleNamespace
from unittest import mock

import pyotp
import pytest
from django.core.cache import cache
from django.utils import timezone
from djmoney.money import Money
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.cashbox.models import BankAccount, BankMovement, CashMovement, CashRegister, CashSession
from apps.constructora.models import PaymentAllocation, PlanItem, Sale, SalePayment, Unit
from apps.constructora.payments import PaymentError, void_payment
from apps.constructora.plan import build_plan
from apps.constructora.sales import cancel_sale, create_sale
from apps.core.models import ReferenceRate
from tests.factories import BuildingFactory, CustomerFactory, ProjectFactory, UnitFactory

BASE = '/api/constructora'
HOST = 'tenant.test.localhost'
AHORA = 1_900_000_015  # instante fijo: el código generado y la verificación caen en el mismo paso


@pytest.fixture(autouse=True)
def _cache_limpia():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def reloj():
    """Congela el reloj de `apps.users.totp`."""
    estado = SimpleNamespace(t=AHORA)
    with mock.patch('apps.users.totp.time', SimpleNamespace(time=lambda: estado.t)):
        yield estado


def _codigo(user, reloj):
    return pyotp.TOTP(user.totp_secret).at(reloj.t)


def _malo(user, reloj):
    return f'{(int(_codigo(user, reloj)) + 1) % 1_000_000:06d}'


def _hoy():
    return timezone.localdate()


def _lineas():
    """133,894.00 al 25 %: 1,000 + 2,000 + 2 × 5,000 y 40 cuotas de 511.84."""
    return build_plan(
        price=D('133894.00'), initial_pct=D('25'), reservation=D('1000'), signing=D('2000'),
        extras=[(date(2027, 6, 15), D('5000')), (date(2027, 12, 15), D('5000'))],
        installments=40, first_due=date(2026, 9, 30), reservation_date=date(2026, 6, 1),
        signing_date=date(2026, 8, 1), delivery_date=date(2029, 1, 31),
    )


def _nueva_venta(user, currency):
    proyecto = ProjectFactory(currency=currency)
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=D('133894.00'))
    return create_sale(
        customer=CustomerFactory(), unit=unidad, seller=user, agreed_price=D('133894.00'),
        initial_pct=D('25'), lines=_lineas(), reservation_date=date(2026, 6, 1), user=user,
    )


@pytest.fixture
def venta(constructora_on, tenant_schema, admin_user):
    """Proyecto en US$: los pagos van al banco en US$."""
    return _nueva_venta(admin_user, 'USD')


@pytest.fixture
def venta_rd(constructora_on, tenant_schema, admin_user):
    """Proyecto en RD$: el efectivo en pesos entra a la caja sin conversión."""
    return _nueva_venta(admin_user, 'DOP')


@pytest.fixture
def turno(tenant_schema, admin_user):
    caja = CashRegister.objects.create(name='Caja principal', code='CAJA-01')
    return CashSession.objects.create(register=caja, cashier=admin_user, opening_balance=Money(D('0'), 'DOP'))


@pytest.fixture
def cuenta_usd(tenant_schema):
    return BankAccount.objects.create(
        bank_name='Banco Popular', name='Operativa US$', number_last4='1234', currency='USD',
    )


@pytest.fixture
def tasa_bcrd(tenant_schema):
    return ReferenceRate.objects.create(date=_hoy(), buy=D('60.6460'), sell=D('61.1019'))


def _cliente(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    client.user = user
    return client


@pytest.fixture
def gerente_client(tenant_schema, user_factory):
    """El rol `manager` tiene `constructora.payments.void` por defecto."""
    return _cliente(user_factory(role='manager'))


@pytest.fixture
def cajero_client(tenant_schema, user_factory):
    return _cliente(user_factory(role='cashier'))


@pytest.fixture
def autorizador(user_factory):
    return user_factory(role='admin', is_2fa_enabled=True, totp_secret=pyotp.random_base32())


def _pagar(client, venta, **datos):
    """Por defecto, efectivo en RD$ a la caja."""
    cuerpo = {
        'amount': '1000.00', 'currency': 'DOP', 'method': 'cash', 'destination': 'caja',
        'date': _hoy().isoformat(), **datos,
    }
    r = client.post(f'{BASE}/sales/{venta.pk}/payments/', cuerpo, format='json')
    assert r.status_code == 201, r.json()
    return SalePayment.objects.get(pk=r.json()['id'])


def _banco(cuenta, **extra):
    return {'currency': 'USD', 'method': 'transfer', 'destination': 'banco', 'bank_account': str(cuenta.pk), **extra}


def _anular(client, pago, **cuerpo):
    return client.post(f'{BASE}/payments/{pago.pk}/void/', cuerpo, format='json')


def _anular_ok(client, pago, autorizador, reloj, reason='Pago duplicado'):
    r = _anular(client, pago, reason=reason, authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 200, r.json()
    return r


def _item(venta, order):
    return PlanItem.objects.get(sale=venta, order=order)


def _cuotas(venta):
    return list(PlanItem.objects.filter(sale=venta, kind='cuota').order_by('order'))


def _estado(venta):
    return Sale.objects.get(pk=venta.pk).status


def _estado_unidad(venta):
    return Unit.objects.get(pk=venta.unit_id).status


def _fallos(user):
    return cache.get(f'revert_auth_fail:{user.pk}')


# ---------------------------------------------------------------------------
# Autorización
# ---------------------------------------------------------------------------


def test_anular_exige_motivo_autorizador_y_codigo(gerente_client, auth_client, venta_rd, turno, autorizador, reloj):
    pago = _pagar(auth_client, venta_rd)
    completo = {'reason': 'Pago duplicado', 'authorizer_id': autorizador.pk, 'code': _codigo(autorizador, reloj)}

    r = _anular(gerente_client, pago, **{**completo, 'reason': '   '})
    assert r.status_code == 400
    assert r.json() == {'reason': ['Indica el motivo de la anulación.']}

    r = _anular(gerente_client, pago, **{k: v for k, v in completo.items() if k != 'authorizer_id'})
    assert r.status_code == 400
    assert r.json() == {
        'authorizer_id': ['Elige un autorizador válido: el dueño o un administrador con 2FA activa.'],
    }

    r = _anular(gerente_client, pago, **{k: v for k, v in completo.items() if k != 'code'})
    assert r.status_code == 400
    assert r.json() == {'code': ['Ingresa el código de 6 dígitos del autorizador.']}

    # Ninguno de los tres cuenta intento ni toca el pago, el plan o la caja.
    assert _fallos(autorizador) is None
    pago.refresh_from_db()
    assert (pago.status, pago.voided_at, pago.void_reason, pago.authorized_by) == ('completado', None, '', None)
    assert _item(venta_rd, 1).paid_amount == Money(D('1000'), 'DOP')
    assert CashMovement.objects.count() == 1
    assert not AuditLog.objects.filter(action__startswith='payment_void').exists()


def test_tres_codigos_incorrectos_dan_400_y_el_cuarto_intento_429(gerente_client, auth_client, venta_rd, turno, autorizador,
                                                         reloj):
    pago = _pagar(auth_client, venta_rd)
    for quedan in (2, 1, 0):
        r = _anular(gerente_client, pago, reason='Error', authorizer_id=autorizador.pk, code=_malo(autorizador, reloj))
        assert r.status_code == 400
        assert r.json() == {'code': [f'Código incorrecto. Quedan {quedan} intentos.']}

    # Bloqueado: 429 aun con el código bueno.
    r = _anular(gerente_client, pago, reason='Error', authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 429
    assert r.json() == {'detail': 'Autorización bloqueada 15 minutos por intentos fallidos.'}

    pago.refresh_from_db()
    assert pago.status == 'completado' and pago.voided_at is None
    assert _item(venta_rd, 1).paid_amount == Money(D('1000'), 'DOP')
    assert CashMovement.objects.count() == 1
    fallidos = AuditLog.objects.filter(action='payment_void_auth_failed', object_id=str(pago.pk))
    assert fallidos.count() == 3
    for log in fallidos:
        assert log.model_name == 'SalePayment'
        assert log.user == gerente_client.user
        assert log.extra_data['authorizer_id'] == autorizador.pk
        assert log.extra_data['attempts'] in (1, 2, 3)
        assert 'code' not in log.extra_data
        assert _codigo(autorizador, reloj) not in str(log.extra_data)
    assert not AuditLog.objects.filter(action='payment_void').exists()


def test_dueno_autoriza_su_propia_anulacion(auth_client, admin_user, venta_rd, turno, reloj):
    """R21: el dueño que anula puede ser su propio autorizador (sólo él), pero el código se pide igual."""
    pago = _pagar(auth_client, venta_rd)
    r = _anular(auth_client, pago, reason='Me equivoqué de cliente', authorizer_id=admin_user.pk)
    assert r.status_code == 400 and 'code' in r.json()

    r = _anular_ok(auth_client, pago, admin_user, reloj, reason='Me equivoqué de cliente')
    assert r.json()['status'] == 'anulado'
    pago.refresh_from_db()
    assert pago.voided_by == admin_user and pago.authorized_by == admin_user
    assert pago.void_reason == 'Me equivoqué de cliente'
    log = AuditLog.objects.get(action='payment_void', object_id=str(pago.pk))
    assert log.user == admin_user
    assert log.extra_data['authorized_by'] == {'id': admin_user.pk, 'name': admin_user.get_full_name()}
    assert log.extra_data['reason'] == 'Me equivoqué de cliente'


def test_cajero_sin_permiso_da_403(cajero_client, auth_client, venta_rd, turno, autorizador, reloj):
    pago = _pagar(auth_client, venta_rd)
    r = _anular(cajero_client, pago, reason='Error', authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 403
    assert _fallos(autorizador) is None  # el permiso va antes que el código
    pago.refresh_from_db()
    assert pago.status == 'completado'


def test_pago_inexistente_da_404(gerente_client, venta_rd, autorizador, reloj):
    r = gerente_client.post(
        f'{BASE}/payments/00000000-0000-0000-0000-000000000000/void/',
        {'reason': 'Error', 'authorizer_id': autorizador.pk, 'code': _codigo(autorizador, reloj)}, format='json',
    )
    assert r.status_code == 404
    assert _fallos(autorizador) is None


# ---------------------------------------------------------------------------
# Efecto en el plan, la caja, el banco y la venta
# ---------------------------------------------------------------------------


def test_anular_devuelve_los_items_a_pendiente(gerente_client, auth_client, venta_rd, turno, autorizador, reloj):
    _pagar(auth_client, venta_rd, amount='400.00')
    pago = _pagar(auth_client, venta_rd, amount='1600.00')  # 600 a la separación y 1,000 a la firma
    sep, firma = _item(venta_rd, 1), _item(venta_rd, 2)
    assert (sep.status, firma.status) == ('pagado', 'parcial')

    r = _anular_ok(gerente_client, pago, autorizador, reloj)
    data = r.json()
    assert data['status'] == 'anulado' and data['void_reason'] == 'Pago duplicado' and data['voided_at']
    sep, firma = _item(venta_rd, 1), _item(venta_rd, 2)
    assert (sep.paid_amount, sep.status) == (Money(D('400'), 'DOP'), 'parcial')
    assert (firma.paid_amount, firma.status) == (Money(D('0'), 'DOP'), 'pendiente')
    # El reparto queda como historia.
    assert [(a.position, a.item_id, a.amount) for a in pago.allocations.all()] == [
        (1, sep.pk, Money(D('600'), 'DOP')), (2, firma.pk, Money(D('1000'), 'DOP')),
    ]
    venta = Sale.objects.get(pk=venta_rd.pk)
    assert venta.paid_total == D('400.00')
    assert venta.pending_total == D('33473.50') - D('400.00')

    # La caja: la entrada sigue y sale lo mismo como devolución, en el turno abierto.
    pago.refresh_from_db()
    salida = CashMovement.objects.get(movement_type='outflow')
    assert (salida.session, salida.category, salida.amount) == (turno, 'refund', Money(D('1600.00'), 'DOP'))
    assert salida.reference == pago.number
    assert salida.customer_name == venta_rd.customer.get_full_name()
    assert salida.recorded_by == gerente_client.user
    assert pago.cash_movement.movement_type == 'inflow'
    assert turno.total_outflows == D('1600.00')

    log = AuditLog.objects.get(action='payment_void', object_id=str(pago.pk))
    assert log.model_name == 'SalePayment'
    assert log.changes['status'] == {'old': 'completado', 'new': 'anulado'}
    assert log.extra_data['allocations'] == [
        {'item': str(sep.pk), 'amount': '600.00'}, {'item': str(firma.pk), 'amount': '1000.00'},
    ]
    assert log.extra_data['cash_movement'] == str(salida.pk)

    # Lo anulado ya no ocupa lo pendiente: se puede volver a cobrar.
    _pagar(auth_client, venta_rd, amount='1600.00')
    assert (_item(venta_rd, 1).status, _item(venta_rd, 2).status) == ('pagado', 'parcial')


def test_anular_un_sobrepago_repartido_en_tres_items(gerente_client, auth_client, venta, cuenta_usd, autorizador,
                                                     reloj):
    _pagar(auth_client, venta, **_banco(cuenta_usd, amount='3000.00'))
    pago = _pagar(auth_client, venta, **_banco(cuenta_usd, amount='1100.00', reference='TRF-9'))
    assert [a.amount.amount for a in pago.allocations.all()] == [D('511.84'), D('511.84'), D('76.32')]

    _anular_ok(gerente_client, pago, autorizador, reloj)
    c1, c2, c3 = _cuotas(venta)[:3]
    assert [(c.paid_amount, c.status) for c in (c1, c2, c3)] == [(Money(D('0'), 'USD'), 'pendiente')] * 3
    assert {c.amount.amount for c in (c1, c2, c3)} == {D('511.84')}  # montos del plan intactos
    assert Sale.objects.get(pk=venta.pk).paid_total == D('3000.00')
    assert pago.allocations.count() == 3

    # El banco: la misma cuenta, el mismo monto, como salida de devolución.
    pago.refresh_from_db()
    salida = BankMovement.objects.get(movement_type='outflow')
    assert (salida.account, salida.category, salida.amount) == (cuenta_usd, 'refund', Money(D('1100.00'), 'USD'))
    assert salida.date == _hoy() and salida.recorded_by == gerente_client.user
    assert salida.reference == 'TRF-9'
    assert pago.bank_movement.movement_type == 'inflow'
    assert not CashMovement.objects.exists()


def test_anular_la_separacion_devuelve_la_venta_a_separada(gerente_client, auth_client, venta_rd, turno,
                                                           autorizador, reloj):
    pago = _pagar(auth_client, venta_rd)
    assert (_estado(venta_rd), _estado_unidad(venta_rd)) == ('activa', 'vendida')

    _anular_ok(gerente_client, pago, autorizador, reloj)
    assert (_estado(venta_rd), _estado_unidad(venta_rd)) == ('separada', 'bloqueada')
    assert _item(venta_rd, 1).status == 'pendiente'
    log = AuditLog.objects.get(
        model_name='Sale', object_id=str(venta_rd.pk), action='update', changes__status__new='separada',
    )
    assert log.changes['status']['old'] == 'activa' and log.user == gerente_client.user


def test_un_deposito_anulado_no_asegura_la_separacion(gerente_client, auth_client, venta, cuenta_usd, turno,
                                                     tasa_bcrd, autorizador, reloj):
    """La regla de activación ignora los pagos anulados: el depósito sin confirmar ya no cuenta."""
    deposito = _pagar(auth_client, venta, **_banco(cuenta_usd))
    assert _estado(venta) == 'separada'
    _anular_ok(gerente_client, deposito, autorizador, reloj)

    # La separación se paga ahora en efectivo (61,101.90 RD$ = 1,000 US$) y la venta se activa.
    _pagar(auth_client, venta, amount='61101.90', rate='61.1019')  # la precargada, explícita
    assert _item(venta, 1).status == 'pagado'
    assert (_estado(venta), _estado_unidad(venta)) == ('activa', 'vendida')
    # El ítem tiene dos pagos aplicados; sólo el vigente cuenta.
    assert SalePayment.objects.filter(allocations__item=_item(venta, 1)).count() == 2


def test_anular_dos_veces_da_400(gerente_client, auth_client, venta_rd, turno, autorizador, reloj):
    pago = _pagar(auth_client, venta_rd)
    _anular_ok(gerente_client, pago, autorizador, reloj)
    reloj.t += 30  # otro paso: el código anterior ya se gastó
    r = _anular(gerente_client, pago, reason='Otra vez', authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 400
    assert r.json() == {'detail': 'El pago ya está anulado.', 'code': 'ya_anulado'}
    assert _fallos(autorizador) is None  # se rechaza antes de pedir el código
    assert CashMovement.objects.filter(movement_type='outflow').count() == 1
    assert _item(venta_rd, 1).paid_amount == Money(D('0'), 'DOP')
    assert AuditLog.objects.filter(action='payment_void').count() == 1
    pago.refresh_from_db()
    assert pago.void_reason == 'Pago duplicado'

    # Y un pago anulado no se confirma.
    r = gerente_client.post(f'{BASE}/payments/{pago.pk}/confirm-deposit/', format='json')
    assert r.status_code == 400 and r.json()['code'] == 'pago_anulado'


def test_void_payment_relee_el_estado_con_candado(venta_rd, turno, admin_user, auth_client):
    """Dos anulaciones que pasaron la vista a la vez: la segunda encuentra el pago anulado."""
    pago = _pagar(auth_client, venta_rd)
    vieja = SalePayment.objects.get(pk=pago.pk)
    void_payment(pago, reason='Uno', authorizer=admin_user, user=admin_user)
    with pytest.raises(PaymentError) as exc:
        void_payment(vieja, reason='Dos', authorizer=admin_user, user=admin_user)
    assert exc.value.code == 'ya_anulado'
    assert CashMovement.objects.filter(movement_type='outflow').count() == 1
    assert _item(venta_rd, 1).paid_amount == Money(D('0'), 'DOP')


def test_anular_efectivo_sin_turno_da_400_y_no_cambia_nada(gerente_client, auth_client, venta_rd, turno,
                                                           autorizador, reloj):
    pago = _pagar(auth_client, venta_rd)
    CashSession.objects.filter(pk=turno.pk).update(status='closed')
    r = _anular(gerente_client, pago, reason='Error', authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 400
    assert r.json()['code'] == 'sin_turno'
    pago.refresh_from_db()
    assert pago.status == 'completado'
    assert _item(venta_rd, 1).paid_amount == Money(D('1000'), 'DOP')
    assert not CashMovement.objects.filter(movement_type='outflow').exists()
    assert _estado(venta_rd) == 'activa'
    assert not AuditLog.objects.filter(action='payment_void').exists()
    assert PaymentAllocation.objects.count() == 1


def test_anular_efectivo_sin_turno_no_cuenta_intento_ni_gasta_el_codigo(gerente_client, auth_client, venta_rd,
                                                                       turno, autorizador, reloj):
    pago = _pagar(auth_client, venta_rd)
    CashSession.objects.filter(pk=turno.pk).update(status='closed')
    codigo = _codigo(autorizador, reloj)
    for code in (codigo, _malo(autorizador, reloj)):
        r = _anular(gerente_client, pago, reason='Error', authorizer_id=autorizador.pk, code=code)
        assert r.status_code == 400
        assert r.json()['code'] == 'sin_turno'
    assert _fallos(autorizador) is None  # el código malo no contó como intento
    assert not AuditLog.objects.filter(action__startswith='payment_void').exists()

    # Con turno abierto, el mismo código sirve: no se gastó.
    CashSession.objects.filter(pk=turno.pk).update(status='open')
    r = _anular(gerente_client, pago, reason='Error', authorizer_id=autorizador.pk, code=codigo)
    assert r.status_code == 200, r.json()


def test_anular_con_cuerpo_que_no_es_un_objeto_da_400(gerente_client, auth_client, venta_rd, turno):
    pago = _pagar(auth_client, venta_rd)
    r = gerente_client.post(f'{BASE}/payments/{pago.pk}/void/', [], format='json')
    assert r.status_code == 400
    pago.refresh_from_db()
    assert pago.status == 'completado'


def test_anular_un_pago_de_venta_entregada_da_400_y_no_cambia_nada(gerente_client, auth_client, venta_rd, turno,
                                                                    autorizador, reloj):
    pago = _pagar(auth_client, venta_rd, amount='33473.50')  # salda el inicial
    assert _estado(venta_rd) == 'inicial_saldado'
    Sale.objects.filter(pk=venta_rd.pk).update(status='entregada')
    items = list(PlanItem.objects.filter(sale=venta_rd).values_list('pk', 'paid_amount', 'status'))

    r = _anular(gerente_client, pago, reason='Error', authorizer_id=autorizador.pk, code=_codigo(autorizador, reloj))
    assert r.status_code == 400
    assert r.json() == {'detail': 'No se puede anular un pago de una venta entregada.', 'code': 'venta_entregada'}
    assert _fallos(autorizador) is None  # ni cuenta intento ni gasta el código
    pago.refresh_from_db()
    assert (pago.status, pago.voided_at, pago.authorized_by) == ('completado', None, None)
    assert list(PlanItem.objects.filter(sale=venta_rd).values_list('pk', 'paid_amount', 'status')) == items
    assert not CashMovement.objects.filter(movement_type='outflow').exists()
    assert not BankMovement.objects.exists()
    assert not AuditLog.objects.filter(action__startswith='payment_void').exists()
    assert (_estado(venta_rd), _estado_unidad(venta_rd)) == ('entregada', 'vendida')

    # El servicio también lo rechaza (otra petición pudo entregar la venta tras la vista).
    with pytest.raises(PaymentError) as exc:
        void_payment(pago, reason='Error', authorizer=autorizador, user=autorizador)
    assert exc.value.code == 'venta_entregada'

    # El código no se gastó: sirve en cuanto la venta admite la anulación.
    Sale.objects.filter(pk=venta_rd.pk).update(status='inicial_saldado')
    _anular_ok(gerente_client, pago, autorizador, reloj)


def test_anular_un_pago_de_venta_cancelada_registra_la_devolucion(gerente_client, auth_client, admin_user, venta_rd,
                                                                  turno, autorizador, reloj):
    pago = _pagar(auth_client, venta_rd)
    cancel_sale(venta_rd, reason='Desistió', user=admin_user)
    assert (_estado(venta_rd), _estado_unidad(venta_rd)) == ('cancelada', 'disponible')

    r = _anular_ok(gerente_client, pago, autorizador, reloj, reason='Devolución por cancelación')
    assert r.json()['status'] == 'anulado'
    sep = _item(venta_rd, 1)
    assert (sep.paid_amount, sep.status) == (Money(D('0'), 'DOP'), 'pendiente')
    salida = CashMovement.objects.get(movement_type='outflow')
    assert (salida.session, salida.category, salida.amount) == (turno, 'refund', Money(D('1000.00'), 'DOP'))
    assert AuditLog.objects.filter(action='payment_void', object_id=str(pago.pk)).exists()
    assert (_estado(venta_rd), _estado_unidad(venta_rd)) == ('cancelada', 'disponible')
