# ruff: noqa: F811  (fixtures importadas de otros módulos de prueba)
"""F3b-1b · Task 1: condonar mora con motivo y el código del dueño o un administrador.

Usa el préstamo del prototipo (`test_payment_allocation_flow.prototipo`): 45,000 flat 3 %,
12 × (3,750 + 1,350); cuotas 1–2 pagadas, 3–4 vencidas con 500 de mora cada una, la 5 es la
siguiente. Quien condona es un gerente (`late_fees.waive` por defecto); autoriza el dueño
(`admin_user`, con 2FA). La autorización es la del reverso de pagos: `authorizer_id` + `code`,
tres códigos malos bloquean 15 minutos.
"""

from decimal import Decimal
from io import StringIO

import pyotp
import pytest
from django.core.management import call_command
from moneyed import Money

from apps.loans.tests.test_payment_allocation_flow import (  # noqa: F401
    _cuota,
    _pago_ok,
    politica,
    prototipo,
)
from apps.loans.tests.test_payment_reverse_totp import (  # noqa: F401
    _cache_limpia,
    _codigo,
    _fallos,
    _malo,
    reloj,
)

D = Decimal


@pytest.fixture
def gerente(user_factory):
    return user_factory(role='manager')


@pytest.fixture
def cliente(tenant_schema, gerente):
    """Cliente propio del gerente: `auth_client` (que usa `prototipo`) comparte `api_client`
    y lo re-autenticaría como el dueño."""
    from rest_framework.test import APIClient

    from conftest import TEST_TENANT_DOMAIN

    client = APIClient(HTTP_HOST=TEST_TENANT_DOMAIN)
    client.force_authenticate(user=gerente)
    client.user = gerente
    return client


def _condonar(client, loan, autorizador, reloj, items=None, **extra):
    body = {
        'reason': 'Cliente con buen historial',
        'authorizer_id': autorizador.id,
        'code': _codigo(autorizador, reloj),
    }
    if items is not None:
        body['items'] = items
    body.update(extra)
    return client.post(f'/api/loans/{loan.id}/waive-late-fee/', body, format='json')


def _anular(client, loan, waiver_id, autorizador, reloj, **extra):
    body = {
        'reason': 'Condonada por error',
        'authorizer_id': autorizador.id,
        'code': _codigo(autorizador, reloj),
    }
    body.update(extra)
    return client.post(f'/api/loans/{loan.id}/late-fee-waivers/{waiver_id}/void/', body, format='json')


def _item(loan, numero, monto):
    return {'schedule': str(_cuota(loan, numero).id), 'amount': monto}


# ---------------------------------------------------------------------------
# Condonar
# ---------------------------------------------------------------------------


def test_condonar_parcial_baja_la_mora_pendiente(cliente, admin_user, prototipo, reloj):
    from apps.loans.models import LateFeeWaiver

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '200.00')])

    assert resp.status_code == 201, resp.content
    data = resp.json()
    assert len(data['waivers']) == 1
    w = data['waivers'][0]
    assert w['amount'] == '200.00'
    assert w['installment_number'] == 3
    assert w['reason'] == 'Cliente con buen historial'
    assert w['authorized_by'] == {'id': admin_user.id, 'name': admin_user.get_full_name()}
    assert w['created_by']['id'] == cliente.user.id != admin_user.id
    assert w['voided_at'] is None
    assert data['loan']['mora_pendiente'] == '800.00'
    assert data['loan']['outstanding_balance'] == '51000.00'

    waiver = LateFeeWaiver.objects.get(pk=w['id'])
    assert waiver.amount == Money(D('200.00'), 'DOP')
    assert waiver.loan_id == prototipo.id
    tres = _cuota(prototipo, 3)
    assert tres.late_fee_waived == Money(D('200.00'), 'DOP')
    assert tres.status == 'overdue'


