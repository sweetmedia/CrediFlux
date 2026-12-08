"""Lecturas de pagos para las pantallas de F3b: vista previa, etiqueta de cuotas y efecto.

El reparto en sí sale siempre de `payment_allocation` (la misma función que usa el alta);
aquí sólo se resume lo que ese reparto deja: saldo de capital, lo vencido que queda,
cuántas cuotas quedan pagadas y cuál queda a medias.
"""
from __future__ import annotations

from decimal import Decimal

from django.db.models import Q, Sum

from .payment_allocation import (
    ZERO,
    CuotaAbierta,
    Linea,
    PoliticaReparto,
    Reparto,
    _q,
    mora_condonada_por_cuota,
)


def dinero(valor) -> str:
    """Monto como string decimal con dos lugares (Money, Decimal o None)."""
    if valor is None:
        valor = ZERO
    return str(_q(getattr(valor, 'amount', valor)))


# ---------------------------------------------------------------------------
# Etiqueta de cuotas («cuota 3», «cuotas 3–4», «abono a capital»)
# ---------------------------------------------------------------------------


def etiqueta_cuotas(lineas) -> str | None:
    """Qué cuotas cubrió un pago, a partir de pares `(numero, kind)` de sus líneas.

    * sólo cuotas: «cuota 3» o «cuotas 3–4» (de la menor a la mayor, con raya corta);
    * sólo abono a capital: «abono a capital»;
    * cuotas y abono (el sobrante bajó las últimas): «cuota 5 + abono» / «cuotas 3–5 + abono»;
    * sin líneas: None.
    """
    numeros = sorted({numero for numero, kind in lineas if kind == 'cuota'})
    hay_abono = any(kind == 'abono' for _, kind in lineas)
    if not numeros:
        return 'abono a capital' if hay_abono else None
    texto = f'cuota {numeros[0]}' if len(numeros) == 1 else f'cuotas {numeros[0]}–{numeros[-1]}'
    return f'{texto} + abono' if hay_abono else texto


# ---------------------------------------------------------------------------
# Vista previa
# ---------------------------------------------------------------------------


def cuota_json(c: CuotaAbierta, hoy) -> dict:
    return {
        'schedule_id': str(c.schedule_id),
        'numero': c.numero,
        'vence': c.vence.isoformat(),
        'mora': dinero(c.mora),
        'interes': dinero(c.interes),
        'capital': dinero(c.capital),
        'debe': dinero(c.total),
        'vencida': c.vencida,
        'dias_atraso': (hoy - c.vence).days if c.vencida else 0,
    }


def linea_json(ln: Linea) -> dict:
    return {
        'schedule_id': str(ln.schedule_id),
        'numero': ln.numero,
        'tipo': ln.tipo,
        'mora': dinero(ln.mora),
        'interes': dinero(ln.interes),
        'capital': dinero(ln.capital),
        'interes_condonado': dinero(ln.interes_condonado),
        'completa': ln.completa,
        'falta': dinero(ln.falta),
    }


def despues_del_reparto(cuotas: list[CuotaAbierta], reparto: Reparto | None, pagadas_antes: int) -> dict:
    """Cómo queda el préstamo si se registra `reparto` (o hoy, si es None).

    `pagadas_antes`: cuotas del cronograma (sin castigadas) que ya no tienen nada pendiente.
    """
    lineas = {ln.schedule_id: ln for ln in (reparto.lineas if reparto else [])}
    capital = ZERO
    vencido = ZERO
    for c in cuotas:
        ln = lineas.get(c.schedule_id)
        capital += c.capital - (ln.capital if ln else ZERO)
        if c.vencida:
            vencido += ln.falta if ln else c.total
    parciales = [ln.numero for ln in lineas.values() if not ln.completa]
    return {
        'balance_capital': dinero(capital),
        'vencido_pendiente': dinero(vencido),
        'pagadas': pagadas_antes + sum(1 for ln in lineas.values() if ln.completa),
        'parcial': min(parciales) if parciales else None,
        'al_dia': vencido == ZERO,
    }


def politica_json(politica: PoliticaReparto) -> dict:
    return {'orden': list(politica.orden), 'modo': politica.modo, 'sobrante': politica.sobrante}


def mora_regla_json(tenant, moneda=None) -> dict:
    """Regla de mora de la financiera para el texto de la pantalla.

    `monto` es el cargo fijo en `moneda` (la del préstamo; None si la mora es un porcentaje o
    no hay mora); `porcentaje` el de la mora por porcentaje (None si no aplica).
    """
    from apps.loans.late_fees import policy_for

    p = policy_for(tenant, moneda)
    return {
        'tipo': p.fee_type,
        'monto': dinero(p.fixed_amount) if p.fee_type == 'fixed' else None,
        'porcentaje': dinero(p.percentage) if p.fee_type == 'percentage' else None,
        'frecuencia': p.frequency,
        'dias_gracia': p.grace_days,
    }


