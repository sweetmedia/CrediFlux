"""Reacomodo del plan de una venta: lo pendiente del inicial se reparte de nuevo.

Dos modos, excluyentes:

- ``tramos``: reparte sólo lo pendiente de las cuotas, en las mismas fechas de las cuotas
  pendientes («3 de 300 y el resto en partes iguales»). Separación, firma y adicionales
  quedan como están.
- ``lines``: lista explícita de las líneas pendientes nuevas (adicional o cuota; separación o
  firma sólo si siguen pendientes) que reemplaza todo lo pendiente. La separación pendiente o
  parcial es la excepción: su pago es el que activa la venta, así que las líneas deben traer
  exactamente una separación por lo que le falta, y ese ítem se conserva (sólo toma la fecha).

En los ítems alcanzados, lo pagado se conserva: un ítem parcial se encoge a lo pagado y queda
`pagado`; uno sin pagar se borra, salvo que tenga asignaciones (de pagos anulados), y entonces
se reusa para una línea nueva, porque las asignaciones son historia y protegen al ítem. Los
ítems pagados y la `entrega` no se tocan. Cada reacomodo guarda una `PlanRevision`.
"""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from django.db import transaction
from django.db.models import Max
from djmoney.money import Money

from apps.audit.models import AuditLog

from .models import PaymentAllocation, PlanItem, PlanRevision, Sale
from .plan import PlanError, PlanLine, _money, split_evenly
from .sales import _lock_sale, _tenant, check_plan_total, refresh_sale_status

ZERO = Decimal('0')
REPLANNABLE = (Sale.Status.SEPARADA, Sale.Status.ACTIVA)
WARN_AFTER_DELIVERY = 'termina_despues_de_la_entrega'
WARN_BELOW_MINIMUM = 'cuota_bajo_el_minimo'
_FREE_KINDS = (PlanItem.Kind.ADICIONAL, PlanItem.Kind.CUOTA)
_ONLY_IF_PENDING = (PlanItem.Kind.SEPARACION, PlanItem.Kind.FIRMA)


