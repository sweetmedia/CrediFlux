"""F3b-2 · Task 1: servicio de cartera del dashboard de Gerencia (`services/portfolio.py`).

Todos los préstamos son flat de 12,000 al 2 % mensual en 12 cuotas: cada cuota es
1,000 de capital + 240 de interés = 1,240. Los pagos se registran por la API
(`POST /api/loans/payments/`) para que existan las líneas (`PaymentAllocation`).

Escenario de cartera (`cartera_escenario`), con «hoy» = la fecha local de la financiera:

- A al día: 1ª cuota hace 20 días, pagada ese día (1,240). Desembolsado hoy (cliente nuevo
  del mes). Capital pendiente 11,000. Tipo personal.
- B con 20 días: 1ª cuota hace 20 días, sin pagar, con 100 de mora. Desembolsado hoy, pero
  su cliente ya tuvo E (hace 2 años): no es cliente nuevo. 12,000. Tipo negocio.
- C con 45 días: sin pagos. 12,000. Tipo negocio. Mismo cliente que D.
- D con 100 días: `defaulted`, sin pagos. 12,000. Tipo vehículo.
- E pagado (`paid`), cliente de B: fuera de la cartera.
- F castigado (préstamo y cuotas `written_off`): fuera de la cartera.
- G con condonación: 1ª cuota hace 10 días con 300 de mora condonada y pagada (1,240) hoy;
  su cuota 12 está castigada. Capital pendiente 12,000 − 1,000 − 1,000 = 10,000. Al día.
  Tipo personal.

Cartera bruta = 11,000 + 12,000 + 12,000 + 12,000 + 10,000 = 57,000.
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from dateutil.relativedelta import relativedelta
from django.utils import timezone
from moneyed import Money

D = Decimal


def _pago(client, loan, amount, fecha):
    from apps.loans.models import LoanPayment

    response = client.post('/api/loans/payments/', {
        'loan': str(loan.id),
        'amount': str(amount),
        'amount_currency': 'DOP',
        'payment_method': 'cash',
        'payment_date': str(fecha),
    }, format='json')
    assert response.status_code == 201, response.content
    return LoanPayment.objects.filter(loan=loan).latest('created_at')


def _cuota(loan, numero):
    return loan.payment_schedules.get(installment_number=numero)


def _revertir(pago):
    """Lo mismo que hace `LoanPaymentViewSet.reverse` con el estado del pago."""
    from apps.loans.signals import reconcile_loan_from_payments

    pago.status = 'reversed'
    pago.save(update_fields=['status', 'updated_at'])
    reconcile_loan_from_payments(pago.loan)


def _condonar_mora(loan, numero, monto):
    from apps.loans.models import LateFeeWaiver
    from apps.loans.signals import reconcile_loan_from_payments

    LateFeeWaiver.objects.create(
        loan=loan, schedule=_cuota(loan, numero), amount=Money(D(monto), 'DOP'), reason='Prueba',
    )
    reconcile_loan_from_payments(loan)


@pytest.fixture
def prestamo(loan_factory):
    from apps.loans.models import Loan
    from apps.loans.views import LoanViewSet

    def _crear(primera, *, status='active', desembolso=None, loan_type='personal', customer=None):
        loan = loan_factory(
            principal_amount=Money(D('12000.00'), 'DOP'),
            interest_rate=D('2.00'),
            interest_type='flat',
            term_months=12,
            loan_type=loan_type,
            disbursement_date=primera - relativedelta(months=1),
            first_payment_date=primera,
            **({'customer': customer} if customer else {}),
        )
        loan.status = 'active'
        loan.save()
        LoanViewSet()._generate_payment_schedule(loan)
        Loan.objects.filter(pk=loan.pk).update(
            status=status, disbursement_date=desembolso or primera - relativedelta(months=1),
        )
        loan.refresh_from_db()
        for s in loan.payment_schedules.all():
            assert (s.principal_amount.amount, s.interest_amount.amount) == (D('1000.00'), D('240.00'))
        return loan

    return _crear


@pytest.fixture
def cartera_escenario(prestamo, auth_client, policy):
    hoy = timezone.localdate()

    a = prestamo(hoy - timedelta(days=20), desembolso=hoy)
    _pago(auth_client, a, '1240.00', hoy - timedelta(days=20))

    e = prestamo(hoy - relativedelta(years=2), status='paid', desembolso=hoy - relativedelta(years=2))
    b = prestamo(hoy - timedelta(days=20), desembolso=hoy, loan_type='business', customer=e.customer)
    b.payment_schedules.filter(installment_number=1).update(late_fee_amount=Money(D('100.00'), 'DOP'))

    c = prestamo(hoy - timedelta(days=45), loan_type='business')
    d = prestamo(hoy - timedelta(days=100), status='defaulted', loan_type='auto', customer=c.customer)

    f = prestamo(hoy - timedelta(days=200), status='written_off')
    f.payment_schedules.update(status='written_off')

    g = prestamo(hoy - timedelta(days=10))
    g.payment_schedules.filter(installment_number=12).update(status='written_off')
    g.payment_schedules.filter(installment_number=1).update(late_fee_amount=Money(D('300.00'), 'DOP'))
    _condonar_mora(g, 1, '300.00')
    _pago(auth_client, g, '1240.00', hoy)

    for loan in (a, b, c, d, e, f, g):
        loan.refresh_from_db()
    assert _cuota(a, 1).status == 'paid' and _cuota(g, 1).status == 'paid'
    assert (a.status, d.status, e.status, f.status, g.status) == ('active', 'defaulted', 'paid', 'written_off', 'active')
    return {'hoy': hoy, 'A': a, 'B': b, 'C': c, 'D': d, 'E': e, 'F': f, 'G': g}


@pytest.fixture
def cobro_escenario(prestamo, auth_client, policy):
    """Préstamo Z para el exigible y el cobrado del mes en curso.

    inicio = 1º del mes de hoy; fin = hoy. Cuota 1 vence inicio − 1 mes (con 100 de mora),
    cuota 2 vence el día `inicio` (≤ hoy), cuota 3 el mes que viene (fuera del periodo).
    - Pago 1: 500 el día inicio − 5 (antes del periodo) → cuota 1: mora 100, interés 240,
      capital 160.
    - Pago 2: 1,000 el día `inicio` (dentro) → cuota 1: capital 840; cuota 2: interés 160.
    """
    from apps.loans.services.portfolio import periodo

    hoy = timezone.localdate()
    inicio, fin = periodo('month', hoy)
    z = prestamo(inicio - relativedelta(months=1), desembolso=inicio - relativedelta(months=2))
    z.payment_schedules.filter(installment_number=1).update(late_fee_amount=Money(D('100.00'), 'DOP'))
    antes = _pago(auth_client, z, '500.00', inicio - timedelta(days=5))
    dentro = _pago(auth_client, z, '1000.00', inicio)
    lineas = sorted(
        (a.schedule.installment_number, a.late_fee_paid.amount, a.interest_paid.amount, a.principal_paid.amount)
        for a in dentro.allocations.select_related('schedule')
    )
    assert lineas == [(1, D('0.00'), D('0.00'), D('840.00')), (2, D('0.00'), D('160.00'), D('0.00'))]
    return {'hoy': hoy, 'inicio': inicio, 'fin': fin, 'Z': z, 'antes': antes, 'dentro': dentro}


def test_periodos():
    from apps.loans.services.portfolio import periodo

    hoy = date(2026, 12, 4)  # viernes
    assert periodo('today', hoy) == (hoy, hoy)
    assert periodo('week', hoy) == (date(2026, 11, 30), date(2026, 12, 6))  # lunes a domingo
    assert periodo('month', hoy) == (date(2026, 12, 1), date(2026, 12, 31))
    assert periodo('quarter', hoy) == (date(2026, 10, 1), date(2026, 12, 31))
    assert periodo('quarter', date(2026, 2, 28)) == (date(2026, 1, 1), date(2026, 3, 31))
    assert periodo('month', date(2028, 2, 10)) == (date(2028, 2, 1), date(2028, 2, 29))
    with pytest.raises(ValueError):
        periodo('year', hoy)


def test_cartera_bruta_es_capital_pendiente(cartera_escenario):
    from apps.loans.services.portfolio import cartera

    # Bruta = A 11,000 + B 12,000 + C 12,000 + D 12,000 + G 10,000 = 57,000 (sin interés, sin
    # la mora de B; E pagado y F castigado fuera; la cuota 12 castigada de G fuera).
    # Préstamos activos o en mora: A, B, C, D, G = 5; clientes: A, B, C (= D), G = 4.
    # Nuevos del mes: el cliente de A (su primer desembolso es hoy); el de B ya tuvo E.
    assert cartera(cartera_escenario['hoy']) == {
        'bruta': {'DOP': D('57000.00')},
        'prestamos': 5,
        'clientes': 4,
        'nuevos_clientes_mes': 1,
    }


def test_antiguedad_cinco_tramos(cartera_escenario):
    from apps.loans.services.portfolio import antiguedad

    filas = antiguedad(cartera_escenario['hoy'], 'DOP')

    # Al día: A 11,000 + G 10,000 = 21,000 → 21,000 / 57,000 = 36.84 % → 36.8
    # 1–30: B 12,000 → 21.05 % → 21.1; 31–60: C → 21.1; 61–90: nada; +90: D → 21.1
    assert filas == [
        {'tramo': 'al_dia', 'prestamos': 2, 'saldo': D('21000.00'), 'pct': D('36.8')},
        {'tramo': '1_30', 'prestamos': 1, 'saldo': D('12000.00'), 'pct': D('21.1')},
        {'tramo': '31_60', 'prestamos': 1, 'saldo': D('12000.00'), 'pct': D('21.1')},
        {'tramo': '61_90', 'prestamos': 0, 'saldo': D('0.00'), 'pct': D('0.0')},
        {'tramo': '90_mas', 'prestamos': 1, 'saldo': D('12000.00'), 'pct': D('21.1')},
    ]
    assert sum(f['saldo'] for f in filas) == D('57000.00')
    assert abs(sum(f['pct'] for f in filas) - D('100.0')) <= D('0.1')


def test_par_por_saldo_completo(cartera_escenario):
    from apps.loans.services.portfolio import par

    # PAR30 = C 12,000 + D 12,000 (enteros, no sólo lo vencido) = 24,000 / 57,000 = 42.1 %;
    # 2 préstamos de un mismo cliente. PAR60 y PAR90 = sólo D: 12,000 / 57,000 = 21.1 %.
    assert par(cartera_escenario['hoy'], 'DOP') == {
        30: {'pct': D('42.1'), 'saldo': D('24000.00'), 'prestamos': 2, 'clientes': 1},
        60: {'pct': D('21.1'), 'saldo': D('12000.00'), 'prestamos': 1, 'clientes': 1},
        90: {'pct': D('21.1'), 'saldo': D('12000.00'), 'prestamos': 1, 'clientes': 1},
    }


def test_por_tipo(cartera_escenario):
    from apps.loans.services.portfolio import por_tipo

    # Negocio: B + C = 24,000; Personal: A + G = 21,000; Vehículo: D = 12,000 (E y F fuera).
    assert por_tipo(cartera_escenario['hoy'], 'DOP') == [
        {'tipo': 'business', 'etiqueta': 'Negocio', 'prestamos': 2, 'saldo': D('24000.00')},
        {'tipo': 'personal', 'etiqueta': 'Personal', 'prestamos': 2, 'saldo': D('21000.00')},
        {'tipo': 'auto', 'etiqueta': 'Vehículo', 'prestamos': 1, 'saldo': D('12000.00')},
    ]


def test_eficiencia_mes(cobro_escenario):
    from apps.loans.services.portfolio import eficiencia

    # Exigible: cuota 1 = 1,240 + 100 mora − 500 pagados antes del inicio = 840;
    # cuota 2 (vence el día inicio) = 1,240; cuota 3 vence después de hoy: fuera. = 2,080.
    # Cobrado: líneas del pago de 1,000 hecho el día inicio = 840 + 160 = 1,000.
    # Eficiencia = 1,000 / 2,080 = 48.08 % → 48.1.
    assert eficiencia(cobro_escenario['inicio'], cobro_escenario['fin'], cobro_escenario['hoy'], moneda='DOP') == {
        'exigible': D('2080.00'),
        'cobrado': D('1000.00'),
        'pct': D('48.1'),
    }


def test_eficiencia_fin_no_pasa_de_hoy(cobro_escenario):
    from apps.loans.services.portfolio import eficiencia

    # Con fin dentro de 3 meses la cuota 3 (vence el mes que viene) sigue fuera: fin = hoy.
    assert eficiencia(
        cobro_escenario['inicio'], cobro_escenario['inicio'] + relativedelta(months=3), cobro_escenario['hoy'],
        moneda='DOP',
    ) == {
        'exigible': D('2080.00'),
        'cobrado': D('1000.00'),
        'pct': D('48.1'),
    }


def test_pago_revertido_no_cuenta(cobro_escenario):
    from apps.loans.services.portfolio import eficiencia

    _revertir(cobro_escenario['dentro'])

    # El exigible no cambia (sale de lo pagado antes del inicio): 2,080. El pago revertido
    # sale del cobrado: 0 → 0.0 %.
    assert eficiencia(cobro_escenario['inicio'], cobro_escenario['fin'], cobro_escenario['hoy'], moneda='DOP') == {
        'exigible': D('2080.00'),
        'cobrado': D('0.00'),
        'pct': D('0.0'),
    }

    _revertir(cobro_escenario['antes'])

    # Revertido también el de antes: cuota 1 = 1,340 entera + cuota 2 1,240 = 2,580.
    esc = cobro_escenario
    assert eficiencia(esc['inicio'], esc['fin'], esc['hoy'], moneda='DOP')['exigible'] == D('2580.00')


def test_castigadas_y_condonadas_no_cuentan(prestamo, auth_client, policy):
    from apps.loans.services.portfolio import cartera, eficiencia, periodo

    hoy = timezone.localdate()
    inicio, fin = periodo('month', hoy)
    # W: cuota 1 vence inicio − 1 mes con 300 de mora condonada; cuota 2 (vence el día
    # inicio) castigada; cuota 3 vence el mes que viene (fuera). Sin pagos todavía.
    w = prestamo(inicio - relativedelta(months=1))
    w.payment_schedules.filter(installment_number=1).update(late_fee_amount=Money(D('300.00'), 'DOP'))
    _condonar_mora(w, 1, '300.00')
    w.payment_schedules.filter(installment_number=2).update(status='written_off')
    # Y: préstamo castigado entero, con cuotas que vencen en el periodo.
    y = prestamo(inicio - relativedelta(months=1), status='written_off')
    y.payment_schedules.update(status='written_off')

    # Exigible: W cuota 1 = 1,240 + 300 mora − 300 condonada = 1,240; cuota 2 castigada: 0;
    # Y: 0. Cobrado 0 → 0.0 %.
    assert eficiencia(inicio, fin, hoy, moneda='DOP') == {'exigible': D('1240.00'), 'cobrado': D('0.00'), 'pct': D('0.0')}
    # Cartera: W 12,000 − cuota 2 castigada 1,000 = 11,000; Y fuera. Sin la mora.
    assert cartera(hoy) == {'bruta': {'DOP': D('11000.00')}, 'prestamos': 1, 'clientes': 1, 'nuevos_clientes_mes': 0}

    # Pago de 1,240 el día inicio: la cuota 1 queda saldada (su mora está condonada) →
    # cobrado 1,240 / exigible 1,240 = 100.0 %.
    _pago(auth_client, w, '1240.00', inicio)
    assert eficiencia(inicio, fin, hoy, moneda='DOP') == {'exigible': D('1240.00'), 'cobrado': D('1240.00'), 'pct': D('100.0')}
    assert _cuota(w, 1).status == 'paid' and _cuota(w, 2).status == 'written_off'


def test_recaudado_vs_desembolsado(cobro_escenario, loan_factory):
    from apps.loans.services.portfolio import recaudado_vs_desembolsado

    inicio, fin = cobro_escenario['inicio'], cobro_escenario['fin']
    loan_factory(
        principal_amount=Money(D('5000.00'), 'DOP'), status='active', disbursement_date=inicio,
    )
    loan_factory(  # aprobado sin desembolsar: no cuenta
        principal_amount=Money(D('7000.00'), 'DOP'), status='approved', disbursement_date=inicio,
    )
    # Recaudado = líneas de pagos completed en [inicio, hoy] = 1,000 (el de 500 es de antes).
    # Desembolsado = 5,000 (1 préstamo); neto = 1,000 − 5,000 = −4,000.
    assert recaudado_vs_desembolsado(inicio, fin, 'DOP') == {
        'recaudado': D('1000.00'),
        'desembolsado': D('5000.00'),
        'prestamos_nuevos': 1,
        'neto': D('-4000.00'),
    }


def test_programado_vs_cobrado_12_meses(cobro_escenario):
    from apps.loans.services.portfolio import programado_vs_cobrado

    hoy, inicio = cobro_escenario['hoy'], cobro_escenario['inicio']
    filas = programado_vs_cobrado(hoy, 'DOP')

    meses = [(inicio - relativedelta(months=n)).strftime('%Y-%m') for n in range(11, -1, -1)]
    assert [f['mes'] for f in filas] == meses
    assert [f['parcial'] for f in filas] == [False] * 11 + [True]
    # Mes anterior: programado = cuota 1 (1,240) + su mora (100) = 1,340; cobrado = pago de
    # 500 (inicio − 5) → 500 / 1,340 = 37.31 % → 37.3.
    assert filas[10] == {
        'mes': meses[10], 'programado': D('1340.00'), 'cobrado': D('500.00'), 'pct': D('37.3'), 'parcial': False,
    }
    # Mes actual (hasta hoy): programado = cuota 2 (1,240); cobrado = 1,000 → 80.6 %.
    assert filas[11] == {
        'mes': meses[11], 'programado': D('1240.00'), 'cobrado': D('1000.00'), 'pct': D('80.6'), 'parcial': True,
    }
    # Los otros 10 meses: sin cuotas ni pagos.
    for f in filas[:10]:
        assert (f['programado'], f['cobrado'], f['pct']) == (D('0.00'), D('0.00'), None)


def test_programado_vs_cobrado_sin_revertidos(cobro_escenario):
    from apps.loans.services.portfolio import programado_vs_cobrado

    _revertir(cobro_escenario['dentro'])

    # El pago de 1,000 revertido sale del cobrado del mes actual: 0 / 1,240 = 0.0 %.
    actual = programado_vs_cobrado(cobro_escenario['hoy'], 'DOP')[-1]
    assert (actual['cobrado'], actual['pct']) == (D('0.00'), D('0.0'))


def test_sin_prestamos_todo_en_cero(tenant_schema):
    from apps.loans.services.portfolio import (
        antiguedad,
        cartera,
        eficiencia,
        par,
        periodo,
        por_tipo,
        programado_vs_cobrado,
        recaudado_vs_desembolsado,
    )

    hoy = timezone.localdate()
    inicio, fin = periodo('quarter', hoy)
    assert cartera(hoy) == {'bruta': {}, 'prestamos': 0, 'clientes': 0, 'nuevos_clientes_mes': 0}
    assert [(f['tramo'], f['prestamos'], f['saldo'], f['pct']) for f in antiguedad(hoy, 'DOP')] == [
        ('al_dia', 0, D('0.00'), None),
        ('1_30', 0, D('0.00'), None),
        ('31_60', 0, D('0.00'), None),
        ('61_90', 0, D('0.00'), None),
        ('90_mas', 0, D('0.00'), None),
    ]
    vacio = {'pct': None, 'saldo': D('0.00'), 'prestamos': 0, 'clientes': 0}
    assert par(hoy, 'DOP') == {30: vacio, 60: vacio, 90: vacio}
    assert eficiencia(inicio, fin, hoy, moneda='DOP') == {'exigible': D('0.00'), 'cobrado': D('0.00'), 'pct': None}
    assert recaudado_vs_desembolsado(inicio, fin, 'DOP') == {
        'recaudado': D('0.00'), 'desembolsado': D('0.00'), 'prestamos_nuevos': 0, 'neto': D('0.00'),
    }
    filas = programado_vs_cobrado(hoy, 'DOP')
    assert len(filas) == 12
    assert all((f['programado'], f['cobrado'], f['pct']) == (D('0.00'), D('0.00'), None) for f in filas)
    assert por_tipo(hoy, 'DOP') == []


def test_programado_resta_condonado(cobro_escenario):
    from apps.loans.services.portfolio import programado_vs_cobrado

    z = cobro_escenario['Z']
    z.payment_schedules.filter(installment_number=2).update(late_fee_amount=Money(D('200.00'), 'DOP'))
    _condonar_mora(z, 2, '200.00')

    # Mes actual: cuota 2 = 1,240 + 200 mora − 200 condonada = 1,240 (sin restar serían
    # 1,440); cobrado 1,000 → 80.6 %.
    actual = programado_vs_cobrado(cobro_escenario['hoy'], 'DOP')[-1]
    assert (actual['programado'], actual['cobrado'], actual['pct']) == (D('1240.00'), D('1000.00'), D('80.6'))


def test_prestamo_saldado_en_el_periodo_cuenta(loan_factory, auth_client, policy):
    from apps.loans.services.portfolio import eficiencia, periodo, recaudado_vs_desembolsado
    from apps.loans.views import LoanViewSet

    hoy = timezone.localdate()
    inicio, fin = periodo('month', hoy)
    # Una sola cuota de 1,000 + 20 (flat 2 %) que venció el mes pasado; pagada entera el
    # día inicio → el préstamo queda `paid`.
    loan = loan_factory(
        principal_amount=Money(D('1000.00'), 'DOP'), interest_rate=D('2.00'), interest_type='flat',
        term_months=1, disbursement_date=inicio - relativedelta(months=2),
        first_payment_date=inicio - relativedelta(months=1),
    )
    loan.status = 'active'
    loan.save()
    LoanViewSet()._generate_payment_schedule(loan)
    _pago(auth_client, loan, '1020.00', inicio)
    loan.refresh_from_db()
    assert loan.status == 'paid'

    # Exigible = 1,020 (debido al inicio); cobrado = 1,020 → 100.0 %; recaudado 1,020.
    assert eficiencia(inicio, fin, hoy, moneda='DOP') == {'exigible': D('1020.00'), 'cobrado': D('1020.00'), 'pct': D('100.0')}
    assert recaudado_vs_desembolsado(inicio, fin, 'DOP')['recaudado'] == D('1020.00')


def test_exigible_resta_interes_condonado(prestamo, auth_client, policy):
    from apps.loans.services.portfolio import eficiencia, periodo

    hoy = timezone.localdate()
    inicio, _ = periodo('month', hoy)
    # Cuota 1 vence inicio − 1 mes, cuota 2 el día inicio, la 12 a los 10 meses de inicio.
    # Pago de 3,480 el día inicio − 5: cubre las cuotas 1 y 2 (2,480) y abona 1,000 a la
    # cuota 12 (la última, fuera de las 6 protegidas), que salda su capital y condona su
    # interés (240).
    z = prestamo(inicio - relativedelta(months=1))
    _pago(auth_client, z, '3480.00', inicio - timedelta(days=5))
    doce = _cuota(z, 12)
    assert (doce.principal_amount.amount, doce.paid_amount.amount, doce.interest_waived.amount) == (
        D('1000.00'), D('1000.00'), D('240.00'),
    )

    # Con hoy = vencimiento de la cuota 12, todo el cronograma entra en el periodo:
    # cuotas 1–2: 0 (pagadas antes del inicio); 3–11: 9 × 1,240 = 11,160;
    # cuota 12: 1,240 − 1,000 pagado − 240 condonado = 0 (sin restar lo condonado, 240).
    fin = doce.due_date
    assert eficiencia(inicio, fin, hoy=fin, moneda='DOP') == {'exigible': D('11160.00'), 'cobrado': D('0.00'), 'pct': D('0.0')}
