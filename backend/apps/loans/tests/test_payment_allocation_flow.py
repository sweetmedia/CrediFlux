"""F3b-1 · Task 3: el alta de pagos usa el reparto y las cuotas salen de las líneas.

Préstamo del prototipo (`payments-new.html`): 45,000 flat 3 %, 12 × (3,750 + 1,350);
cuotas 1–2 pagadas por la API, 3–4 vencidas con 500 de mora cada una, la 5 es la
siguiente. Atajos: ponerse al día 11,200, cuota más vieja 5,600, saldar 46,600 (con el
mínimo de 6 cuotas al saldar de su contrato: 3, 4 y 5 a cubrir + 6, 7 y 8 completas + capital de 9–12;
sin el mínimo serían 42,550).
"""

from datetime import timedelta
from decimal import Decimal

import pytest
from dateutil.relativedelta import relativedelta
from django.utils import timezone
from moneyed import Money

D = Decimal


def _pagar(client, loan, amount, **extra):
    body = {
        'loan': str(loan.id),
        'amount': str(amount),
        'amount_currency': 'DOP',
        'payment_method': 'cash',
        'payment_date': str(timezone.localdate()),
    }
    body.update(extra)
    return client.post('/api/loans/payments/', body, format='json')


def _pago_ok(client, loan, amount, **extra):
    from apps.loans.models import LoanPayment

    response = _pagar(client, loan, amount, **extra)
    assert response.status_code == 201, response.content
    return LoanPayment.objects.filter(loan=loan).latest('created_at')


def _cuota(loan, numero):
    return loan.payment_schedules.get(installment_number=numero)


def _lineas(pago):
    return [
        (
            a.schedule.installment_number,
            a.kind,
            a.late_fee_paid.amount,
            a.interest_paid.amount,
            a.principal_paid.amount,
            a.interest_waived.amount,
        )
        for a in pago.allocations.select_related('schedule').order_by('created_at', 'schedule__installment_number')
    ]


def _pendiente_de_cuotas(loan):
    return sum(
        (
            max(s.total_amount.amount - s.paid_amount.amount - s.interest_waived.amount, D('0'))
            for s in loan.payment_schedules.all()
        ),
        D('0'),
    )


@pytest.fixture
def politica(tenant_schema):
    """Restaura la política de reparto de la financiera al terminar."""
    campos = (
        'payment_concept_order', 'payment_allocation_mode', 'payment_excess_mode',
        'early_payoff_min_installments',
    )
    antes = {c: getattr(tenant_schema, c) for c in campos}

    def cambiar(**valores):
        for campo, valor in valores.items():
            setattr(tenant_schema, campo, valor)
        tenant_schema.save()

    yield cambiar
    for campo, valor in antes.items():
        setattr(tenant_schema, campo, valor)
    tenant_schema.save()


@pytest.fixture
def prototipo(loan_factory, auth_client):
    from apps.loans.views import LoanViewSet

    hoy = timezone.localdate()
    primera = hoy - relativedelta(months=3) - timedelta(days=10)  # 1–4 vencidas, 5 futura
    loan = loan_factory(
        principal_amount=Money(D('45000.00'), 'DOP'),
        interest_rate=D('3.00'),
        interest_type='flat',
        term_months=12,
        disbursement_date=primera - relativedelta(months=1),
        first_payment_date=primera,
    )
    loan.status = 'active'
    loan.early_payoff_min_installments = 6  # su pagaré trae SEXTO con 6 cuotas
    loan.save()
    LoanViewSet()._generate_payment_schedule(loan)
    loan.refresh_from_db()
    for s in loan.payment_schedules.all():
        assert (s.principal_amount.amount, s.interest_amount.amount) == (D('3750.00'), D('1350.00'))

    _pago_ok(auth_client, loan, '5100.00')
    _pago_ok(auth_client, loan, '5100.00')
    loan.payment_schedules.filter(installment_number__in=[3, 4]).update(
        late_fee_amount=Money(D('500.00'), 'DOP')
    )
    loan.refresh_from_db()
    assert _cuota(loan, 1).status == 'paid' and _cuota(loan, 2).status == 'paid'
    return loan


def test_alta_guarda_lineas_por_cuota(auth_client, prototipo):
    pago = _pago_ok(auth_client, prototipo, '11200.00')

    assert _lineas(pago) == [
        (3, 'cuota', D('500.00'), D('1350.00'), D('3750.00'), D('0.00')),
        (4, 'cuota', D('500.00'), D('1350.00'), D('3750.00'), D('0.00')),
    ]
    assert pago.late_fee_paid == Money(D('1000.00'), 'DOP')
    assert pago.interest_paid == Money(D('2700.00'), 'DOP')
    assert pago.principal_paid == Money(D('7500.00'), 'DOP')
    assert pago.schedule == _cuota(prototipo, 3)
    for numero in (3, 4):
        cuota = _cuota(prototipo, numero)
        assert cuota.status == 'paid'
        assert cuota.paid_amount == Money(D('5100.00'), 'DOP')
        assert cuota.late_fee_paid == Money(D('500.00'), 'DOP')
    assert _cuota(prototipo, 5).status == 'pending'


