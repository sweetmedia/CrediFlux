"""Servicios de ventas: numeración, alta con candado de la unidad, estado, cancelación y entrega.

Orden de bloqueo del módulo: venta → unidad. El alta sólo bloquea la unidad (la venta aún no
existe). Toda transición de estado deja `AuditLog` en la misma transacción.
"""
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from django.db import IntegrityError, connection, transaction
from django.db.models import Sum
from django.utils import timezone
from djmoney.money import Money

from apps.audit.models import AuditLog

from .models import PlanItem, Sale, SalePayment, SaleSequence, SellerProfile, Unit
from .plan import PlanError, PlanLine, validate_delivery, validate_plan

CENT = Decimal('0.01')
# Ninguna fecha de venta o pago va antes de esto (evita contadores sueltos como `PV-1900-…`).
MIN_DATE = date(2000, 1, 1)
MIN_DATE_MESSAGE = 'La fecha no puede ser anterior al 01/01/2000.'

NUMBER_FORMATS = {
    SaleSequence.Kind.VENTA: 'VT-{year}-{n:04d}',
    SaleSequence.Kind.PAGO: 'PV-{year}-{n:06d}',
}

# Estado de la unidad que corresponde a cada estado de la venta.
UNIT_STATUS_FOR_SALE = {
    Sale.Status.SEPARADA: Unit.Status.BLOQUEADA,
    Sale.Status.ACTIVA: Unit.Status.VENDIDA,
    Sale.Status.INICIAL_SALDADO: Unit.Status.VENDIDA,
    Sale.Status.ENTREGADA: Unit.Status.VENDIDA,
    Sale.Status.CANCELADA: Unit.Status.DISPONIBLE,
}

# Estados que `refresh_sale_status` puede recalcular (el resto sólo cambia por acción explícita).
_RECALCULABLE = (Sale.Status.SEPARADA, Sale.Status.ACTIVA, Sale.Status.INICIAL_SALDADO)
_CANCELABLE = (Sale.Status.SEPARADA, Sale.Status.ACTIVA, Sale.Status.INICIAL_SALDADO)

# Resumen y listas: qué ventas cuentan como vendidas, cuáles siguen en curso y en cuáles hay atraso.
SOLD_STATUSES = (
    Sale.Status.SEPARADA, Sale.Status.ACTIVA, Sale.Status.INICIAL_SALDADO, Sale.Status.ENTREGADA,
)
ONGOING_STATUSES = _RECALCULABLE
ARREARS_STATUSES = (Sale.Status.SEPARADA, Sale.Status.ACTIVA)


def arrears_from_plan(sale):
    """`(monto vencido, cuotas vencidas, primera fecha pendiente)` de una venta, del plan en memoria.

    Cobrable = todo menos `entrega`; vencido = `due_date` anterior a hoy y pendiente > 0, sólo en
    ventas `separada` o `activa`. La fecha es la del primer ítem cobrable con pendiente (puede ser
    una vencida). Usa `sale.items.all()`: con el plan precargado no hace consultas. La lista de ventas
    trae lo mismo anotado (`SaleViewSet.get_queryset`).
    """
    if sale.status not in ARREARS_STATUSES:
        return Decimal('0'), 0, None
    today = timezone.localdate()
    pending = [
        item for item in sale.items.all()
        if item.kind != PlanItem.Kind.ENTREGA and item.amount.amount > item.paid_amount.amount
    ]
    overdue = [item for item in pending if item.due_date < today]
    amount = sum((item.amount.amount - item.paid_amount.amount for item in overdue), Decimal('0'))
    return amount, len(overdue), min((item.due_date for item in pending), default=None)


class SaleError(ValueError):
    """La operación sobre la venta no procede; el mensaje es para el usuario."""


class PlanInvariantError(RuntimeError):
    """Los ítems cobrables del plan no suman el inicial: error de programación, no del usuario."""


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def initial_for(price: Decimal, initial_pct: Decimal) -> Decimal:
    """Inicial = precio × % al centavo (ROUND_HALF_UP), igual que `build_plan`."""
    return _money(price * initial_pct / 100)