# ---------------------------------------------------------------------------
# Detalle de un pago: sus líneas y su efecto
# ---------------------------------------------------------------------------


def _antes_o_igual(payment) -> Q:
    """Pagos (vía `payment__`) registrados hasta `payment` por (payment_date, created_at)."""
    return Q(payment__payment_date__lt=payment.payment_date) | Q(
        payment__payment_date=payment.payment_date, payment__created_at__lte=payment.created_at
    )


def balance_de_capital(payment) -> tuple[Decimal, Decimal]:
    """Capital pendiente del préstamo justo antes y justo después de `payment`.

    Antes = capital original − capital de los pagos `completed` anteriores (por
    `payment_date, created_at`). Después = antes − capital de este pago. Un pago revertido
    conserva su efecto de entonces (es lo que hizo y lo que mostraba su recibo); uno
    pendiente no lleva capital repartido, así que no mueve el balance.
    """
    from apps.loans.models import LoanPayment

    def monto(valor) -> Decimal:
        return _q(getattr(valor, 'amount', valor) or ZERO)

    previo = (
        LoanPayment.objects.filter(loan=payment.loan, status='completed')
        .exclude(pk=payment.pk)
        .filter(
            Q(payment_date__lt=payment.payment_date)
            | Q(payment_date=payment.payment_date, created_at__lt=payment.created_at)
        )
        .aggregate(capital=Sum('principal_paid'))['capital']
    )
    antes = max(monto(payment.loan.principal_amount) - monto(previo), ZERO)
    return antes, max(antes - monto(payment.principal_paid), ZERO)


def detalle_de_pago(payment) -> tuple[list[dict], dict]:
    """Líneas del pago (con lo que le falta a cada cuota tras él) y su efecto en el préstamo.

    Cuenta los pagos `completed` hasta este (por `payment_date, created_at`) más este
    mismo aunque esté revertido, para mostrar lo que hizo. La mora de cada cuota es la de
    hoy (`late_fee_amount` menos lo condonado vigente).
    """
    from apps.loans.models import PaymentAllocation

    loan = payment.loan
    sumas = {
        fila['schedule_id']: fila
        for fila in PaymentAllocation.objects.filter(schedule__loan=loan)
        .filter((Q(payment__status='completed') & _antes_o_igual(payment)) | Q(payment=payment))
        .order_by()
        .values('schedule_id')
        .annotate(
            mora=Sum('late_fee_paid'), interes=Sum('interest_paid'),
            capital=Sum('principal_paid'), condonado=Sum('interest_waived'),
        )
    }

    def monto(valor) -> Decimal:
        return _q(getattr(valor, 'amount', valor) or ZERO)

    condonada = mora_condonada_por_cuota(loan)
    pendiente = {}
    cronograma = list(loan.payment_schedules.exclude(status='written_off'))
    for s in cronograma:
        fila = sumas.get(s.id, {})
        total = monto(s.late_fee_amount) + monto(s.interest_amount) + monto(s.principal_amount)
        pagado = sum((monto(fila.get(k)) for k in ('mora', 'interes', 'capital', 'condonado')), ZERO)
        pendiente[s.id] = max(total - pagado - condonada.get(s.id, ZERO), ZERO)

    lineas = []
    parciales = []
    for a in payment.allocations.select_related('schedule').order_by('schedule__installment_number'):
        falta = pendiente.get(a.schedule_id, ZERO)
        if falta > ZERO:
            parciales.append(a.schedule.installment_number)
        lineas.append({
            'schedule': str(a.schedule_id),
            'numero': a.schedule.installment_number,
            'vence': a.schedule.due_date.isoformat(),
            'kind': a.kind,
            'late_fee_paid': dinero(a.late_fee_paid),
            'interest_paid': dinero(a.interest_paid),
            'principal_paid': dinero(a.principal_paid),
            'interest_waived': dinero(a.interest_waived),
            'completa': falta == ZERO,
            'falta': dinero(falta),
        })

    balance_antes, balance_despues = balance_de_capital(payment)
    efecto = {
        'balance_antes': dinero(balance_antes),
        'balance_despues': dinero(balance_despues),
        'vencido_pendiente': dinero(sum(
            (pendiente[s.id] for s in cronograma if s.due_date < payment.payment_date), ZERO
        )),
        'pagadas': sum(1 for s in cronograma if pendiente[s.id] == ZERO),
        'parcial': min(parciales) if parciales else None,
    }
    return lineas, efecto