def test_alta_mayor_que_saldar_da_400(auth_client, prototipo):
    from apps.cashbox.models import CashMovement
    from apps.loans.models import LoanPayment

    pagos = LoanPayment.objects.count()
    movimientos = CashMovement.objects.count()

    response = _pagar(auth_client, prototipo, '50000.00')

    assert response.status_code == 400, response.content
    assert str(response.data['amount'][0]) == 'El monto supera lo que se debe para saldar: RD$ 46,600.00.'
    assert LoanPayment.objects.count() == pagos
    assert CashMovement.objects.count() == movimientos


def test_saldar_deja_el_prestamo_pagado(auth_client, prototipo):
    pago = _pago_ok(auth_client, prototipo, '46600.00')
    prototipo.refresh_from_db()

    assert prototipo.status == 'paid'
    assert prototipo.outstanding_balance == Money(D('0.00'), 'DOP')
    # 6, 7 y 8 completan el mínimo de 6 cuotas al saldar: se cobran con su interés.
    for numero in range(5, 9):
        cuota = _cuota(prototipo, numero)
        assert cuota.status == 'paid', numero
        assert cuota.interest_waived == Money(D('0.00'), 'DOP')
        assert cuota.paid_amount == Money(D('5100.00'), 'DOP')
    for numero in range(9, 13):
        cuota = _cuota(prototipo, numero)
        assert cuota.status == 'paid', numero
        assert cuota.interest_waived == Money(D('1350.00'), 'DOP')
        assert cuota.paid_amount == Money(D('3750.00'), 'DOP')
    assert pago.principal_paid == Money(D('3750.00') * 10, 'DOP')
    assert pago.interest_paid == Money(D('1350.00') * 6, 'DOP')


def test_saldar_sin_minimo_condona_desde_la_6(auth_client, prototipo, politica):
    prototipo.early_payoff_min_installments = 0  # contrato sin la cláusula SEXTO
    prototipo.save(update_fields=['early_payoff_min_installments'])
    pago = _pago_ok(auth_client, prototipo, '42550.00')
    prototipo.refresh_from_db()

    assert prototipo.status == 'paid'
    for numero in range(6, 13):
        assert _cuota(prototipo, numero).interest_waived == Money(D('1350.00'), 'DOP')
    assert pago.interest_paid == Money(D('1350.00') * 3, 'DOP')


def test_abonar_todo_el_capital_no_condona_las_protegidas(auth_client, prototipo):
    # 42,550 saldaba antes del mínimo; ahora paga 6 y 7 (de la más vieja a la más
    # nueva), deja la 8 con capital pendiente y no condona 6–8.
    _pago_ok(auth_client, prototipo, '42550.00')
    prototipo.refresh_from_db()

    assert prototipo.status == 'active'
    for numero in (6, 7, 8):
        assert _cuota(prototipo, numero).interest_waived == Money(D('0.00'), 'DOP')
    assert _cuota(prototipo, 6).status == 'paid'
    assert _cuota(prototipo, 7).status == 'paid'
    assert _cuota(prototipo, 8).status != 'paid'


def test_revertir_pago_intermedio(auth_client, prototipo, autorizacion_reverso):
    a = _pago_ok(auth_client, prototipo, '5600.00')
    b = _pago_ok(auth_client, prototipo, '5600.00')
    assert [n for n, *_ in _lineas(a)] == [3]
    assert [n for n, *_ in _lineas(b)] == [4]

    response = auth_client.post(
        f'/api/loans/payments/{a.id}/reverse/',
        {'reason': 'Error de digitación', **autorizacion_reverso()},
        format='json',
    )
    assert response.status_code == 200, response.content

    prototipo.refresh_from_db()
    tres = _cuota(prototipo, 3)
    assert tres.status == 'overdue'
    assert tres.paid_amount == Money(D('0.00'), 'DOP')
    assert tres.late_fee_paid == Money(D('0.00'), 'DOP')
    assert _lineas(b) == [(4, 'cuota', D('500.00'), D('1350.00'), D('3750.00'), D('0.00'))]
    assert _cuota(prototipo, 4).status == 'paid'
    assert prototipo.outstanding_balance.amount == _pendiente_de_cuotas(prototipo)
    assert prototipo.outstanding_balance == Money(D('5100.00') * 9, 'DOP')


