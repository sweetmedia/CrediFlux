"""Comisiones del vendedor: alta con la venta, regla de ganada, cambio de monto, pago y cancelación.

Caso canónico (el de `test_payments`): 133,894.00 al 25 %, separación 1,000, firma 2,000,
2 adicionales de 5,000 y 40 cuotas; inicial 33,473.50. Comisión del 2 % = 2,677.88.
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
from apps.constructora.commissions import (
    CommissionError,
    commission_amount,
    pay_commission,
    sync_commission,
)
from apps.constructora.models import (
    Commission,
    PaymentAllocation,
    PlanItem,
    Project,
    Sale,
    SaleNotification,
    SalePayment,
    SaleSequence,
    Unit,
)
from apps.constructora.payments import confirm_deposit, register_payment, void_payment
from apps.constructora.sales import cancel_sale, create_sale, refresh_sale_status
from apps.constructora.tests.test_payments import _lineas
from apps.loans.models import Customer
from tests.factories import (
    BuildingFactory,
    CommissionFactory,
    CustomerFactory,
    ProjectFactory,
    UnitFactory,
    UserFactory,
)

BASE = '/api/constructora'
URL = f'{BASE}/commissions/'
HOST = 'tenant.test.localhost'
PRECIO = D('133894.00')
INICIAL = D('33473.50')


def _hoy():
    return timezone.localdate()


def _proyecto(currency='USD', earned_on='al_firmar', kind='porcentaje', value='2', enabled=True):
    return ProjectFactory(
        currency=currency, commission_enabled=enabled, commission_type=kind if enabled else '',
        commission_value=D(value) if enabled else None, commission_earned_on=earned_on if enabled else '',
    )


def _venta(user, seller=None, reservation_date=date(2026, 6, 1), **proyecto):
    project = _proyecto(**proyecto)
    unidad = UnitFactory(building=BuildingFactory(project=project), list_price=PRECIO)
    return create_sale(
        customer=CustomerFactory(), unit=unidad, seller=seller or user, agreed_price=PRECIO,
        initial_pct=D('25'), lines=_lineas(), reservation_date=reservation_date, user=user,
    )


def _cuenta(currency='USD', **extra):
    return BankAccount.objects.create(
        bank_name='Banco Popular', name=f'Operativa {currency}', number_last4='1234', currency=currency, **extra,
    )


def _pagar(venta, user, monto, *, confirmar=True, cuenta=None):
    """Transferencia en la moneda del proyecto a una cuenta de esa moneda; la confirma si se pide."""
    cuenta = cuenta or _cuenta(venta.currency)
    pago = register_payment(
        sale=venta, amount=Money(D(monto), venta.currency), date=_hoy(), method='transfer',
        destination='banco', bank_account=cuenta, reference='', rate=None, item_ids=None, user=user,
    )
    if confirmar:
        confirm_deposit(pago, user)
    return pago


def _comision(venta):
    return Commission.objects.get(sale=venta)


def _ganada(venta, user):
    """Lleva la comisión `al_firmar` a ganada: separación y firma pagadas y confirmadas."""
    _pagar(venta, user, '1000.00')
    _pagar(venta, user, '2000.00')
    comision = _comision(venta)
    assert comision.status == 'ganada'
    return comision


def _cliente(user):
    client = APIClient(HTTP_HOST=HOST)
    client.force_authenticate(user=user)
    return client


@pytest.fixture
def admin(constructora_on, tenant_schema, admin_user):
    return admin_user


@pytest.fixture
def turno(tenant_schema, admin_user):
    caja = CashRegister.objects.create(name='Caja principal', code='CAJA-01')
    return CashSession.objects.create(register=caja, cashier=admin_user, opening_balance=Money(D('0'), 'DOP'))


# ---------------------------------------------------------------------------
# Monto y alta
# ---------------------------------------------------------------------------


def test_monto_por_porcentaje_y_fijo():
    assert commission_amount(kind='porcentaje', value=D('2'), price=D('133894.00')) == D('2677.88')
    assert commission_amount(kind='fijo', value=D('1500'), price=D('189600.00')) == D('1500.00')
    # ROUND_HALF_UP al centavo
    assert commission_amount(kind='porcentaje', value=D('1.5'), price=D('100.30')) == D('1.50')
    assert commission_amount(kind='porcentaje', value=D('2.5'), price=D('100.10')) == D('2.50')


def test_venta_en_proyecto_sin_comision_no_crea(admin):
    venta = _venta(admin, enabled=False)
    assert not Commission.objects.filter(sale=venta).exists()


def test_venta_crea_comision_pendiente_con_la_regla_copiada(admin, user_factory):
    vendedor = user_factory(role='manager')
    venta = _venta(admin, seller=vendedor)
    c = _comision(venta)
    assert c.status == 'pendiente'
    assert c.seller.user == vendedor and c.seller == venta.seller
    assert (c.kind, c.value, c.earned_on) == ('porcentaje', D('2.00'), 'al_firmar')
    assert c.base == Money(PRECIO, 'USD')
    assert c.amount == Money(D('2677.88'), 'USD')
    assert c.amount_edited is False and c.earned_at is None
    log = AuditLog.objects.get(model_name='Commission', object_id=str(c.pk), action='create')
    assert log.changes == {'status': {'old': None, 'new': 'pendiente'}}


def test_venta_con_comision_fija_en_pesos(admin):
    venta = _venta(admin, currency='DOP', kind='fijo', value='1500')
    assert _comision(venta).amount == Money(D('1500.00'), 'DOP')


def test_fabrica_de_comision(admin):
    venta = _venta(admin, enabled=False)
    c = CommissionFactory(sale=venta)
    assert (c.seller.user, c.status, c.earned_on) == (admin, 'pendiente', 'al_firmar')
    assert c.amount == Money(D('2677.88'), 'USD') and c.base == Money(PRECIO, 'USD')


def test_cambiar_la_regla_del_proyecto_no_toca_la_comision(admin):
    venta = _venta(admin)
    proyecto = venta.unit.building.project
    Project.objects.filter(pk=proyecto.pk).update(
        commission_type='fijo', commission_value=D('9999'), commission_earned_on='manual',
    )
    _pagar(venta, admin, '1000.00')
    c = _comision(venta)
    assert (c.kind, c.value, c.earned_on, c.amount) == ('porcentaje', D('2.00'), 'al_firmar', Money(D('2677.88'), 'USD'))


def test_detalle_de_la_venta_trae_la_comision(admin, auth_client):
    con = _venta(admin)
    sin = _venta(admin, enabled=False)
    data = auth_client.get(f'{BASE}/sales/{con.pk}/').json()
    assert data['commission']['status'] == 'pendiente'
    assert data['commission']['amount'] == '2677.88'
    assert data['commission']['currency'] == 'USD'
    assert auth_client.get(f'{BASE}/sales/{sin.pk}/').json()['commission'] is None


# ---------------------------------------------------------------------------
# Regla
# ---------------------------------------------------------------------------


def test_al_firmar_se_gana_cuando_la_firma_esta_pagada_y_la_venta_activa(admin):
    venta = _venta(admin)
    _pagar(venta, admin, '1000.00')
    assert Sale.objects.get(pk=venta.pk).status == 'activa'
    assert _comision(venta).status == 'pendiente'
    _pagar(venta, admin, '1500.00')  # firma parcial
    assert _comision(venta).status == 'pendiente'
    _pagar(venta, admin, '500.00')
    c = _comision(venta)
    assert c.status == 'ganada'
    assert c.earned_at is not None
    log = AuditLog.objects.filter(model_name='Commission', object_id=str(c.pk), action='update').get()
    assert log.changes == {'status': {'old': 'pendiente', 'new': 'ganada'}}


def test_cajero_ve_la_venta_sin_la_comision_y_el_gerente_con_ella(admin, user_factory):
    venta = _venta(admin)
    cajero = _cliente(user_factory(role='cashier'))
    r = cajero.get(f'{BASE}/sales/{venta.pk}/')
    assert r.status_code == 200 and r.json()['commission'] is None
    gerente = _cliente(user_factory(role='manager'))
    r = gerente.get(f'{BASE}/sales/{venta.pk}/')
    assert r.status_code == 200 and r.json()['commission']['amount'] == '2677.88'


def test_al_firmar_con_firma_pagada_por_deposito_sin_confirmar_sigue_pendiente(admin):
    venta = _venta(admin)
    _pagar(venta, admin, '1000.00')
    pago_firma = _pagar(venta, admin, '2000.00', confirmar=False)
    assert Sale.objects.get(pk=venta.pk).status == 'activa'
    assert PlanItem.objects.get(sale=venta, kind='firma').status == 'pagado'
    assert _comision(venta).status == 'pendiente'
    confirm_deposit(pago_firma, admin)
    assert _comision(venta).status == 'ganada'


def test_deposito_sin_confirmar_de_una_cuota_no_devuelve_la_ganada(admin):
    venta = _venta(admin)
    _ganada(venta, admin)
    _pagar(venta, admin, '5000.00', confirmar=False)  # cuotas y adicionales, no la firma
    assert _comision(venta).status == 'ganada'


def test_regla_incompleta_no_tumba_la_venta(admin, caplog):
    proyecto = _proyecto()
    Project.objects.filter(pk=proyecto.pk).update(commission_type='', commission_value=None)
    unidad = UnitFactory(building=BuildingFactory(project=proyecto), list_price=PRECIO)
    with caplog.at_level('WARNING', logger='apps.constructora.commissions'):
        venta = create_sale(
            customer=CustomerFactory(), unit=unidad, seller=admin, agreed_price=PRECIO,
            initial_pct=D('25'), lines=_lineas(), reservation_date=date(2026, 6, 1), user=admin,
        )
    assert Sale.objects.filter(pk=venta.pk).exists()
    assert not Commission.objects.filter(sale=venta).exists()
    assert 'regla incompleta' in caplog.text


def test_al_firmar_sin_item_firma_basta_la_venta_activa(admin):
    venta = _venta(admin)
    # El plan sin firma: se reparte su monto en la separación (el total sigue siendo el inicial).
    firma = PlanItem.objects.get(sale=venta, kind='firma')
    sep = PlanItem.objects.get(sale=venta, kind='separacion')
    PlanItem.objects.filter(pk=sep.pk).update(amount=sep.amount + firma.amount)
    firma.delete()
    _pagar(venta, admin, '3000.00')
    assert Sale.objects.get(pk=venta.pk).status == 'activa'
    assert _comision(venta).status == 'ganada'


def test_al_firmar_con_deposito_de_separacion_sin_confirmar_sigue_pendiente(admin):
    venta = _venta(admin)
    _pagar(venta, admin, '3000.00', confirmar=False)  # separación y firma pagadas, sin confirmar
    assert Sale.objects.get(pk=venta.pk).status == 'separada'
    assert _comision(venta).status == 'pendiente'
    pago = SalePayment.objects.get(sale=venta)
    confirm_deposit(pago, admin)
    assert _comision(venta).status == 'ganada'


def test_al_saldar_inicial_se_gana_al_saldar(admin):
    venta = _venta(admin, earned_on='al_saldar_inicial')
    _pagar(venta, admin, '3000.00')
    assert _comision(venta).status == 'pendiente'
    _pagar(venta, admin, str(INICIAL - D('3000.00')))
    assert Sale.objects.get(pk=venta.pk).status == 'inicial_saldado'
    assert _comision(venta).status == 'ganada'


def test_al_saldar_con_deposito_sin_confirmar_sigue_pendiente(admin):
    venta = _venta(admin, earned_on='al_saldar_inicial')
    _pagar(venta, admin, '3000.00')
    pago = _pagar(venta, admin, str(INICIAL - D('3000.00')), confirmar=False)
    assert Sale.objects.get(pk=venta.pk).status == 'inicial_saldado'
    assert _comision(venta).status == 'pendiente'
    confirm_deposit(pago, admin)
    assert _comision(venta).status == 'ganada'


def test_regla_manual_no_se_gana_sola(admin):
    venta = _venta(admin, earned_on='manual')
    _pagar(venta, admin, str(INICIAL))
    assert Sale.objects.get(pk=venta.pk).status == 'inicial_saldado'
    assert _comision(venta).status == 'pendiente'


def test_earn_solo_con_regla_manual(admin, auth_client):
    otra = _comision(_venta(admin))
    r = auth_client.post(f'{URL}{otra.pk}/earn/')
    assert r.status_code == 400 and r.json()['code'] == 'regla'
    assert _comision(otra.sale).status == 'pendiente'

    manual = _comision(_venta(admin, earned_on='manual'))
    r = auth_client.post(f'{URL}{manual.pk}/earn/')
    assert r.status_code == 200, r.content
    assert r.json()['status'] == 'ganada' and r.json()['earned_at']
    assert AuditLog.objects.filter(
        model_name='Commission', object_id=str(manual.pk), changes={'status': {'old': 'pendiente', 'new': 'ganada'}},
    ).count() == 1
    r = auth_client.post(f'{URL}{manual.pk}/earn/')
    assert r.status_code == 400 and r.json()['code'] == 'estado'


def test_ganada_manual_no_vuelve_a_pendiente_sola(admin, auth_client):
    venta = _venta(admin, earned_on='manual')
    c = _comision(venta)
    auth_client.post(f'{URL}{c.pk}/earn/')
    refresh_sale_status(venta, user=admin)
    assert _comision(venta).status == 'ganada'


def test_anular_el_pago_devuelve_la_ganada_a_pendiente(admin):
    venta = _venta(admin)
    _pagar(venta, admin, '1000.00')
    pago_firma = _pagar(venta, admin, '2000.00')
    assert _comision(venta).status == 'ganada'
    void_payment(pago_firma, reason='Cheque devuelto', authorizer=admin, user=admin)
    c = _comision(venta)
    assert c.status == 'pendiente' and c.earned_at is None
    assert AuditLog.objects.filter(
        model_name='Commission', object_id=str(c.pk), changes={'status': {'old': 'ganada', 'new': 'pendiente'}},
    ).count() == 1


def test_anular_el_pago_no_toca_la_pagada_y_deja_auditoria(admin):
    venta = _venta(admin)
    _pagar(venta, admin, '1000.00')
    pago_firma = _pagar(venta, admin, '2000.00')
    c = _comision(venta)
    pay_commission(c, destination='banco', bank_account=_cuenta(), reference='TRF-1', date=_hoy(), user=admin)
    antes = AuditLog.objects.filter(model_name='Commission', object_id=str(c.pk)).count()

    void_payment(pago_firma, reason='Cheque devuelto', authorizer=admin, user=admin)

    c.refresh_from_db()
    assert c.status == 'pagada' and c.paid_at == _hoy()
    logs = AuditLog.objects.filter(model_name='Commission', object_id=str(c.pk)).order_by('timestamp')
    assert logs.count() == antes + 1  # una sola advertencia por evento
    advertencia = logs.last()
    assert advertencia.changes == {}
    assert 'dejó de cumplirse' in advertencia.extra_data['warning']


def test_la_advertencia_de_la_pagada_sale_una_vez_por_evento(admin):
    venta = _venta(admin)
    cuenta = _cuenta()
    _pagar(venta, admin, '1000.00', cuenta=cuenta)
    pago_firma = _pagar(venta, admin, '2000.00', cuenta=cuenta)
    c = _comision(venta)
    pay_commission(c, destination='banco', bank_account=cuenta, reference='', date=_hoy(), user=admin)
    void_payment(pago_firma, reason='Cheque devuelto', authorizer=admin, user=admin)
    otro = _pagar(venta, admin, '500.00', cuenta=cuenta)  # sigue sin cumplirse
    void_payment(otro, reason='Error', authorizer=admin, user=admin)
    refresh_sale_status(venta, user=admin)
    advertencias = AuditLog.objects.filter(
        model_name='Commission', object_id=str(c.pk), extra_data__has_key='warning',
    )
    assert advertencias.count() == 1


def test_cancelar_la_venta_cancela_la_pendiente(admin):
    venta = _venta(admin)
    cancel_sale(venta, reason='Desistió', user=admin)
    c = _comision(venta)
    assert c.status == 'cancelada' and c.cancel_reason == 'Venta cancelada'
    assert AuditLog.objects.filter(
        model_name='Commission', object_id=str(c.pk), changes={'status': {'old': 'pendiente', 'new': 'cancelada'}},
    ).exists()


def test_cancelar_la_venta_no_toca_la_ganada(admin):
    venta = _venta(admin)
    c = _ganada(venta, admin)
    cancel_sale(venta, reason='Desistió', user=admin)
    c.refresh_from_db()
    assert c.status == 'ganada' and c.earned_at is not None
    # Y un refresh posterior de la venta cancelada tampoco la devuelve a pendiente.
    sync_commission(venta, user=admin)
    assert _comision(venta).status == 'ganada'


def test_sync_sin_comision_hace_una_sola_consulta(admin):
    venta = _venta(admin, enabled=False)
    with CaptureQueriesContext(connection) as ctx:
        sync_commission(venta)
    consultas = [q['sql'] for q in ctx.captured_queries if not q['sql'].startswith('SET search_path')]
    assert len(consultas) == 1, consultas


# ---------------------------------------------------------------------------
# Monto
# ---------------------------------------------------------------------------


def test_cambiar_monto_exige_motivo_y_audita(admin, auth_client):
    c = _comision(_venta(admin))
    r = auth_client.patch(f'{URL}{c.pk}/', {'amount': '3000.00'}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'motivo'
    r = auth_client.patch(f'{URL}{c.pk}/', {'amount': '3000.00', 'reason': 'Acuerdo con el vendedor'}, format='json')
    assert r.status_code == 200, r.content
    assert r.json()['amount'] == '3000.00' and r.json()['amount_edited'] is True
    c.refresh_from_db()
    assert c.amount == Money(D('3000.00'), 'USD') and c.amount_edited
    log = AuditLog.objects.get(model_name='Commission', object_id=str(c.pk), changes__has_key='amount')
    assert log.changes == {'amount': {'old': '2677.88', 'new': '3000.00'}}
    assert log.extra_data['reason'] == 'Acuerdo con el vendedor'


def test_cambiar_monto_a_cero_da_400(admin, auth_client):
    c = _comision(_venta(admin))
    for monto in ('0', '-5'):
        r = auth_client.patch(f'{URL}{c.pk}/', {'amount': monto, 'reason': 'x'}, format='json')
        assert r.status_code == 400 and r.json()['code'] == 'monto'
    assert _comision(c.sale).amount == Money(D('2677.88'), 'USD')


def test_no_se_cambia_el_monto_de_una_pagada(admin, auth_client):
    venta = _venta(admin)
    c = _ganada(venta, admin)
    pay_commission(c, destination='banco', bank_account=_cuenta(), reference='', date=_hoy(), user=admin)
    r = auth_client.patch(f'{URL}{c.pk}/', {'amount': '10.00', 'reason': 'x'}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'estado'
    assert _comision(venta).amount == Money(D('2677.88'), 'USD')


def test_put_no_existe(admin, auth_client):
    c = _comision(_venta(admin))
    assert auth_client.put(f'{URL}{c.pk}/', {'amount': '1', 'reason': 'x'}, format='json').status_code == 405


# ---------------------------------------------------------------------------
# Pago
# ---------------------------------------------------------------------------


def test_pagar_por_banco_crea_salida(admin, auth_client):
    venta = _venta(admin)
    c = _ganada(venta, admin)
    cuenta = _cuenta()
    r = auth_client.post(
        f'{URL}{c.pk}/pay/', {'destination': 'banco', 'bank_account': str(cuenta.pk), 'reference': 'TRF-77'},
        format='json',
    )
    assert r.status_code == 200, r.content
    c.refresh_from_db()
    mov = BankMovement.objects.get(category='seller_commission')
    assert (mov.movement_type, mov.amount, mov.account, mov.reference) == (
        'outflow', Money(D('2677.88'), 'USD'), cuenta, 'TRF-77',
    )
    assert c.status == 'pagada' and c.paid_at == _hoy() and c.paid_reference == 'TRF-77'
    assert (c.paid_destination, c.bank_account, c.bank_movement, c.paid_by) == ('banco', cuenta, mov, admin)
    assert r.json()['status'] == 'pagada'
    log = AuditLog.objects.get(model_name='Commission', object_id=str(c.pk), action='payment')
    assert log.changes == {'status': {'old': 'ganada', 'new': 'pagada'}}
    assert log.extra_data['bank_movement'] == str(mov.pk)


def test_pagar_con_fecha_pasada_y_fechas_invalidas(admin, auth_client):
    venta = _venta(admin)
    c = _ganada(venta, admin)
    cuenta = _cuenta()
    cuerpo = {'destination': 'banco', 'bank_account': str(cuenta.pk)}
    manana = (_hoy() + timedelta(days=1)).isoformat()
    for fecha in (manana, '1999-12-31'):
        r = auth_client.post(f'{URL}{c.pk}/pay/', {**cuerpo, 'date': fecha}, format='json')
        assert r.status_code == 400, fecha
    ayer = _hoy() - timedelta(days=1)
    r = auth_client.post(f'{URL}{c.pk}/pay/', {**cuerpo, 'date': ayer.isoformat()}, format='json')
    assert r.status_code == 200
    assert _comision(venta).paid_at == ayer
    assert BankMovement.objects.get(category='seller_commission').date == ayer


def test_pagar_por_caja_en_pesos_crea_salida_en_el_turno(admin, auth_client, turno):
    venta = _venta(admin, currency='DOP')
    c = _ganada(venta, admin)
    r = auth_client.post(f'{URL}{c.pk}/pay/', {'destination': 'caja'}, format='json')
    assert r.status_code == 200, r.content
    mov = CashMovement.objects.get(category='seller_commission')
    assert (mov.session, mov.movement_type, mov.amount) == (turno, 'outflow', Money(D('2677.88'), 'DOP'))
    c.refresh_from_db()
    assert c.status == 'pagada' and c.cash_movement == mov and c.paid_destination == 'caja'


def test_pagar_por_caja_comision_en_dolares_da_400(admin, auth_client, turno):
    c = _ganada(_venta(admin), admin)
    r = auth_client.post(f'{URL}{c.pk}/pay/', {'destination': 'caja'}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'efectivo_moneda'
    assert 'US$' in r.json()['detail'] and 'USD' not in r.json()['detail']
    assert not CashMovement.objects.filter(category='seller_commission').exists()
    assert _comision(c.sale).status == 'ganada'


def test_pagar_por_caja_sin_turno_da_400(admin, auth_client):
    c = _ganada(_venta(admin, currency='DOP'), admin)
    r = auth_client.post(f'{URL}{c.pk}/pay/', {'destination': 'caja'}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'sin_turno'
    assert _comision(c.sale).status == 'ganada'


def test_pagar_con_cuenta_de_otra_moneda_da_400(admin, auth_client):
    c = _ganada(_venta(admin), admin)
    cuenta = _cuenta('DOP')
    r = auth_client.post(f'{URL}{c.pk}/pay/', {'destination': 'banco', 'bank_account': str(cuenta.pk)}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'moneda_cuenta'
    assert not BankMovement.objects.filter(category='seller_commission').exists()


def test_pagar_por_banco_sin_cuenta_o_inactiva_da_400(admin, auth_client):
    c = _ganada(_venta(admin), admin)
    r = auth_client.post(f'{URL}{c.pk}/pay/', {'destination': 'banco'}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'cuenta'
    inactiva = _cuenta(is_active=False)
    r = auth_client.post(f'{URL}{c.pk}/pay/', {'destination': 'banco', 'bank_account': str(inactiva.pk)}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'cuenta'


def test_pagar_una_pendiente_da_400(admin, auth_client):
    c = _comision(_venta(admin))
    cuenta = _cuenta()
    r = auth_client.post(f'{URL}{c.pk}/pay/', {'destination': 'banco', 'bank_account': str(cuenta.pk)}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'estado'
    assert not BankMovement.objects.filter(category='seller_commission').exists()


def test_pagar_dos_veces_no_duplica_la_salida(admin, auth_client):
    c = _ganada(_venta(admin), admin)
    cuerpo = {'destination': 'banco', 'bank_account': str(_cuenta().pk)}
    assert auth_client.post(f'{URL}{c.pk}/pay/', cuerpo, format='json').status_code == 200
    r = auth_client.post(f'{URL}{c.pk}/pay/', cuerpo, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'estado'
    assert BankMovement.objects.filter(category='seller_commission').count() == 1


# ---------------------------------------------------------------------------
# Cancelar
# ---------------------------------------------------------------------------


def test_cancelar_exige_motivo_y_solo_pendiente_o_ganada(admin, auth_client):
    c = _comision(_venta(admin))
    r = auth_client.post(f'{URL}{c.pk}/cancel/', {}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'motivo'
    r = auth_client.post(f'{URL}{c.pk}/cancel/', {'reason': 'Vendedor renunció'}, format='json')
    assert r.status_code == 200 and r.json()['status'] == 'cancelada'
    assert r.json()['cancel_reason'] == 'Vendedor renunció'
    r = auth_client.post(f'{URL}{c.pk}/cancel/', {'reason': 'otra vez'}, format='json')
    assert r.status_code == 400 and r.json()['code'] == 'estado'
    # Una cancelada no revive aunque se cumpla la regla.
    _pagar(c.sale, admin, '3000.00')
    assert _comision(c.sale).status == 'cancelada'


# ---------------------------------------------------------------------------
# Permisos y lista
# ---------------------------------------------------------------------------


def test_gerente_ve_pero_no_paga(admin, user_factory):
    c = _ganada(_venta(admin), admin)
    gerente = _cliente(user_factory(role='manager'))
    assert gerente.get(URL).status_code == 200
    assert gerente.get(f'{URL}{c.pk}/').status_code == 200
    assert gerente.get(f'{URL}summary/').status_code == 200
    cuenta = _cuenta()
    assert gerente.post(f'{URL}{c.pk}/pay/', {'destination': 'banco', 'bank_account': str(cuenta.pk)},
                        format='json').status_code == 403
    assert gerente.post(f'{URL}{c.pk}/earn/').status_code == 403
    assert gerente.post(f'{URL}{c.pk}/cancel/', {'reason': 'x'}, format='json').status_code == 403
    assert gerente.patch(f'{URL}{c.pk}/', {'amount': '1.00', 'reason': 'x'}, format='json').status_code == 403
    assert _comision(c.sale).status == 'ganada'


def test_cajero_no_ve_comisiones(admin, user_factory):
    c = _comision(_venta(admin))
    cajero = _cliente(user_factory(role='cashier'))
    assert cajero.get(URL).status_code == 403
    assert cajero.get(f'{URL}{c.pk}/').status_code == 403
    assert cajero.get(f'{URL}summary/').status_code == 403


def test_lista_filtra_y_trae_las_columnas(admin, auth_client, user_factory):
    vendedor = user_factory(role='manager')
    a = _comision(_venta(admin, seller=vendedor, reservation_date=date(2026, 3, 1)))
    b = _comision(_venta(admin, reservation_date=date(2026, 6, 1)))
    _venta(admin, enabled=False)

    filas = auth_client.get(URL).json()['results']
    assert {f['id'] for f in filas} == {str(a.pk), str(b.pk)}
    fila = next(f for f in filas if f['id'] == str(a.pk))
    venta = a.sale
    assert fila['sale'] == str(venta.pk) and fila['sale_number'] == venta.number
    assert fila['customer_name'] == venta.customer.get_full_name()
    assert fila['unit_label'] == f'{venta.unit.building.name} · {venta.unit.number}'
    assert fila['unit'] == str(venta.unit_id) and fila['project'] == str(venta.unit.building.project_id)
    assert fila['project_name'] == venta.unit.building.project.name
    assert fila['seller'] == str(venta.seller_id) and fila['seller_name'] == vendedor.get_full_name()
    assert (fila['kind'], fila['value'], fila['base'], fila['amount'], fila['currency']) == (
        'porcentaje', '2.00', '133894.00', '2677.88', 'USD',
    )
    for campo in ('amount_edited', 'earned_on', 'status', 'earned_at', 'paid_at', 'paid_reference', 'paid_destination'):
        assert campo in fila

    ids = lambda q: {f['id'] for f in auth_client.get(URL, q).json()['results']}  # noqa: E731
    assert ids({'seller': str(venta.seller_id)}) == {str(a.pk)}
    assert ids({'project': str(b.sale.unit.building.project_id)}) == {str(b.pk)}
    assert ids({'from': '2026-05-01'}) == {str(b.pk)}
    assert ids({'to': '2026-05-01'}) == {str(a.pk)}
    assert ids({'status': 'pendiente'}) == {str(a.pk), str(b.pk)}
    assert auth_client.get(URL, {'from': 'ayer'}).status_code == 400
    assert auth_client.get(URL, {'project': 'no-uuid'}).status_code == 400


def test_lista_no_hace_n_mas_1(admin, auth_client):
    _venta(admin)
    with CaptureQueriesContext(connection) as una:
        assert auth_client.get(URL).status_code == 200
    for _ in range(4):
        _venta(admin)
    with CaptureQueriesContext(connection) as cinco:
        r = auth_client.get(URL)
    assert len(r.json()['results']) == 5
    assert len(cinco.captured_queries) == len(una.captured_queries)


def test_resumen_separa_por_moneda(admin, auth_client, user_factory):
    vendedor = user_factory(role='manager', first_name='Carlos', last_name='Tejada')
    usd = _venta(admin, seller=vendedor)
    _venta(admin, seller=vendedor)  # otra pendiente en US$
    dop = _venta(admin, seller=vendedor, currency='DOP', kind='fijo', value='1500')
    _ganada(usd, admin)
    cancelada = _comision(_venta(admin, seller=vendedor))
    auth_client.post(f'{URL}{cancelada.pk}/cancel/', {'reason': 'x'}, format='json')

    filas = auth_client.get(f'{URL}summary/').json()
    assert len(filas) == 2
    por_moneda = {f['currency']: f for f in filas}
    assert por_moneda['USD'] == {
        'seller': str(usd.seller_id), 'seller_name': 'Carlos Tejada', 'seller_kind': 'oficina', 'currency': 'USD',
        'pendiente': {'count': 1, 'amount': '2677.88'},
        'ganada': {'count': 1, 'amount': '2677.88'},
        'pagada': {'count': 0, 'amount': '0.00'},
    }
    assert por_moneda['DOP']['pendiente'] == {'count': 1, 'amount': '1500.00'}
    assert _comision(dop).amount == Money(D('1500.00'), 'DOP')


def test_resumen_filtra_por_fechas(admin, auth_client):
    _venta(admin, reservation_date=date(2026, 1, 10))
    _venta(admin, reservation_date=date(2026, 2, 10))
    _venta(admin, reservation_date=date(2026, 3, 10))
    filas = auth_client.get(f'{URL}summary/', {'from': '2026-02-01', 'to': '2026-02-28'}).json()
    assert len(filas) == 1 and filas[0]['pendiente'] == {'count': 1, 'amount': '2677.88'}
    filas = auth_client.get(f'{URL}summary/', {'from': '2026-02-01'}).json()
    assert filas[0]['pendiente']['count'] == 2
    assert auth_client.get(f'{URL}summary/', {'to': '2025-12-31'}).json() == []


def test_modulo_apagado_da_404(auth_client, tenant_schema, admin_user):
    assert auth_client.get(URL).status_code == 404
    assert auth_client.get(f'{URL}summary/').status_code == 404


# ---------------------------------------------------------------------------
# Concurrencia
# ---------------------------------------------------------------------------


@pytest.fixture
def comision_ganada(transactional_db, tenant):
    """Comisión ganada y cuenta confirmadas (fuera de la transacción del test) para dos hilos.

    Al terminar borra lo creado, incluido lo del schema público (patrón de test_payments).
    """
    connection.set_schema_to_public()
    logs_previos = set(AuditLog.objects.values_list('pk', flat=True))
    connection.set_tenant(tenant)
    usuario = UserFactory(tenant=tenant, role='admin')
    try:
        # Dentro del try: si la preparación falla, la limpieza igual corre (nada queda confirmado).
        venta = _venta(usuario)
        comision = _ganada(venta, usuario)
        cuenta = _cuenta()
        yield comision, cuenta, usuario
    finally:
        try:
            connection.set_tenant(tenant)
            # Avisos al comprador que el on_commit real (transactional_db) dejó al confirmar pagos.
            SaleNotification.objects.all().delete()
            Commission.objects.all().delete()
            PaymentAllocation.objects.all().delete()
            SalePayment.objects.all().delete()
            BankMovement.objects.all().delete()
            BankAccount.objects.all().delete()
            Sale.objects.all().delete()
            SaleSequence.objects.all().delete()
            Unit.objects.all().delete()
            Project.objects.all().delete()
            Customer.objects.all().delete()
            usuario.delete()
            connection.set_schema_to_public()
            AuditLog.objects.exclude(pk__in=logs_previos).delete()
        finally:
            connection.set_tenant(tenant)


@pytest.mark.django_db(transaction=True)
def test_dos_pagos_simultaneos_de_la_comision_crean_una_sola_salida(comision_ganada, tenant):
    comision, cuenta, usuario = comision_ganada
    barrera = threading.Barrier(2, timeout=10)
    resultados = []

    def pagar():
        conn = connections['default']
        conn.set_tenant(tenant)
        try:
            barrera.wait()
            pay_commission(
                Commission.objects.get(pk=comision.pk), destination='banco', bank_account=cuenta,
                reference='TRF', date=_hoy(), user=usuario,
            )
            resultados.append('ok')
        except CommissionError as exc:
            resultados.append(exc.code)
        except Exception as exc:  # noqa: BLE001 — cualquier otra cosa hace fallar el test
            resultados.append(repr(exc))
        finally:
            conn.close()

    hilos = [threading.Thread(target=pagar, daemon=True) for _ in range(2)]
    for h in hilos:
        h.start()
    for h in hilos:
        h.join(timeout=30)

    assert sorted(resultados) == ['estado', 'ok']
    assert BankMovement.objects.filter(category='seller_commission').count() == 1
    assert Commission.objects.get(pk=comision.pk).status == 'pagada'


# --- Comprobante del pago ----------------------------------------------------


def test_comprobante_de_comision_pagada_responde_pdf(admin, auth_client):
    from apps.constructora.printouts import commission_receipt_data

    venta = _venta(admin)
    c = _ganada(venta, admin)
    cuenta = _cuenta()
    auth_client.post(
        f'{URL}{c.pk}/pay/', {'destination': 'banco', 'bank_account': str(cuenta.pk), 'reference': 'TRF-77'},
        format='json',
    )
    c.refresh_from_db()
    datos = commission_receipt_data(c)
    assert datos['number'] == f'COM-{venta.number}'
    assert datos['paid'] == 'US$ 2,677.88' and datos['reference'] == 'TRF-77'
    assert datos['rule'] == '2 % de US$ 133,894.00'
    assert cuenta.name in datos['destination']
    r = auth_client.get(f'{URL}{c.pk}/receipt.pdf')
    assert r.status_code == 200 and r['Content-Type'] == 'application/pdf' and r.content.startswith(b'%PDF')
    assert r['Content-Disposition'] == f'inline; filename="comision-{venta.number}.pdf"'

    # El mismo comprobante en ticket de 80 mm.
    import io

    from pypdf import PdfReader

    from apps.core.tests.printing_utils import pdf_text

    t = auth_client.get(f'{URL}{c.pk}/receipt.pdf?formato=ticket')
    assert t.status_code == 200
    assert abs(float(PdfReader(io.BytesIO(t.content)).pages[0].mediabox.width) - 226.8) <= 1
    texto = pdf_text(t.content)
    assert 'US$ 2,677.88' in texto and 'TRF-77' in texto and f'COM-{venta.number}' in texto
    assert 'Recibí conforme' in texto and 'None' not in texto
    assert auth_client.get(f'{URL}{c.pk}/receipt.pdf?formato=a4').status_code == 400


def test_comprobante_de_comision_sin_pagar_da_400(admin, auth_client):
    c = _ganada(_venta(admin), admin)
    r = auth_client.get(f'{URL}{c.pk}/receipt.pdf')
    assert r.status_code == 400 and r.json()['code'] == 'comision_sin_pagar'


def test_comprobante_de_comision_exige_ver_comisiones(admin, user_factory):
    from rest_framework.test import APIClient

    c = _ganada(_venta(admin), admin)
    cajero = user_factory(role='cashier')
    cliente = APIClient(HTTP_HOST=HOST)
    cliente.force_authenticate(cajero)
    assert cliente.get(f'{URL}{c.pk}/receipt.pdf').status_code == 403