# ---------------------------------------------------------------------------
# Numeración
# ---------------------------------------------------------------------------


def next_number(kind: str, year: int) -> str:
    """Siguiente número del contador `(kind, year)`, tomado con `select_for_update`.

    `venta` → `VT-AAAA-NNNN`; `pago` → `PV-AAAA-NNNNNN`. Si se llama dentro de una transacción,
    el número sólo se consume si esa transacción confirma.
    """
    if kind not in NUMBER_FORMATS:
        raise ValueError(f'Clase de contador desconocida: {kind}.')
    with transaction.atomic():
        # Crea la fila del año si falta, sin carrera: ON CONFLICT DO NOTHING.
        SaleSequence.objects.bulk_create([SaleSequence(kind=kind, year=year)], ignore_conflicts=True)
        seq = SaleSequence.objects.select_for_update().get(kind=kind, year=year)
        seq.last += 1
        seq.save(update_fields=['last', 'updated_at'])
    return NUMBER_FORMATS[kind].format(year=year, n=seq.last)


def next_sale_number(year: int) -> str:
    return next_number(SaleSequence.Kind.VENTA, year)


# ---------------------------------------------------------------------------
# Auditoría y unidad
# ---------------------------------------------------------------------------


def _tenant():
    """Tenant real del schema activo (un FakeTenant de `set_schema` no sirve para la FK)."""
    from apps.tenants.models import Tenant

    tenant = getattr(connection, 'tenant', None)
    return tenant if isinstance(tenant, Tenant) and tenant.pk else None


def _audit(sale, user, action, old_status, **extra):
    AuditLog.log(
        tenant=_tenant(),
        user=user,
        action=action,
        model_name='Sale',
        object_id=sale.pk,
        object_repr=str(sale),
        changes={'status': {'old': old_status, 'new': sale.status}},
        extra_data={'number': sale.number, 'unit': str(sale.unit_id), **extra},
    )


def _sync_unit(sale, user):
    """Pone la unidad (bloqueada) en el estado que corresponde al de la venta; devuelve el estado."""
    unit = Unit.objects.select_for_update(of=('self',)).get(pk=sale.unit_id)
    new_status = UNIT_STATUS_FOR_SALE[sale.status]
    if unit.status != new_status:
        unit.status = new_status
        fields = ['status', 'updated_at']
        if user is not None:
            unit.updated_by = user
            fields.append('updated_by')
        unit.save(update_fields=fields)
    return new_status


def _lock_sale(sale):
    return Sale.objects.select_for_update(of=('self',)).get(pk=sale.pk)


def check_plan_total(sale) -> None:
    """Invariante: los ítems cobrables (todo menos `entrega`) suman el inicial de la venta.

    Se llama dentro de la transacción que cambió el plan; si falla, la deshace.
    """
    total = (
        PlanItem.objects.filter(sale_id=sale.pk).exclude(kind=PlanItem.Kind.ENTREGA)
        .aggregate(total=Sum('amount'))['total']
    ) or Decimal('0')
    initial = sale.initial_amount.amount
    if total != initial:
        raise PlanInvariantError(
            f'El plan de la venta {sale.number} suma {total} y su inicial es {initial}.'
        )


# ---------------------------------------------------------------------------
# Alta
# ---------------------------------------------------------------------------