def test_revertir_un_abono_devuelve_el_interes_condonado(auth_client, prototipo, autorizacion_reverso):
    pago = _pago_ok(auth_client, prototipo, '42550.00')
    response = auth_client.post(
        f'/api/loans/payments/{pago.id}/reverse/',
        {'reason': 'Error', **autorizacion_reverso()},
        format='json',
    )
    assert response.status_code == 200, response.content

    prototipo.refresh_from_db()
    doce = _cuota(prototipo, 12)
    assert doce.interest_waived == Money(D('0.00'), 'DOP')
    assert doce.status == 'pending'
    assert prototipo.status == 'active'
    assert prototipo.outstanding_balance == Money(D('5100.00') * 10, 'DOP')


def test_pagos_seguidos_ven_el_reparto_anterior(auth_client, prototipo):
    primero = _pago_ok(auth_client, prototipo, '5600.00')
    segundo = _pago_ok(auth_client, prototipo, '5600.00')

    assert [n for n, *_ in _lineas(primero)] == [3]
    assert [n for n, *_ in _lineas(segundo)] == [4]
    assert segundo.schedule == _cuota(prototipo, 4)


def test_alta_respeta_la_politica_de_la_financiera(auth_client, prototipo, politica):
    politica(payment_allocation_mode='por_concepto')

    pago = _pago_ok(auth_client, prototipo, '3000.00')

    assert _lineas(pago) == [
        (3, 'cuota', D('500.00'), D('1350.00'), D('0.00'), D('0.00')),
        (4, 'cuota', D('500.00'), D('650.00'), D('0.00'), D('0.00')),
    ]


def test_cambiar_la_politica_no_toca_pagos_viejos(auth_client, prototipo, politica):
    primero = _pago_ok(auth_client, prototipo, '3000.00')
    antes = _lineas(primero)
    assert antes == [(3, 'cuota', D('500.00'), D('1350.00'), D('1150.00'), D('0.00'))]

    politica(payment_allocation_mode='por_concepto')
    segundo = _pago_ok(auth_client, prototipo, '3000.00')

    assert _lineas(primero) == antes
    # Por concepto: primero la mora que falta (la de la 4), luego los intereses (4 y 5).
    assert _lineas(segundo) == [
        (4, 'cuota', D('500.00'), D('1350.00'), D('0.00'), D('0.00')),
        (5, 'cuota', D('0.00'), D('1150.00'), D('0.00'), D('0.00')),
    ]


def test_schedule_explicito_no_salta_la_mas_vieja(auth_client, prototipo):
    cinco = _cuota(prototipo, 5)

    pago = _pago_ok(auth_client, prototipo, '5600.00', schedule=str(cinco.id))

    assert [n for n, *_ in _lineas(pago)] == [3]
    assert pago.schedule == _cuota(prototipo, 3)
    assert _cuota(prototipo, 5).paid_amount == Money(D('0.00'), 'DOP')


def test_cuota_castigada_no_recibe_reparto(auth_client, prototipo):
    prototipo.payment_schedules.filter(installment_number=3).update(status='written_off')

    pago = _pago_ok(auth_client, prototipo, '5600.00')

    assert [n for n, *_ in _lineas(pago)] == [4]
    assert _cuota(prototipo, 3).status == 'written_off'


def test_pago_pendiente_se_reparte_al_confirmar(auth_client, prototipo):
    pendiente = _pago_ok(auth_client, prototipo, '5600.00', status='pending')
    assert list(pendiente.allocations.all()) == []
    assert _cuota(prototipo, 3).status == 'overdue'

    otro = _pago_ok(auth_client, prototipo, '5600.00')
    assert [n for n, *_ in _lineas(otro)] == [3]

    response = auth_client.post(f'/api/loans/payments/{pendiente.id}/confirm/', {}, format='json')
    assert response.status_code == 200, response.content
    pendiente.refresh_from_db()
    assert [n for n, *_ in _lineas(pendiente)] == [4]
    assert pendiente.schedule == _cuota(prototipo, 4)
    assert _cuota(prototipo, 4).status == 'paid'


def test_confirmar_un_pendiente_que_ya_excede_da_400(auth_client, prototipo):
    pendiente = _pago_ok(auth_client, prototipo, '46600.00', status='pending')
    _pago_ok(auth_client, prototipo, '5600.00')

    response = auth_client.post(f'/api/loans/payments/{pendiente.id}/confirm/', {}, format='json')

    assert response.status_code == 400, response.content
    # Pagada la 3: cubre 4 y 5, protege 6–9 y suma el capital de 10–12.
    assert response.data['amount'] == ['El monto supera lo que se debe para saldar: RD$ 42,350.00.']
    pendiente.refresh_from_db()
    assert pendiente.status == 'pending'
    assert list(pendiente.allocations.all()) == []