def test_condonar_sin_items_condona_toda_la_mora(cliente, admin_user, prototipo, reloj):
    resp = _condonar(cliente, prototipo, admin_user, reloj)

    assert resp.status_code == 201, resp.content
    data = resp.json()
    assert sorted((w['installment_number'], w['amount']) for w in data['waivers']) == [
        (3, '500.00'), (4, '500.00'),
    ]
    assert data['loan']['mora_pendiente'] == '0.00'
    for numero in (3, 4):
        assert _cuota(prototipo, numero).late_fee_waived == Money(D('500.00'), 'DOP')


def test_condonar_sin_mora_pendiente_da_400(cliente, admin_user, prototipo, reloj):
    assert _condonar(cliente, prototipo, admin_user, reloj).status_code == 201
    reloj.avanzar(30)

    resp = _condonar(cliente, prototipo, admin_user, reloj)

    assert resp.status_code == 400
    assert resp.json() == {'items': ['El préstamo no tiene mora pendiente.']}


def test_monto_mayor_que_la_mora_pendiente_da_400(cliente, admin_user, prototipo, reloj):
    from apps.loans.models import LateFeeWaiver

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[
        _item(prototipo, 4, '100.00'), _item(prototipo, 3, '500.01'),
    ])

    assert resp.status_code == 400
    assert resp.json() == {'items': [{}, {'amount': ['La mora pendiente de la cuota 3 es RD$ 500.00.']}]}
    assert not LateFeeWaiver.objects.exists()
    # El monto se valida antes que el código: el código no se gasta ni cuenta fallo.
    assert _fallos(admin_user) is None


def test_la_mora_ya_pagada_no_se_condona(cliente, auth_client, admin_user, prototipo, reloj):
    _pago_ok(auth_client, prototipo, '300.00')  # 300 de mora de la cuota 3

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '300.00')])

    assert resp.status_code == 400
    assert resp.json()['items'][0] == {'amount': ['La mora pendiente de la cuota 3 es RD$ 200.00.']}


def test_cuota_de_otro_prestamo_da_400(cliente, admin_user, prototipo, active_loan, reloj):
    otra = active_loan.payment_schedules.first()

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[
        {'schedule': str(otra.id), 'amount': '10.00'},
    ])

    assert resp.status_code == 400
    assert resp.json() == {'items': [{'schedule': ['La cuota no es de este préstamo.']}]}


def test_cuota_repetida_da_400(cliente, admin_user, prototipo, reloj):
    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[
        _item(prototipo, 3, '100.00'), _item(prototipo, 3, '100.00'),
    ])

    assert resp.status_code == 400
    assert resp.json() == {'items': [{}, {'schedule': ['La cuota está repetida.']}]}


@pytest.mark.parametrize('monto', ['0', '-5.00', '1.001', 'abc'])
def test_monto_invalido_da_400(cliente, admin_user, prototipo, reloj, monto):
    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, monto)])

    assert resp.status_code == 400
    assert 'amount' in resp.json()['items'][0]


@pytest.mark.parametrize('motivo', ['', '   '])
def test_motivo_vacio_da_400(cliente, admin_user, prototipo, reloj, motivo):
    resp = _condonar(cliente, prototipo, admin_user, reloj, reason=motivo)

    assert resp.status_code == 400
    assert resp.json() == {'reason': ['Indica el motivo de la condonación.']}


def test_codigo_malo_da_400_con_los_intentos(cliente, admin_user, prototipo, reloj):
    from apps.audit.models import AuditLog
    from apps.loans.models import LateFeeWaiver

    resp = _condonar(cliente, prototipo, admin_user, reloj, code=_malo(admin_user, reloj))

    assert resp.status_code == 400
    assert resp.json() == {'code': ['Código incorrecto. Quedan 2 intentos.']}
    assert not LateFeeWaiver.objects.exists()
    log = AuditLog.objects.get(action='late_fee_waive_auth_failed')
    assert log.object_id == str(prototipo.id)
    assert log.extra_data['authorizer_id'] == admin_user.id
    assert 'code' not in log.extra_data