def create_sale(
    *,
    customer,
    unit,
    seller,
    agreed_price: Decimal,
    initial_pct: Decimal,
    lines: list[PlanLine],
    reservation_date: date,
    user,
    lead=None,
    co_buyer=None,
    draft=None,
) -> Sale:
    """Crea la venta `separada` con su plan y deja la unidad `bloqueada`.

    Bloquea la unidad con `select_for_update` y exige que esté disponible: de dos altas
    simultáneas sobre la misma unidad, la segunda espera y encuentra la unidad ya bloqueada.
    Con `lead`, lo convierte en la misma transacción: si no se puede (otro proyecto, ya
    convertido o descartado), no se crea la venta. Con `draft`, lo borra en la misma transacción
    (si la venta falla, el borrador sigue).
    """
    if not isinstance(seller, SellerProfile):  # un usuario del equipo: su ficha de vendedor
        seller = SellerProfile.for_user(seller, by=user)
    if co_buyer is not None and co_buyer.pk == customer.pk:
        raise SaleError(CO_BUYER_SAME)
    if agreed_price <= 0:
        raise SaleError('El precio pactado debe ser mayor que cero.')
    if _money(agreed_price) != agreed_price:
        raise SaleError('El precio pactado debe tener como máximo 2 decimales.')
    if not Decimal('0') < initial_pct <= Decimal('100'):
        raise SaleError('El porcentaje de inicial debe ser mayor que 0 y no pasar de 100.')
    if reservation_date < MIN_DATE:
        raise SaleError(MIN_DATE_MESSAGE)
    initial = initial_for(agreed_price, initial_pct)
    try:
        validate_plan(lines, initial)
        validate_delivery(lines, agreed_price, initial)
    except PlanError as exc:
        raise SaleError(str(exc)) from exc

    with transaction.atomic():
        locked = (
            Unit.objects.select_for_update(of=('self',))
            .select_related('building__project')
            .get(pk=unit.pk)
        )
        if locked.status != Unit.Status.DISPONIBLE:
            raise SaleError(f'La unidad {locked.number} no está disponible ({locked.get_status_display()}).')
        currency = locked.building.project.currency
        try:
            with transaction.atomic():
                sale = Sale.objects.create(
                    number=next_sale_number(reservation_date.year),
                    customer=customer,
                    co_buyer=co_buyer,
                    unit=locked,
                    seller=seller,
                    reservation_date=reservation_date,
                    agreed_price=Money(agreed_price, currency),
                    initial_pct=initial_pct,
                    initial_amount=Money(initial, currency),
                    delivery_balance=Money(agreed_price - initial, currency),
                    currency=currency,
                    status=Sale.Status.SEPARADA,
                    created_by=user,
                    updated_by=user,
                )
        except IntegrityError as exc:
            # Respaldo del candado: la restricción de la base no deja dos ventas vivas.
            raise SaleError('La unidad ya tiene una venta vigente.') from exc
        PlanItem.objects.bulk_create([
            PlanItem(
                sale=sale, kind=line.kind, order=line.order, due_date=line.due_date,
                amount=Money(line.amount, currency), paid_amount=Money(Decimal('0'), currency),
                created_by=user, updated_by=user,
            )
            for line in sorted(lines, key=lambda line: line.order)
        ])
        unit_status = _sync_unit(sale, user)
        _audit(
            sale, user, 'create', None, unit_status=unit_status,
            customer=str(customer.pk), seller=str(seller.pk),
            co_buyer=str(co_buyer.pk) if co_buyer is not None else None,
            agreed_price=str(sale.agreed_price.amount), initial_amount=str(initial), currency=currency,
        )
        from .commissions import create_for_sale

        create_for_sale(sale, user)
        if lead is not None:
            from .leads import LeadError, convert_lead

            try:
                convert_lead(lead, sale, user)
            except LeadError as exc:
                raise SaleError(str(exc)) from exc
        if draft is not None:
            # Último paso: si algo falló arriba, la transacción se deshace y el borrador sigue.
            draft.delete()
    return sale


# ---------------------------------------------------------------------------
# Co-comprador y promesa
# ---------------------------------------------------------------------------

CO_BUYER_SAME = 'El co-comprador no puede ser el mismo cliente que el comprador.'
_CO_BUYER_CLOSED = (Sale.Status.ENTREGADA, Sale.Status.CANCELADA)