def test_cuota_pagada_con_interes_condonado_no_tiene_saldo(auth_client, prototipo):
    _pago_ok(auth_client, prototipo, '46600.00')

    doce = _cuota(prototipo, 12)
    assert doce.status == 'paid'
    assert doce.balance == Money(D('0.00'), 'DOP')
    assert sum((s.balance.amount for s in prototipo.payment_schedules.all()), D('0')) == D('0')

    response = auth_client.get(f'/api/loans/schedules/{doce.id}/')
    assert response.status_code == 200, response.content
    assert D(str(response.data['balance'])) == D('0.00')


def test_saldo_de_cuota_con_abono_parcial(auth_client, prototipo):
    _pago_ok(auth_client, prototipo, '11200.00')  # 3 y 4
    _pago_ok(auth_client, prototipo, '5200.00')  # la 5 y 100 de abono parcial a la 12

    doce = _cuota(prototipo, 12)
    assert doce.interest_waived == Money(D('0.00'), 'DOP')
    assert doce.balance == Money(D('5000.00'), 'DOP')


def test_cuota_con_mora_pendiente_no_queda_pagada(auth_client, prototipo, politica):
    # Con la mora al final, 5,100 cubren interés y capital de la 3 y dejan su mora.
    politica(payment_concept_order='interest,principal,late_fee')
    pago = _pago_ok(auth_client, prototipo, '5100.00')

    assert _lineas(pago) == [(3, 'cuota', D('0.00'), D('1350.00'), D('3750.00'), D('0.00'))]
    cuota = _cuota(prototipo, 3)
    assert cuota.late_fee_paid == Money(D('0.00'), 'DOP')
    assert cuota.status == 'overdue'
    assert cuota.paid_date is None

    # La mora que falta se cobra primero en el siguiente pago y entonces sí queda pagada.
    _pago_ok(auth_client, prototipo, '500.00')
    assert _cuota(prototipo, 3).status == 'paid'


def test_prestamo_con_mora_pendiente_no_queda_saldado(auth_client, prototipo):
    from apps.loans.signals import reconcile_loan_from_payments

    _pago_ok(auth_client, prototipo, '46600.00')
    prototipo.refresh_from_db()
    assert prototipo.status == 'paid'

    # Una mora cargada después sobre una cuota ya cubierta reabre la cuota y el préstamo.
    prototipo.payment_schedules.filter(installment_number=12).update(
        late_fee_amount=Money(D('200.00'), 'DOP')
    )
    reconcile_loan_from_payments(prototipo)
    prototipo.refresh_from_db()

    assert _cuota(prototipo, 12).status != 'paid'
    assert prototipo.status == 'active'


def test_borrar_prestamo_con_pagos_repartidos(auth_client, prototipo):
    """Las líneas no estorban al borrar: lo que impide borrar un préstamo con pagos es
    `LoanPayment.loan` (PROTECT, de siempre); borrados los pagos (como hace
    `seed_demo_data --reset`) sus líneas se van con ellos y el préstamo se borra."""
    from django.db.models import ProtectedError

    from apps.loans.models import Loan, LoanPayment, LoanSchedule, PaymentAllocation

    assert PaymentAllocation.objects.filter(payment__loan=prototipo).exists()

    with pytest.raises(ProtectedError) as exc:
        prototipo.delete()
    assert {type(o) for o in exc.value.protected_objects} == {LoanPayment}

    LoanPayment.objects.filter(loan=prototipo).delete()
    prototipo.delete()
    assert not Loan.objects.filter(pk=prototipo.pk).exists()
    assert not LoanSchedule.objects.filter(loan_id=prototipo.pk).exists()


def test_no_se_borra_una_cuota_con_lineas(auth_client, prototipo):
    from django.db.models import RestrictedError

    with pytest.raises(RestrictedError):
        _cuota(prototipo, 1).delete()


def test_alta_con_fecha_futura_da_400(auth_client, prototipo):
    from apps.loans.models import LoanPayment

    antes = LoanPayment.objects.filter(loan=prototipo).count()
    manana = timezone.localdate() + timedelta(days=1)
    response = _pagar(auth_client, prototipo, '5600.00', payment_date=str(manana))

    assert response.status_code == 400, response.content
    assert response.data['payment_date'] == ['La fecha del pago no puede ser futura.']
    assert LoanPayment.objects.filter(loan=prototipo).count() == antes
    # Hoy sigue valiendo.
    assert _pagar(auth_client, prototipo, '5600.00').status_code == 201


def test_preview_con_fecha_futura_da_400(auth_client, prototipo):
    manana = timezone.localdate() + timedelta(days=1)
    response = auth_client.post(
        '/api/loans/payments/preview/',
        {'loan': str(prototipo.id), 'payment_date': str(manana)},
        format='json',
    )

    assert response.status_code == 400, response.content
    assert response.data['payment_date'] == ['La fecha del pago no puede ser futura.']