def test_tres_codigos_malos_bloquean(cliente, admin_user, prototipo, reloj):
    for quedan in (2, 1, 0):
        resp = _condonar(cliente, prototipo, admin_user, reloj, code=_malo(admin_user, reloj))
        assert resp.json() == {'code': [f'Código incorrecto. Quedan {quedan} intentos.']}

    resp = _condonar(cliente, prototipo, admin_user, reloj)

    assert resp.status_code == 429
    assert resp.json() == {'detail': 'Autorización bloqueada 15 minutos por intentos fallidos.'}


def test_sin_autorizador_con_2fa_da_el_mensaje_del_reverso(cliente, user_factory, prototipo, reloj):
    sin_2fa = user_factory(role='admin', is_2fa_enabled=False, totp_secret=pyotp.random_base32())

    resp = _condonar(cliente, prototipo, sin_2fa, reloj)

    assert resp.status_code == 400
    assert resp.json() == {'authorizer_id': [
        'Elige un autorizador válido: el dueño o un administrador con 2FA activa.'
    ]}


PROPIA = ['No puedes autorizar tu propia solicitud. Pide el código al dueño o a otro administrador.']


def test_un_admin_no_autoriza_su_propia_condonacion(api_client, user_factory, prototipo, reloj):
    admin = user_factory(role='admin', is_2fa_enabled=True, totp_secret=pyotp.random_base32())
    api_client.force_authenticate(user=admin)

    resp = _condonar(api_client, prototipo, admin, reloj)

    assert resp.status_code == 400
    assert resp.json() == {'authorizer_id': PROPIA}
    assert _fallos(admin) is None


def test_un_admin_no_autoriza_anular_su_propia_condonacion(
    cliente, api_client, user_factory, admin_user, prototipo, reloj,
):
    admin = user_factory(role='admin', is_2fa_enabled=True, totp_secret=pyotp.random_base32())
    waiver_id = _condonada(cliente, admin_user, prototipo, reloj)
    api_client.force_authenticate(user=admin)

    resp = _anular(api_client, prototipo, waiver_id, admin, reloj)

    assert resp.status_code == 400
    assert resp.json() == {'authorizer_id': PROPIA}
    assert _fallos(admin) is None


def test_el_dueno_puede_autorizar_su_propia_condonacion(api_client, admin_user, prototipo, reloj):
    api_client.force_authenticate(user=admin_user)

    resp = _condonar(api_client, prototipo, admin_user, reloj)

    assert resp.status_code == 201, resp.content


def test_condonar_exige_late_fees_waive(api_client, user_factory, admin_user, prototipo, reloj):
    api_client.force_authenticate(user=user_factory(role='cashier'))

    resp = _condonar(api_client, prototipo, admin_user, reloj)

    assert resp.status_code == 403
    assert resp.json()['required_permission'] == 'late_fees.waive'


def test_condonar_audita_en_la_bitacora_del_prestamo(cliente, admin_user, prototipo, reloj, tenant):
    from apps.audit.models import AuditLog

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '200.00')])
    assert resp.status_code == 201, resp.content

    log = AuditLog.objects.get(action='late_fee_waive')
    assert log.object_id == str(prototipo.id)
    assert log.user == cliente.user
    assert log.model_name == 'LateFeeWaiver'
    assert log.extra_data['waiver_id'] == resp.json()['waivers'][0]['id']
    assert log.extra_data['installment_number'] == 3
    assert log.extra_data['amount'] == '200.00'
    assert log.extra_data['reason'] == 'Cliente con buen historial'
    assert log.extra_data['authorized_by'] == {'id': admin_user.id, 'name': admin_user.get_full_name()}

    # Aparece en la bitácora del préstamo (auditAPI.getLogs({object_id})).
    filas = cliente.get('/api/audit/', {'object_id': str(prototipo.id)})
    assert filas.status_code == 200, filas.content
    datos = filas.json()
    datos = datos.get('results', datos)
    assert any(f['action'] == 'late_fee_waive' for f in datos)


