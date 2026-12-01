"""Cálculo puro (sin BD) del plan de pago del inicial de una venta.

El inicial se reparte en separación, firma, pagos adicionales y N cuotas
mensuales; la ``entrega`` (saldo = precio - inicial) es informativa y no
cuenta para el inicial. Todo es ``Decimal`` con redondeo ROUND_HALF_UP.
"""
from calendar import monthrange
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

CENT = Decimal("0.01")
KINDS = {"separacion", "firma", "adicional", "cuota", "entrega"}


class PlanError(ValueError):
    """El plan de pago no es válido."""


@dataclass(frozen=True)
class PlanLine:
    kind: str
    order: int
    due_date: date
    amount: Decimal


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def split_evenly(total: Decimal, n: int) -> list[Decimal]:
    """Reparte ``total`` en ``n`` partes redondeadas; la última absorbe la diferencia."""
    if n < 1:
        raise PlanError("El número de cuotas debe ser al menos 1.")
    base = _money(total / n)
    parts = [base] * (n - 1)
    parts.append(total - base * (n - 1))
    return parts


def _add_months(anchor: date, months: int) -> date:
    """Suma meses conservando el día de ``anchor`` (acotado al último día del mes)."""
    year, month0 = divmod(anchor.month - 1 + months, 12)
    year += anchor.year
    month = month0 + 1
    return date(year, month, min(anchor.day, monthrange(year, month)[1]))


def build_plan(
    *,
    price: Decimal,
    initial_pct: Decimal,
    reservation: Decimal,
    signing: Decimal,
    extras: list[tuple[date, Decimal]],
    installments: int,
    first_due: date,
    reservation_date: date,
    signing_date: date,
    delivery_date: date | None,
) -> list[PlanLine]:
    if price <= 0:
        raise PlanError("El precio debe ser mayor que cero.")
    if initial_pct <= 0:
        raise PlanError("El porcentaje de inicial debe ser mayor que cero.")
    if initial_pct > 100:
        raise PlanError("El porcentaje de inicial no puede superar 100.")
    if reservation < 0 or signing < 0 or any(amount < 0 for _, amount in extras):
        raise PlanError("Los montos del plan no pueden ser negativos.")
    if any(_money(a) != a for a in (price, reservation, signing, *(a for _, a in extras))):
        raise PlanError("Los montos deben tener como máximo 2 decimales.")
    if installments < 0:
        raise PlanError("El número de cuotas no puede ser negativo.")

    initial = _money(price * initial_pct / 100)
    remainder = initial - reservation - signing - sum((amount for _, amount in extras), Decimal("0"))
    if remainder < 0:
        raise PlanError("Separación, firma y pagos adicionales superan el inicial.")
    if remainder > 0 and installments == 0:
        raise PlanError("Queda un saldo del inicial por repartir y no hay cuotas.")
    if remainder == 0 and installments > 0:
        raise PlanError("El inicial ya está cubierto; no corresponden cuotas.")

    # Los montos en cero no generan línea (validate_plan exige montos > 0).
    items: list[tuple[str, date, Decimal]] = [
        ("separacion", reservation_date, reservation),
        ("firma", signing_date, signing),
        *(("adicional", due, amount) for due, amount in extras),
    ]
    if installments:
        parts = split_evenly(remainder, installments)
        if any(part <= 0 for part in parts):
            raise PlanError(f"El inicial no alcanza para {installments} cuotas.")
        items += [("cuota", _add_months(first_due, i), amount) for i, amount in enumerate(parts)]
    balance = price - initial
    if delivery_date is not None and balance > 0:
        items.append(("entrega", delivery_date, balance))

    lines = [
        PlanLine(kind, order, due, amount)
        for order, (kind, due, amount) in enumerate(
            ((k, d, a) for k, d, a in items if a > 0), start=1
        )
    ]
    validate_plan(lines, initial)
    return lines


def validate_plan(lines: list[PlanLine], initial: Decimal) -> None:
    """Verifica el invariante por sí misma (sirve para planes editados a mano)."""
    for line in lines:
        if line.kind not in KINDS:
            raise PlanError(f"Tipo de línea desconocido: {line.kind}.")
        if line.amount <= 0:
            raise PlanError("Todos los montos del plan deben ser mayores que cero.")
        if _money(line.amount) != line.amount:
            raise PlanError("Los montos del plan deben ser exactos al centavo.")
    if len({line.order for line in lines}) != len(lines):
        raise PlanError("Hay posiciones (order) repetidas en el plan.")
    collectable = sum((line.amount for line in lines if line.kind != "entrega"), Decimal("0"))
    if collectable != initial:
        raise PlanError(
            f"La suma del plan ({collectable}) no coincide con el inicial ({initial})."
        )
    cuotas = sorted((line for line in lines if line.kind == "cuota"), key=lambda line: line.order)
    for prev, nxt in zip(cuotas, cuotas[1:]):
        if nxt.due_date <= prev.due_date:
            raise PlanError("Las fechas de las cuotas deben ir en orden creciente.")


def validate_delivery(lines: list[PlanLine], price: Decimal, initial: Decimal) -> None:
    """A lo sumo una línea ``entrega`` y, si está, por el saldo (precio − inicial)."""
    balance = price - initial
    entregas = [line for line in lines if line.kind == "entrega"]
    if len(entregas) > 1 or any(line.amount != balance for line in entregas):
        raise PlanError(f"La entrega debe ser una sola línea por el saldo ({balance}).")