class ReplanError(ValueError):
    """El reacomodo no procede (400). `code` lo clasifica."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class ReplanWarnings(Exception):
    """El reacomodo tiene avisos y no se confirmaron (409)."""

    def __init__(self, warnings: list[str]):
        super().__init__(', '.join(warnings))
        self.warnings = warnings


@dataclass(frozen=True)
class Tramo:
    """`count` cuotas de `amount`; `amount=None` es «el resto en partes iguales» (sólo el último)."""

    count: int
    amount: Decimal | None = None


def tramos_to_lines(*, total: Decimal, dates: list[date], tramos: list[Tramo]) -> list[PlanLine]:
    """Convierte los tramos en cuotas sobre `dates` (en orden). Los tramos fijos van primero;
    el último puede repartir el resto con `split_evenly` (la última cuota absorbe el redondeo)."""
    if not tramos:
        raise PlanError('Indique al menos un tramo.')
    if any(tramo.count < 1 for tramo in tramos):
        raise PlanError('Cada tramo debe tener al menos una cuota.')
    if any(tramo.amount is None for tramo in tramos[:-1]):
        raise PlanError('Sólo el último tramo puede repartir el resto en partes iguales.')
    count = sum(tramo.count for tramo in tramos)
    if count != len(dates):
        raise PlanError(f'Los tramos suman {count} cuotas y hay {len(dates)} fechas de cuotas pendientes.')

    amounts: list[Decimal] = []
    for tramo in tramos:
        if tramo.amount is None:
            continue
        if tramo.amount <= 0:
            raise PlanError('El monto de cada tramo debe ser mayor que cero.')
        if _money(tramo.amount) != tramo.amount:
            raise PlanError('El monto de cada tramo debe ser exacto al centavo.')
        amounts += [tramo.amount] * tramo.count
    fixed = sum(amounts, ZERO)
    if fixed > total:
        raise PlanError(f'Los tramos fijos ({fixed}) cubren más que lo pendiente de las cuotas ({total}).')

    last = tramos[-1]
    if last.amount is None:
        rest = total - fixed
        if rest <= 0:
            raise PlanError('Los tramos fijos cubren todo lo pendiente: no queda saldo para el último tramo.')
        parts = split_evenly(rest, last.count)
        if any(part <= 0 for part in parts):
            raise PlanError(f'El saldo ({rest}) no alcanza para {last.count} cuotas.')
        amounts += parts
    elif fixed != total:
        raise PlanError(f'Los tramos suman {fixed} y lo pendiente de las cuotas es {total}.')

    return [
        PlanLine(PlanItem.Kind.CUOTA, order, due, amount)
        for order, (due, amount) in enumerate(zip(dates, amounts), start=1)
    ]


@dataclass
class _Replan:
    chargeable: list[PlanItem]   # todos los cobrables antes del cambio
    scope: list[PlanItem]        # ítems cuyo pendiente se reemplaza
    reusable: list[PlanItem]     # del alcance, sin nada pagado pero con asignaciones
    lines: list[PlanLine]        # líneas nuevas, con su `order` definitivo
    pending: Decimal
    warnings: list[str]
    separation: PlanItem | None = None     # separación pendiente que se conserva (modo `lines`)
    separation_due: date | None = None     # su fecha nueva


def _keep_separation(lines: list[PlanLine], scope: list[PlanItem]):
    """Separación pendiente o parcial: exige una sola línea de separación por lo que le falta.

    Devuelve `(ítem, línea)` o `(None, None)` si la separación ya está pagada (o no hay). Cerrarla
    por lo pagado o borrarla activaría la venta sin que la separación esté saldada.
    """
    item = next((i for i in scope if i.kind == PlanItem.Kind.SEPARACION), None)
    if item is None:
        return None, None
    found = [line for line in lines if line.kind == PlanItem.Kind.SEPARACION]
    pending = item.pending.amount
    if len(found) != 1 or found[0].amount != pending:
        raise ReplanError(
            'separacion_pendiente',
            f'A la separación le faltan {pending:,.2f}: las líneas deben incluir una sola separación '
            f'por {pending:,.2f}. Sin la separación saldada la venta no se activa.',
        )
    return item, found[0]


def _explicit_lines(lines: list[PlanLine], scope: list[PlanItem], pending: Decimal) -> list[PlanLine]:
    if not lines:
        raise ReplanError('linea_invalida', 'Indique al menos una línea.')
    allowed = set(_FREE_KINDS) | {item.kind for item in scope if item.kind in _ONLY_IF_PENDING}
    for line in lines:
        if line.kind not in allowed:
            raise ReplanError(
                'linea_invalida',
                'Las líneas nuevas sólo pueden ser adicionales o cuotas '
                '(separación o firma sólo si siguen pendientes).',
            )
        if line.amount <= 0 or _money(line.amount) != line.amount:
            raise ReplanError('linea_invalida', 'Cada línea debe ser mayor que cero y exacta al centavo.')
    total = sum((line.amount for line in lines), ZERO)
    if total != pending:
        raise ReplanError('suma_distinta', f'Las líneas suman {total} y lo pendiente es {pending}.')
    return lines


def _plan(sale, *, tramos, lines) -> _Replan:
    if (tramos is None) == (lines is None):
        raise ReplanError('modo_invalido', 'Indique tramos o líneas (uno de los dos).')
    items = list(sale.items.order_by('order'))
    chargeable = [item for item in items if item.kind != PlanItem.Kind.ENTREGA]
    pending = sum((item.pending.amount for item in chargeable), ZERO)
    if sale.status not in REPLANNABLE or pending <= 0:
        raise ReplanError(
            'venta_cerrada', f'La venta {sale.number} no admite reacomodo ({sale.get_status_display()}).',
        )

    separation = separation_due = None
    if tramos is not None:
        scope = sorted(
            (i for i in chargeable if i.kind == PlanItem.Kind.CUOTA and i.pending.amount > 0),
            key=lambda i: (i.due_date, i.order),
        )
        if not scope:
            raise ReplanError('plan_invalido', 'La venta no tiene cuotas pendientes que repartir.')
        try:
            new = tramos_to_lines(
                total=sum((i.pending.amount for i in scope), ZERO),
                dates=[i.due_date for i in scope],
                tramos=tramos,
            )
        except PlanError as exc:
            raise ReplanError('plan_invalido', str(exc)) from exc
    else:
        scope = [i for i in chargeable if i.pending.amount > 0]
        new = _explicit_lines(lines, scope, pending)
        separation, separation_line = _keep_separation(new, scope)
        if separation is not None:
            separation_due = separation_line.due_date
            # Se conserva el ítem (con lo pagado y sus asignaciones); no entra al reemplazo.
            scope = [i for i in scope if i.pk != separation.pk]
            new = [line for line in new if line is not separation_line]

    with_history = set(
        PaymentAllocation.objects.filter(item__in=scope).values_list('item_id', flat=True).distinct()
    )
    reusable = [i for i in scope if i.paid_amount.amount == 0 and i.pk in with_history]
    if len(reusable) > len(new):
        raise ReplanError(
            'items_con_historia',
            f'{len(reusable)} ítems pendientes tienen pagos anulados y no se pueden eliminar: '
            f'el reacomodo debe tener al menos {len(reusable)} líneas.',
        )

    # Las líneas nuevas van, por fecha, después de todo lo que queda (incluida la entrega).
    scope_ids = {i.pk for i in scope}
    survivors = [i for i in items if i.pk not in scope_ids or i.paid_amount.amount > 0]
    next_order = max((i.order for i in survivors), default=0) + 1
    new = [
        PlanLine(line.kind, next_order + n, line.due_date, line.amount)
        for n, line in enumerate(sorted(new, key=lambda line: line.due_date))
    ]

    project = sale.unit.building.project
    warnings = []
    last_due = max((line.due_date for line in new), default=None)
    if project.delivery_date is not None and last_due is not None and last_due > project.delivery_date:
        warnings.append(WARN_AFTER_DELIVERY)
    if project.min_installment is not None and any(
        line.kind == PlanItem.Kind.CUOTA and line.amount < project.min_installment for line in new
    ):
        warnings.append(WARN_BELOW_MINIMUM)
    return _Replan(chargeable, scope, reusable, new, pending, warnings, separation, separation_due)


def preview_replan(sale, *, tramos=None, lines=None) -> dict:
    """Las líneas nuevas y los avisos, sin guardar nada."""
    plan = _plan(sale, tramos=tramos, lines=lines)
    shown = list(plan.lines)
    if plan.separation is not None:
        # La separación conservada también es parte de lo pendiente: sin ella las líneas no suman.
        shown.insert(0, PlanLine(
            PlanItem.Kind.SEPARACION, plan.separation.order, plan.separation_due,
            plan.separation.pending.amount,
        ))
    return {'lines': shown, 'warnings': plan.warnings, 'pending_total': plan.pending}


def _snapshot(item) -> dict:
    return {
        'id': str(item.pk),
        'kind': item.kind,
        'order': item.order,
        'due_date': item.due_date.isoformat(),
        'amount': f'{item.amount.amount:.2f}',
        'paid_amount': f'{item.paid_amount.amount:.2f}',
        'status': item.status,
    }


NO_REASON = 'Sin motivo'


def apply_replan(
    sale, *, tramos=None, lines=None, reason: str, confirm_warnings: bool, user, require_reason: bool = True,
) -> PlanRevision:
    """Reacomoda el plan con la venta bloqueada, guarda la versión anterior y deja `AuditLog`.

    Con `require_reason=False` (ajuste del tenant) el motivo puede venir vacío y se guarda «Sin motivo».
    """
    reason = (reason or '').strip()
    if not reason:
        if require_reason:
            raise ReplanError('sin_motivo', 'Indica el motivo del reacomodo.')
        reason = NO_REASON
    with transaction.atomic():
        locked = _lock_sale(sale)
        plan = _plan(locked, tramos=tramos, lines=lines)
        if plan.warnings and not confirm_warnings:
            raise ReplanWarnings(plan.warnings)

        previous = [_snapshot(item) for item in plan.chargeable]
        version = (locked.plan_revisions.aggregate(v=Max('version'))['v'] or 0) + 1
        currency = locked.currency
        reusable_ids = {i.pk for i in plan.reusable}
        closed, deleted = [], []
        for item in plan.scope:
            if item.paid_amount.amount > 0:
                item.amount = Money(item.paid_amount.amount, currency)
                item.status = PlanItem.Status.PAGADO
                item.updated_by = user
                item.save(update_fields=['amount', 'amount_currency', 'status', 'updated_by', 'updated_at'])
                closed.append(str(item.pk))
            elif item.pk not in reusable_ids:
                deleted.append(str(item.pk))
                item.delete()

        if plan.separation is not None and plan.separation.due_date != plan.separation_due:
            plan.separation.due_date = plan.separation_due
            plan.separation.updated_by = user
            plan.separation.save(update_fields=['due_date', 'updated_by', 'updated_at'])

        reused = list(plan.reusable)
        for line in plan.lines:
            item = reused.pop(0) if reused else PlanItem(sale=locked, created_by=user)
            item.kind = line.kind
            item.order = line.order
            item.due_date = line.due_date
            item.amount = Money(line.amount, currency)
            item.paid_amount = Money(ZERO, currency)
            item.status = PlanItem.Status.PENDIENTE
            item.updated_by = user
            item.save()

        # La entrega es el último ítem del plan: las líneas nuevas se numeran después de todo lo
        # que queda, así que se vuelve a poner al final.
        entrega = locked.items.filter(kind=PlanItem.Kind.ENTREGA).first()
        if entrega is not None:
            last = locked.items.exclude(pk=entrega.pk).aggregate(m=Max('order'))['m'] or 0
            if entrega.order <= last:
                entrega.order = last + 1
                entrega.updated_by = user
                entrega.save(update_fields=['order', 'updated_by', 'updated_at'])

        check_plan_total(locked)
        revision = PlanRevision.objects.create(
            sale=locked, version=version, reason=reason, previous_items=previous,
            created_by=user, updated_by=user,
        )
        AuditLog.log(
            tenant=_tenant(),
            user=user,
            action='update',
            model_name='Sale',
            object_id=locked.pk,
            object_repr=str(locked),
            changes={'plan_version': {'old': version - 1, 'new': version}},
            extra_data={
                'number': locked.number,
                'plan_version': version,
                'revision': str(revision.pk),
                'reason': reason,
                'mode': 'tramos' if tramos is not None else 'lines',
                'pending_total': str(plan.pending),
                'warnings_confirmed': plan.warnings,
                'closed_items': closed,
                'deleted_items': deleted,
                'reused_items': [str(i.pk) for i in plan.reusable],
                'lines': [
                    {'kind': line.kind, 'order': line.order, 'due_date': line.due_date.isoformat(),
                     'amount': str(line.amount)}
                    for line in plan.lines
                ],
            },
        )
        refresh_sale_status(locked, user=user)
    sale.status = locked.status
    return revision