def set_co_buyer(sale, co_buyer, *, user) -> Sale:
    """Pone o quita (`None`) el co-comprador mientras la venta no esté entregada ni cancelada."""
    with transaction.atomic():
        locked = _lock_sale(sale)
        if locked.status in _CO_BUYER_CLOSED:
            raise SaleError(f'Una venta {locked.get_status_display().lower()} no admite cambiar el co-comprador.')
        if co_buyer is not None and co_buyer.pk == locked.customer_id:
            raise SaleError(CO_BUYER_SAME)
        old = locked.co_buyer_id
        if old != (co_buyer.pk if co_buyer is not None else None):
            locked.co_buyer = co_buyer
            locked.updated_by = user
            locked.save(update_fields=['co_buyer', 'updated_by', 'updated_at'])
            AuditLog.log(
                tenant=_tenant(),
                user=user,
                action='update',
                model_name='Sale',
                object_id=locked.pk,
                object_repr=str(locked),
                changes={'co_buyer': {
                    'old': str(old) if old else None,
                    'new': str(co_buyer.pk) if co_buyer is not None else None,
                }},
            )
    sale.refresh_from_db()
    return sale


def set_promise_signed(sale, signed_on, *, user) -> Sale:
    """Registra (o borra, con `None`) la fecha de firma de la promesa de compraventa."""
    if signed_on is not None:
        if signed_on > timezone.localdate():
            raise SaleError('La fecha de firma de la promesa no puede ser futura.')
        if signed_on < sale.reservation_date:
            raise SaleError('La promesa no puede firmarse antes de la fecha de separación de la venta.')
    with transaction.atomic():
        locked = _lock_sale(sale)
        if locked.status == Sale.Status.CANCELADA:
            raise SaleError('Una venta cancelada no admite promesa de compraventa.')
        old = locked.promise_signed_on
        if old != signed_on:
            locked.promise_signed_on = signed_on
            locked.updated_by = user
            locked.save(update_fields=['promise_signed_on', 'updated_by', 'updated_at'])
            AuditLog.log(
                tenant=_tenant(),
                user=user,
                action='update',
                model_name='Sale',
                object_id=locked.pk,
                object_repr=str(locked),
                changes={'promise_signed_on': {
                    'old': old.isoformat() if old else None,
                    'new': signed_on.isoformat() if signed_on else None,
                }},
            )
    sale.refresh_from_db()
    return sale


# ---------------------------------------------------------------------------
# Estado
# ---------------------------------------------------------------------------


def separation_item(sale):
    """Ítem cuyo pago activa la venta: la separación o, si el plan no la tiene, el primer cobrable."""
    items = sale.items.exclude(kind=PlanItem.Kind.ENTREGA).order_by('order')
    return items.filter(kind=PlanItem.Kind.SEPARACION).first() or items.first()


def separation_confirmed(item) -> bool:
    """P3: ¿el dinero que saldó la separación está asegurado?

    Hace falta al menos un pago vigente aplicado al ítem, y todos los vigentes deben ser de caja
    o tener el depósito confirmado.
    """
    payments = list(
        SalePayment.objects.filter(allocations__item=item, status=SalePayment.Status.COMPLETADO)
        .order_by().values_list('destination', 'deposit_confirmed')
        .distinct()
    )
    return bool(payments) and all(
        destination == SalePayment.Destination.CAJA or confirmed for destination, confirmed in payments
    )


def _target_status(sale) -> str:
    item = separation_item(sale)
    secured = (
        item is not None
        and item.status == PlanItem.Status.PAGADO
        and separation_confirmed(item)
    )
    if not secured:
        return Sale.Status.SEPARADA
    if sale.pending_total == 0:
        return Sale.Status.INICIAL_SALDADO
    return Sale.Status.ACTIVA