# ---------------------------------------------------------------------------
# Efecto en cuotas, préstamo y reparto
# ---------------------------------------------------------------------------


def test_cuota_con_mora_condonada_y_capital_interes_pagados_queda_paid(
    cliente, auth_client, admin_user, prototipo, reloj,
):
    # Sin la mora condonada, 5,100 cubren el interés y el capital de la 3 y la saldan.
    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '500.00')])
    assert resp.status_code == 201, resp.content
    _pago_ok(auth_client, prototipo, '5100.00')

    tres = _cuota(prototipo, 3)
    assert tres.status == 'paid'
    assert tres.late_fee_paid == Money(D('0.00'), 'DOP')


def test_condonar_despues_de_pagar_capital_e_interes_cierra_la_cuota(
    cliente, auth_client, admin_user, prototipo, reloj, politica,
):
    politica(payment_concept_order='interest,principal,late_fee')
    _pago_ok(auth_client, prototipo, '5100.00')
    assert _cuota(prototipo, 3).status == 'overdue'  # sólo le queda la mora

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '500.00')])

    assert resp.status_code == 201, resp.content
    assert _cuota(prototipo, 3).status == 'paid'


def _saldado_salvo_la_mora(auth_client, loan, politica):
    """Préstamo con todo pagado salvo 500 de mora de la cuota 3 (la mora le llegó después).

    Sin el mínimo de cuotas al saldar (su contrato no trae la cláusula): estas pruebas son de la
    condonación, no del saldo anticipado.
    """
    loan.early_payoff_min_installments = 0
    loan.save(update_fields=['early_payoff_min_installments'])
    from apps.loans.signals import reconcile_loan_from_payments

    loan.payment_schedules.update(late_fee_amount=Money(D('0.00'), 'DOP'))
    _pago_ok(auth_client, loan, '41550.00')  # saldar sin mora
    loan.payment_schedules.filter(installment_number=3).update(late_fee_amount=Money(D('500.00'), 'DOP'))
    reconcile_loan_from_payments(loan)
    loan.refresh_from_db()
    assert loan.status == 'active'
    assert _cuota(loan, 3).status == 'overdue'


def test_ultimo_pago_mas_condonacion_cierran_el_prestamo(
    cliente, auth_client, admin_user, prototipo, reloj, politica,
):
    _saldado_salvo_la_mora(auth_client, prototipo, politica)

    resp = _condonar(cliente, prototipo, admin_user, reloj)

    assert resp.status_code == 201, resp.content
    prototipo.refresh_from_db()
    assert prototipo.status == 'paid'
    assert _cuota(prototipo, 3).status == 'paid'
    assert resp.json()['loan'] == {'outstanding_balance': '0.00', 'mora_pendiente': '0.00'}


def test_condonar_y_luego_saldar_cierra_el_prestamo(
    cliente, auth_client, admin_user, prototipo, reloj, politica,
):
    prototipo.early_payoff_min_installments = 0  # la prueba es de la condonación
    prototipo.save(update_fields=['early_payoff_min_installments'])
    assert _condonar(cliente, prototipo, admin_user, reloj).status_code == 201

    _pago_ok(auth_client, prototipo, '41550.00')  # saldar ya no incluye la mora condonada

    prototipo.refresh_from_db()
    assert prototipo.status == 'paid'


def test_vista_previa_y_alta_no_cobran_la_mora_condonada(cliente, auth_client, admin_user, prototipo, reloj):
    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '500.00')])
    assert resp.status_code == 201, resp.content

    vista = auth_client.post('/api/loans/payments/preview/', {'loan': str(prototipo.id)}, format='json')
    assert vista.status_code == 200, vista.content
    tres = vista.data['cuotas'][0]
    assert (tres['numero'], tres['mora'], tres['debe']) == (3, '0.00', '5100.00')
    assert vista.data['atajos']['al_dia'] == '10700.00'

    pago = _pago_ok(auth_client, prototipo, '5100.00')
    assert pago.late_fee_paid == Money(D('0.00'), 'DOP')
    assert _cuota(prototipo, 3).status == 'paid'