def refresh_sale_status(sale, *, user=None) -> None:
    """Recalcula el estado según el plan (P3): `separada` hasta que la separación esté pagada y
    confirmada, `activa` después, `inicial_saldado` sin pendiente. También retrocede (anulación
    de pagos). `borrador`, `entregada` y `cancelada` no se tocan. La unidad sigue a la venta y la
    comisión del vendedor, a su regla (`commissions.sync_commission`).
    """
    from .commissions import sync_commission

    with transaction.atomic():
        locked = _lock_sale(sale)
        if locked.status in _RECALCULABLE:
            new_status = _target_status(locked)
            if new_status != locked.status:
                old_status = locked.status
                locked.status = new_status
                fields = ['status', 'updated_at']
                if user is not None:
                    locked.updated_by = user
                    fields.append('updated_by')
                locked.save(update_fields=fields)
                unit_status = _sync_unit(locked, user)
                _audit(locked, user, 'update', old_status, unit_status=unit_status)
        # La comisión sigue al plan aunque el estado no cambie (p. ej. la firma pagada en `activa`).
        sync_commission(locked, user=user)
    sale.status = locked.status


def check_cancelable(sale, reason: str) -> str:
    """Valida motivo y estado sin tocar nada (para hacerlo antes de gastar un código TOTP); devuelve el motivo."""
    reason = (reason or '').strip()
    if not reason:
        raise SaleError('Indique el motivo de la cancelación.')
    if sale.status not in _CANCELABLE:
        raise SaleError(f'Una venta {sale.get_status_display().lower()} no se puede cancelar.')
    return reason


def cancel_sale(sale, *, reason: str, user, authorizer=None) -> Decimal:
    """Cancela la venta con motivo y libera la unidad. Los pagos no se anulan (P8): devuelve lo
    cobrado del inicial para registrar la devolución aparte. La comisión `pendiente` se cancela;
    `ganada` y `pagada` quedan como están. `authorizer` (dueño o administrador que dio su código)
    queda en la auditoría. `user=None` es el sistema (liberación automática de separaciones
    vencidas, `holds.release_expired`): la auditoría lleva `automatic=True` y no se pide autorización."""
    reason = (reason or '').strip()
    if not reason:
        raise SaleError('Indique el motivo de la cancelación.')
    with transaction.atomic():
        locked = _lock_sale(sale)
        if locked.status not in _CANCELABLE:
            raise SaleError(f'Una venta {locked.get_status_display().lower()} no se puede cancelar.')
        collected = locked.paid_total
        old_status = locked.status
        locked.status = Sale.Status.CANCELADA
        locked.cancel_reason = reason
        locked.cancelled_at = timezone.now()
        locked.cancelled_by = user
        locked.updated_by = user
        locked.save(update_fields=[
            'status', 'cancel_reason', 'cancelled_at', 'cancelled_by', 'updated_by', 'updated_at',
        ])
        unit_status = _sync_unit(locked, user)
        _audit(
            locked, user, 'update', old_status, unit_status=unit_status,
            reason=reason, collected=str(_money(collected)),
            **({'automatic': True} if user is None else {}),
            **({'authorized_by': {'id': authorizer.pk, 'name': authorizer.get_full_name()}} if authorizer else {}),
        )
        from .commissions import cancel_for_sale

        cancel_for_sale(locked, user)
    sale.refresh_from_db()
    return _money(collected)


def mark_delivered(sale, user) -> None:
    """Marca la venta `entregada`; sólo desde `inicial_saldado` y sin depósitos por confirmar."""
    with transaction.atomic():
        locked = _lock_sale(sale)
        if locked.status != Sale.Status.INICIAL_SALDADO:
            raise SaleError('Sólo se entrega una venta con el inicial saldado.')
        unconfirmed = SalePayment.objects.filter(
            sale_id=locked.pk, status=SalePayment.Status.COMPLETADO,
            destination=SalePayment.Destination.BANCO, deposit_confirmed=False,
        ).count()
        if unconfirmed:
            raise SaleError(
                f'La venta tiene {unconfirmed} depósito(s) sin confirmar; '
                'confírmelos antes de entregar la unidad.'
            )
        old_status = locked.status
        locked.status = Sale.Status.ENTREGADA
        locked.updated_by = user
        locked.save(update_fields=['status', 'updated_by', 'updated_at'])
        unit_status = _sync_unit(locked, user)
        _audit(locked, user, 'update', old_status, unit_status=unit_status)
    sale.refresh_from_db()