def test_la_mora_pendiente_de_la_lista_y_el_detalle_resta_lo_condonado(
    cliente, admin_user, prototipo, reloj,
):
    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 4, '150.00')])
    assert resp.status_code == 201, resp.content

    detalle = cliente.get(f'/api/loans/{prototipo.id}/')
    assert detalle.status_code == 200
    assert D(str(detalle.json()['late_fees'])) == D('850.00')
    cuotas = {c['installment_number']: c for c in cliente.get(f'/api/loans/{prototipo.id}/schedule/').json()}
    assert cuotas[4]['late_fee_waived'] == '150.00'


def test_calcular_mora_despues_de_condonar_no_la_hace_reaparecer(
    cliente, admin_user, prototipo, reloj, tenant_schema,
):
    from apps.tenants.models import Tenant

    t = Tenant.objects.get(pk=tenant_schema.pk)
    t.late_fee_type, t.late_fee_fixed_amount = 'fixed', Money(D('500.00'), 'DOP')
    t.late_fee_frequency, t.grace_period_days = 'one_time', 0
    t.save()

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '500.00')])
    assert resp.status_code == 201, resp.content

    call_command('calculate_late_fees', tenant=t.schema_name, stdout=StringIO())

    tres = _cuota(prototipo, 3)
    assert tres.late_fee_amount == Money(D('500.00'), 'DOP')
    assert tres.late_fee_waived == Money(D('500.00'), 'DOP')
    vista = cliente.post('/api/loans/payments/preview/', {'loan': str(prototipo.id)}, format='json')
    assert vista.data['cuotas'][0]['mora'] == '0.00'


def test_calcular_mora_nunca_baja_de_lo_pagado_mas_lo_condonado(
    cliente, admin_user, prototipo, reloj, tenant_schema,
):
    from apps.tenants.models import Tenant

    t = Tenant.objects.get(pk=tenant_schema.pk)
    t.late_fee_type, t.late_fee_fixed_amount = 'fixed', Money(D('100.00'), 'DOP')
    t.late_fee_frequency, t.grace_period_days = 'one_time', 0
    t.save()

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '400.00')])
    assert resp.status_code == 201, resp.content

    call_command('calculate_late_fees', tenant=t.schema_name, stdout=StringIO())

    # 100 calculado < 400 condonado: la mora queda en 400 y no hay pendiente negativa.
    tres = _cuota(prototipo, 3)
    assert tres.late_fee_amount == Money(D('400.00'), 'DOP')
    vista = cliente.post('/api/loans/payments/preview/', {'loan': str(prototipo.id)}, format='json')
    assert vista.data['cuotas'][0]['mora'] == '0.00'


def test_la_mora_que_sigue_generandose_si_se_cobra(cliente, admin_user, prototipo, reloj, tenant_schema):
    from apps.tenants.models import Tenant

    t = Tenant.objects.get(pk=tenant_schema.pk)
    t.late_fee_type, t.late_fee_fixed_amount = 'fixed', Money(D('700.00'), 'DOP')
    t.late_fee_frequency, t.grace_period_days = 'one_time', 0
    t.save()

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '500.00')])
    assert resp.status_code == 201, resp.content

    call_command('calculate_late_fees', tenant=t.schema_name, stdout=StringIO())

    vista = cliente.post('/api/loans/payments/preview/', {'loan': str(prototipo.id)}, format='json')
    assert vista.data['cuotas'][0]['mora'] == '200.00'


# ---------------------------------------------------------------------------
# Anular
# ---------------------------------------------------------------------------


def _condonada(cliente, admin_user, prototipo, reloj, numero=3, monto='500.00'):
    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, numero, monto)])
    assert resp.status_code == 201, resp.content
    reloj.avanzar(30)  # el mismo código no sirve dos veces
    return resp.json()['waivers'][0]['id']


def test_anular_reabre_la_cuota_y_audita(cliente, auth_client, admin_user, prototipo, reloj):
    from apps.audit.models import AuditLog
    from apps.loans.models import LateFeeWaiver

    waiver_id = _condonada(cliente, admin_user, prototipo, reloj)
    _pago_ok(auth_client, prototipo, '5100.00')
    assert _cuota(prototipo, 3).status == 'paid'

    resp = _anular(cliente, prototipo, waiver_id, admin_user, reloj)

    assert resp.status_code == 200, resp.content
    data = resp.json()
    assert data['waiver']['voided_at'] is not None
    assert data['waiver']['void_reason'] == 'Condonada por error'
    assert data['waiver']['voided_by']['id'] == cliente.user.id
    assert data['loan']['mora_pendiente'] == '1000.00'
    tres = _cuota(prototipo, 3)
    assert tres.late_fee_waived == Money(D('0.00'), 'DOP')
    assert tres.status == 'overdue'
    waiver = LateFeeWaiver.objects.get(pk=waiver_id)
    assert waiver.voided_by == cliente.user
    log = AuditLog.objects.get(action='late_fee_waive_void')
    assert log.object_id == str(prototipo.id)
    assert log.extra_data['waiver_id'] == waiver_id
    assert log.extra_data['reason'] == 'Condonada por error'
    assert log.extra_data['authorized_by']['id'] == admin_user.id


def test_anular_reabre_el_prestamo_saldado(cliente, auth_client, admin_user, prototipo, reloj, politica):
    _saldado_salvo_la_mora(auth_client, prototipo, politica)
    resp = _condonar(cliente, prototipo, admin_user, reloj)
    assert resp.status_code == 201
    prototipo.refresh_from_db()
    assert prototipo.status == 'paid'
    reloj.avanzar(30)

    resp = _anular(cliente, prototipo, resp.json()['waivers'][0]['id'], admin_user, reloj)

    assert resp.status_code == 200, resp.content
    prototipo.refresh_from_db()
    assert prototipo.status == 'active'
    assert _cuota(prototipo, 3).status == 'overdue'
    assert resp.json()['loan']['mora_pendiente'] == '500.00'


def test_anular_dos_veces_da_400(cliente, admin_user, prototipo, reloj):
    waiver_id = _condonada(cliente, admin_user, prototipo, reloj)
    assert _anular(cliente, prototipo, waiver_id, admin_user, reloj).status_code == 200
    reloj.avanzar(30)

    resp = _anular(cliente, prototipo, waiver_id, admin_user, reloj)

    assert resp.status_code == 400
    assert resp.json() == {'detail': 'La condonación ya está anulada.'}


def test_anular_exige_motivo_y_codigo(cliente, admin_user, prototipo, reloj):
    from apps.loans.models import LateFeeWaiver

    waiver_id = _condonada(cliente, admin_user, prototipo, reloj)

    resp = _anular(cliente, prototipo, waiver_id, admin_user, reloj, reason=' ')
    assert resp.status_code == 400
    assert resp.json() == {'reason': ['Indica el motivo de la anulación.']}

    resp = _anular(cliente, prototipo, waiver_id, admin_user, reloj, code=_malo(admin_user, reloj))
    assert resp.status_code == 400
    assert resp.json() == {'code': ['Código incorrecto. Quedan 2 intentos.']}
    assert LateFeeWaiver.objects.get(pk=waiver_id).voided_at is None


def test_anular_condonacion_de_otro_prestamo_da_404(cliente, admin_user, prototipo, active_loan, reloj):
    waiver_id = _condonada(cliente, admin_user, prototipo, reloj)

    resp = _anular(cliente, active_loan, waiver_id, admin_user, reloj)

    assert resp.status_code == 404


def test_anular_exige_late_fees_waive(api_client, user_factory, cliente, admin_user, prototipo, reloj):
    waiver_id = _condonada(cliente, admin_user, prototipo, reloj)
    api_client.force_authenticate(user=user_factory(role='cashier'))

    resp = _anular(api_client, prototipo, waiver_id, admin_user, reloj)

    assert resp.status_code == 403
    assert resp.json()['required_permission'] == 'late_fees.waive'


def test_la_condonacion_no_se_borra(cliente, admin_user, prototipo, reloj):
    from django.db.models import RestrictedError

    from apps.loans.models import LoanSchedule

    _condonada(cliente, admin_user, prototipo, reloj)

    with pytest.raises(RestrictedError):
        LoanSchedule.objects.filter(pk=_cuota(prototipo, 3).pk).delete()


# ---------------------------------------------------------------------------
# Lista
# ---------------------------------------------------------------------------


def test_lista_de_condonaciones(cliente, admin_user, prototipo, reloj, user_factory, api_client):
    anulada = _condonada(cliente, admin_user, prototipo, reloj, numero=3, monto='100.00')
    assert _anular(cliente, prototipo, anulada, admin_user, reloj).status_code == 200
    reloj.avanzar(30)
    vigente = _condonada(cliente, admin_user, prototipo, reloj, numero=4, monto='50.00')

    api_client.force_authenticate(user=user_factory(role='viewer'))  # loans.view
    resp = api_client.get(f'/api/loans/{prototipo.id}/late-fee-waivers/')

    assert resp.status_code == 200, resp.content
    filas = {f['id']: f for f in resp.json()}
    assert set(filas) == {anulada, vigente}
    assert filas[vigente]['amount'] == '50.00' and filas[vigente]['voided_at'] is None
    assert filas[anulada]['voided_at'] is not None
    assert set(filas[vigente]) == {
        'id', 'loan', 'schedule', 'installment_number', 'amount', 'currency', 'reason', 'authorized_by',
        'created_by', 'created_at', 'voided_at', 'voided_by', 'void_reason',
    }


# ---------------------------------------------------------------------------
# Autorizadores
# ---------------------------------------------------------------------------


def test_autorizadores_con_late_fees_waive_sin_payments_void(api_client, user_factory, tenant_schema):
    from apps.users.models import Role

    rol = Role.objects.create(
        tenant=tenant_schema, key='condonador', name='Condonador', permissions=['late_fees.waive'],
    )
    assert rol.permissions == ['late_fees.waive']
    api_client.force_authenticate(user=user_factory(role='condonador'))

    resp = api_client.get('/api/users/authorizers/')

    assert resp.status_code == 200, resp.content


def test_permiso_late_fees_waive_en_el_catalogo():
    from apps.users.permissions_catalog import CODE_LABELS, DEFAULT_ROLE_PERMISSIONS

    assert CODE_LABELS['late_fees.waive'] == 'Condonar mora'
    con_void = {r for r, c in DEFAULT_ROLE_PERMISSIONS.items() if 'payments.void' in c}
    con_waive = {r for r, c in DEFAULT_ROLE_PERMISSIONS.items() if 'late_fees.waive' in c}
    assert con_waive == con_void


def test_la_migracion_da_condonar_mora_a_los_roles_con_payments_void(tenant_schema):
    import importlib

    from django.apps import apps

    from apps.users.models import Role

    migracion = importlib.import_module('apps.users.migrations.0012_late_fees_waive')
    con_void = Role.objects.create(
        tenant=tenant_schema, key='anula', name='Anula', permissions=['payments.void'],
    )
    sin_void = Role.objects.create(
        tenant=tenant_schema, key='mira', name='Mira', permissions=['loans.view'],
    )

    migracion.dar_condonar_mora(apps, None)
    migracion.dar_condonar_mora(apps, None)  # idempotente

    con_void.refresh_from_db()
    sin_void.refresh_from_db()
    assert con_void.permissions == ['late_fees.waive', 'payments.void']
    assert sin_void.permissions == ['loans.view']


# ---------------------------------------------------------------------------
# Estado del préstamo, reverso de pagos y cuotas castigadas
# ---------------------------------------------------------------------------

MENSAJE_ESTADO = 'Este préstamo no admite condonar mora en su estado actual.'


@pytest.mark.parametrize('estado', ['pending', 'approved', 'paid', 'written_off', 'rejected'])
def test_no_se_condona_mora_en_un_prestamo_cerrado_o_sin_desembolsar(
    cliente, admin_user, prototipo, reloj, estado,
):
    from apps.loans.models import LateFeeWaiver, Loan

    Loan.objects.filter(pk=prototipo.pk).update(status=estado)

    resp = _condonar(cliente, prototipo, admin_user, reloj)

    assert resp.status_code == 400, resp.content
    assert resp.json()['detail'] == MENSAJE_ESTADO
    assert not LateFeeWaiver.objects.exists()
    assert _fallos(admin_user) is None  # no gastó el código ni contó fallo


def test_se_condona_en_un_prestamo_en_mora_defaulted(cliente, admin_user, prototipo, reloj):
    from apps.loans.models import Loan

    Loan.objects.filter(pk=prototipo.pk).update(status='defaulted')

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '100.00')])

    assert resp.status_code == 201, resp.content


def test_anular_en_un_prestamo_saldado_sigue_funcionando(
    cliente, auth_client, admin_user, prototipo, reloj, politica,
):
    _saldado_salvo_la_mora(auth_client, prototipo, politica)
    resp = _condonar(cliente, prototipo, admin_user, reloj)
    assert resp.status_code == 201
    prototipo.refresh_from_db()
    assert prototipo.status == 'paid'
    reloj.avanzar(30)

    anulada = _anular(cliente, prototipo, resp.json()['waivers'][0]['id'], admin_user, reloj)

    assert anulada.status_code == 200, anulada.content
    prototipo.refresh_from_db()
    assert prototipo.status == 'active'


def test_revertir_un_pago_despues_de_condonar_deja_la_condonacion(cliente, admin_user, prototipo, reloj):
    from apps.loans.models import LateFeeWaiver

    assert _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 3, '200.00')]).status_code == 201
    reloj.avanzar(30)
    pago = _pago_ok(cliente, prototipo, '5400.00')  # 300 de mora + 1,350 + 3,750 de la cuota 3 y 0 a la 4
    tres = _cuota(prototipo, 3)
    assert (tres.status, tres.late_fee_paid) == ('paid', Money(D('300.00'), 'DOP'))

    resp = cliente.post(
        f'/api/loans/payments/{pago.id}/reverse/',
        {'reason': 'Error de digitación', 'authorizer_id': admin_user.id, 'code': _codigo(admin_user, reloj)},
        format='json',
    )

    assert resp.status_code == 200, resp.content
    waiver = LateFeeWaiver.objects.get()
    assert waiver.voided_at is None
    tres = _cuota(prototipo, 3)
    assert tres.late_fee_waived == Money(D('200.00'), 'DOP')
    assert tres.late_fee_paid == Money(D('0.00'), 'DOP')
    assert tres.status == 'overdue'
    detalle = cliente.get(f'/api/loans/{prototipo.id}/').json()
    assert D(str(detalle['late_fees'])) == D('800.00')  # 300 de la cuota 3 + 500 de la 4


def test_cuota_castigada_no_se_condona(cliente, admin_user, prototipo, reloj):
    from apps.loans.models import LateFeeWaiver

    prototipo.payment_schedules.filter(installment_number=4).update(status='written_off')

    resp = _condonar(cliente, prototipo, admin_user, reloj, items=[_item(prototipo, 4, '100.00')])

    assert resp.status_code == 400, resp.content
    assert resp.json()['items'][0]['amount'] == ['La mora pendiente de la cuota 4 es RD$ 0.00.']
    assert not LateFeeWaiver.objects.exists()
