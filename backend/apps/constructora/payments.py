"""Pagos de ventas: conversión de moneda, reparto en el plan, caja o banco y confirmación del depósito.

Orden de bloqueo (el del módulo): venta → turno de caja o cuenta de banco → contador → unidad. Todo pago toma
primero la venta con `select_for_update` y sólo entonces lee lo pendiente, así que dos pagos
simultáneos se ordenan y el segundo ve lo que dejó el primero.
"""
from datetime import date as date_cls
from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from djmoney.money import Money

from apps.audit.models import AuditLog
from apps.cashbox.models import BankAccount, BankMovement, CashMovement
from apps.cashbox.services import find_open_session
from apps.users.authz import has_perm

from .models import PaymentAllocation, PlanItem, Sale, SalePayment, SaleSequence
from .notifications import queue_payment_notice
from .printouts import fmt_money, symbol
from .rates import CURRENCIES, convert, rate_for
from .sales import (
    MIN_DATE,
    MIN_DATE_MESSAGE,
    _lock_sale,
    _money,
    _tenant,
    check_plan_total,
    next_number,
    refresh_sale_status,
)

RATE_OVERRIDE = 'constructora.rate.override'
RATE_PLACES = Decimal('0.0001')
ZERO = Decimal('0')
CASH_CURRENCY = 'DOP'

VENTA_ENTREGADA = 'No se puede anular un pago de una venta entregada.'

PAYABLE = (Sale.Status.SEPARADA, Sale.Status.ACTIVA, Sale.Status.INICIAL_SALDADO)


class PaymentError(ValueError):
    """El pago no procede. `code` lo clasifica (`tasa_sin_permiso` es 403; el resto, 400)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


# ---------------------------------------------------------------------------
# Reparto
# ---------------------------------------------------------------------------


def _item_status(item) -> str:
    if item.pending.amount <= 0:
        return PlanItem.Status.PAGADO
    if item.paid_amount.amount > 0:
        return PlanItem.Status.PARCIAL
    return PlanItem.Status.PENDIENTE


def allocate(payment, items) -> list[PaymentAllocation]:
    """Reparte `payment.converted_amount` sobre `items`, en el orden dado, sin pasar de lo
    pendiente de cada uno. Nunca toca `entrega`. Actualiza `paid_amount` y `status`.

    Quien llama tiene la venta bloqueada y ya comprobó que el monto cabe en lo pendiente;
    si sobra algo es un error de programación y se lanza `PaymentError`.
    """
    currency = str(payment.converted_amount.currency)
    remaining = payment.converted_amount.amount
    user = payment.created_by
    allocations = []
    position = 0
    for item in items:
        if remaining <= 0:
            break
        if item.kind == PlanItem.Kind.ENTREGA:
            continue
        pending = item.pending.amount
        if pending <= 0:
            continue
        part = min(remaining, pending)
        item.paid_amount = Money(item.paid_amount.amount + part, currency)
        item.status = _item_status(item)
        item.updated_by = user
        item.save(update_fields=['paid_amount', 'paid_amount_currency', 'status', 'updated_by', 'updated_at'])
        position += 1
        allocations.append(PaymentAllocation.objects.create(
            payment=payment, item=item, position=position, amount=Money(part, currency),
            created_by=user, updated_by=user,
        ))
        remaining -= part
    if remaining > 0:
        raise PaymentError('excede', 'El pago excede lo pendiente de los ítems del plan.')
    return allocations


def _ordered_items(sale, item_ids):
    """Ítems cobrables con pendiente: primero los elegidos (en el orden dado) y luego el resto
    por fecha de vencimiento y orden del plan."""
    items = [
        item for item in sale.items.exclude(kind=PlanItem.Kind.ENTREGA).order_by('due_date', 'order')
        if item.pending.amount > 0
    ]
    if not item_ids:
        return items
    by_id = {item.pk: item for item in items}
    chosen = []
    for item_id in item_ids:
        item = by_id.get(item_id)
        if item is None or item in chosen:
            raise PaymentError(
                'items_invalidos',
                'Los ítems elegidos deben ser cuotas pendientes de esta venta (la entrega no se cobra).',
            )
        chosen.append(item)
    return chosen + [item for item in items if item not in chosen]


# ---------------------------------------------------------------------------
# Validación y tasa
# ---------------------------------------------------------------------------


def _validate_input(amount, date, method, destination):
    currency = str(amount.currency)
    if currency not in CURRENCIES:
        raise PaymentError('moneda_invalida', 'La moneda del pago debe ser US$ o RD$.')
    value = amount.amount
    if value <= 0:
        raise PaymentError('monto_invalido', 'El monto debe ser mayor que cero.')
    if _money(value) != value:
        raise PaymentError('monto_invalido', 'El monto debe tener como máximo 2 decimales.')
    if not isinstance(date, date_cls) or date > timezone.localdate():
        raise PaymentError('fecha_invalida', 'La fecha del pago no puede ser futura.')
    if date < MIN_DATE:
        raise PaymentError('fecha_invalida', MIN_DATE_MESSAGE)
    if method not in SalePayment.Method.values:
        raise PaymentError('metodo_invalido', 'Método de pago no válido.')
    if destination not in SalePayment.Destination.values:
        raise PaymentError('destino_invalido', 'El destino del pago debe ser caja o banco.')
    if destination == SalePayment.Destination.CAJA and currency != CASH_CURRENCY:
        # El cuadre del turno suma montos sin mirar la moneda: la caja sólo recibe pesos.
        raise PaymentError(
            'efectivo_moneda',
            'Por ahora la caja sólo recibe efectivo en RD$. '
            'Registra los US$ como depósito a una cuenta de banco en US$.',
        )


def _resolve_rate(*, currency, project_currency, date, rate, user):
    """Devuelve `(tasa, fuente, editada, original)`.

    DOP a un proyecto en USD divide por la venta; USD a un proyecto en DOP multiplica por la
    compra. En otra moneda la tasa viene siempre en el cuerpo: el servidor nunca la elige solo.
    Igual a la precargada no es una edición; distinta (o sin precargada) exige permiso.
    """
    if currency == project_currency:
        return Decimal('1'), SalePayment.RateSource.NONE, False, None
    if rate is None:
        raise PaymentError(
            'sin_tasa',
            f'El pago es en {symbol(currency)} y el proyecto en {symbol(project_currency)}: '
            'indique la tasa de cambio del pago.',
        )
    rate = Decimal(rate)
    if rate <= 0 or rate.quantize(RATE_PLACES) != rate:
        raise PaymentError('tasa_invalida', 'La tasa debe ser mayor que 0 y tener como máximo 4 decimales.')
    prefilled = rate_for(date)
    side = None
    if prefilled is not None:
        side = prefilled.sell if currency == 'DOP' else prefilled.buy
    if rate == side:
        return side, prefilled.source, False, None
    if not has_perm(user, RATE_OVERRIDE):
        raise PaymentError('tasa_sin_permiso', 'No tiene permiso para cambiar la tasa del pago.')
    return rate, SalePayment.RateSource.MANUAL, True, side


# ---------------------------------------------------------------------------
# Registro
# ---------------------------------------------------------------------------


def register_payment(
    *,
    sale,
    amount: Money,
    date,
    method: str,
    destination: str,
    bank_account,
    reference: str,
    rate: Decimal | None,
    item_ids,
    user,
) -> SalePayment:
    """Registra el pago, lo manda a caja o banco, lo reparte y recalcula el estado de la venta."""
    _validate_input(amount, date, method, destination)
    currency = str(amount.currency)
    value = amount.amount
    reference = (reference or '').strip()

    with transaction.atomic():
        locked = _lock_sale(sale)
        pending = locked.pending_total
        if locked.status not in PAYABLE or pending <= 0:
            raise PaymentError(
                'venta_cerrada', f'La venta {locked.number} no admite pagos ({locked.get_status_display()}).',
            )
        project_currency = locked.currency
        used_rate, source, edited, original = _resolve_rate(
            currency=currency, project_currency=project_currency, date=date, rate=rate, user=user,
        )
        converted = convert(value, currency, project_currency, used_rate)
        if converted <= 0:
            raise PaymentError('monto_invalido', 'El monto convertido a la moneda del proyecto es cero.')
        if converted > pending:
            raise PaymentError(
                'excede',
                f'El pago excede lo pendiente de la venta. '
                f'El máximo que se puede recibir es {fmt_money(pending, project_currency)}.',
            )
        items = _ordered_items(locked, item_ids)

        if destination == SalePayment.Destination.CAJA:
            if bank_account is not None:
                raise PaymentError('destino_invalido', 'La cuenta de banco sólo aplica a pagos al banco.')
            if method != SalePayment.Method.CASH:
                raise PaymentError('metodo_invalido', 'A la caja sólo entran pagos en efectivo.')
            session = find_open_session(user)
            if session is None:
                raise PaymentError('sin_turno', 'No hay un turno de caja abierto para recibir el efectivo.')
        else:
            if bank_account is None:
                raise PaymentError('cuenta_invalida', 'Indique la cuenta de banco del pago.')
            account = BankAccount.objects.select_for_update().get(pk=bank_account.pk)
            if not account.is_active:
                raise PaymentError('cuenta_invalida', 'La cuenta de banco no está activa.')
            if account.currency != currency:
                raise PaymentError(
                    'cuenta_invalida',
                    f'La cuenta de banco es en {symbol(account.currency) or account.currency} y el pago en '
                    f'{symbol(currency)}: la moneda debe coincidir.',
                )

        number = next_number(SaleSequence.Kind.PAGO, date.year)
        payment = SalePayment(
            number=number, sale=locked, date=date, amount=Money(value, currency),
            rate=used_rate, rate_source=source, rate_edited=edited, rate_original=original,
            converted_amount=Money(converted, project_currency), method=method, reference=reference,
            destination=destination, created_by=user, updated_by=user,
        )
        customer_name = locked.customer.get_full_name()
        if destination == SalePayment.Destination.CAJA:
            payment.cash_movement = CashMovement.objects.create(
                session=session, movement_type='inflow', category='sale_payment',
                amount=Money(value, currency), description=f'Pago de venta {locked.number}',
                reference=number, customer_name=customer_name, recorded_by=user,
            )
        else:
            payment.bank_account = account
            payment.bank_movement = BankMovement.objects.create(
                account=account, movement_type='inflow', category='sale_payment',
                amount=Money(value, currency), date=date, reference=reference,
                description=f'Pago {number} de la venta {locked.number} ({customer_name})'[:300],
                confirmed=False, recorded_by=user, created_by=user, updated_by=user,
            )
        payment.save()

        allocations = allocate(payment, items)
        refresh_sale_status(locked, user=user)
        changes = {'status': {'old': None, 'new': payment.status}}
        if edited:
            changes['rate'] = {'old': None if original is None else str(original), 'new': str(used_rate)}
        AuditLog.log(
            tenant=_tenant(),
            user=user,
            action='create',
            model_name='SalePayment',
            object_id=payment.pk,
            object_repr=str(payment),
            changes=changes,
            extra_data={
                'sale': locked.number,
                'amount': str(value), 'currency': currency,
                'converted_amount': str(converted), 'project_currency': project_currency,
                'rate': str(used_rate), 'rate_source': source, 'rate_edited': edited,
                'method': method, 'destination': destination,
                'allocations': [
                    {'item': str(a.item_id), 'amount': str(a.amount.amount)} for a in allocations
                ],
            },
        )
        if destination == SalePayment.Destination.CAJA:
            # Q15: el efectivo avisa al registrarse; el depósito, al confirmarse.
            queue_payment_notice(payment)
    sale.status = locked.status
    return payment


def confirm_deposit(payment, user) -> None:
    """Marca confirmado el depósito (y su movimiento de banco) y recalcula el estado de la venta."""
    with transaction.atomic():
        sale = _lock_sale(payment.sale)
        locked = SalePayment.objects.select_for_update().get(pk=payment.pk)
        if locked.status == SalePayment.Status.ANULADO:
            raise PaymentError('pago_anulado', 'El pago está anulado.')
        if locked.destination != SalePayment.Destination.BANCO:
            raise PaymentError('no_es_deposito', 'Sólo se confirman los pagos al banco.')
        if locked.deposit_confirmed:
            raise PaymentError('ya_confirmado', 'El depósito ya estaba confirmado.')
        now = timezone.now()
        locked.deposit_confirmed = True
        locked.deposit_confirmed_by = user
        locked.deposit_confirmed_at = now
        locked.updated_by = user
        locked.save(update_fields=[
            'deposit_confirmed', 'deposit_confirmed_by', 'deposit_confirmed_at', 'updated_by', 'updated_at',
        ])
        if locked.bank_movement_id:
            movement = BankMovement.objects.select_for_update().get(pk=locked.bank_movement_id)
            movement.confirmed = True
            movement.confirmed_by = user
            movement.confirmed_at = now
            movement.updated_by = user
            movement.save(update_fields=['confirmed', 'confirmed_by', 'confirmed_at', 'updated_by', 'updated_at'])
        AuditLog.log(
            tenant=_tenant(),
            user=user,
            action='update',
            model_name='SalePayment',
            object_id=locked.pk,
            object_repr=str(locked),
            changes={'deposit_confirmed': {'old': False, 'new': True}},
            extra_data={'sale': sale.number, 'bank_movement': str(locked.bank_movement_id)},
        )
        refresh_sale_status(sale, user=user)
        queue_payment_notice(locked)
    payment.refresh_from_db()


# ---------------------------------------------------------------------------
# Anulación
# ---------------------------------------------------------------------------


def void_payment(payment, *, reason: str, authorizer, user) -> None:
    """Anula el pago: revierte su reparto en el plan, saca el dinero de la caja o del banco con un
    movimiento contrario (`outflow`, `refund`), marca el pago `anulado` y recalcula la venta.

    Las asignaciones se conservan como historia; `paid_amount` de cada ítem baja en lo que el pago
    le aplicó, también si un reacomodo lo encogió (vuelve a pendiente con su fecha). Verifica que el
    plan siga sumando el inicial. Si fue efectivo exige un turno abierto. Quien llama ya validó el motivo y la
    autorización. Mismo orden de bloqueo que `register_payment`: venta → pago → turno o cuenta.
    """
    reason = (reason or '').strip()
    if not reason:
        raise PaymentError('sin_motivo', 'Indica el motivo de la anulación.')
    with transaction.atomic():
        sale = _lock_sale(payment.sale)
        if sale.status == Sale.Status.ENTREGADA:
            raise PaymentError('venta_entregada', VENTA_ENTREGADA)
        locked = SalePayment.objects.select_for_update().get(pk=payment.pk)
        if locked.status == SalePayment.Status.ANULADO:
            raise PaymentError('ya_anulado', 'El pago ya está anulado.')
        customer_name = sale.customer.get_full_name()

        cash_movement = bank_movement = None
        if locked.destination == SalePayment.Destination.CAJA:
            session = find_open_session(user)
            if session is None:
                raise PaymentError('sin_turno', 'No hay un turno de caja abierto para devolver el efectivo.')
            cash_movement = CashMovement.objects.create(
                session=session, movement_type='outflow', category='refund',
                amount=locked.amount, description=f'Anulación del pago {locked.number} de la venta {sale.number}',
                reference=locked.number, customer_name=customer_name, recorded_by=user,
            )
        else:
            account = BankAccount.objects.select_for_update().get(pk=locked.bank_account_id)
            bank_movement = BankMovement.objects.create(
                account=account, movement_type='outflow', category='refund',
                amount=locked.amount, date=timezone.localdate(), reference=locked.reference,
                description=f'Anulación del pago {locked.number} de la venta {sale.number} ({customer_name})'[:300],
                confirmed=False, recorded_by=user, created_by=user, updated_by=user,
            )

        allocations = list(locked.allocations.select_related('item').order_by('position'))
        for allocation in allocations:
            item = PlanItem.objects.select_for_update().get(pk=allocation.item_id)
            item.paid_amount = item.paid_amount - allocation.amount
            item.status = _item_status(item)
            item.updated_by = user
            item.save(update_fields=['paid_amount', 'paid_amount_currency', 'status', 'updated_by', 'updated_at'])
        # La reversión sólo baja `paid_amount`: el plan debe seguir sumando el inicial.
        check_plan_total(sale)

        locked.status = SalePayment.Status.ANULADO
        locked.voided_at = timezone.now()
        locked.voided_by = user
        locked.void_reason = reason
        locked.authorized_by = authorizer
        locked.updated_by = user
        locked.save(update_fields=[
            'status', 'voided_at', 'voided_by', 'void_reason', 'authorized_by', 'updated_by', 'updated_at',
        ])
        refresh_sale_status(sale, user=user)
        AuditLog.log(
            tenant=_tenant(),
            user=user,
            action='payment_void',
            model_name='SalePayment',
            object_id=locked.pk,
            object_repr=str(locked),
            changes={'status': {'old': SalePayment.Status.COMPLETADO, 'new': locked.status}},
            extra_data={
                'sale': sale.number,
                'reason': reason,
                'authorized_by': {'id': authorizer.pk, 'name': authorizer.get_full_name()},
                'amount': str(locked.amount.amount), 'currency': str(locked.amount.currency),
                'converted_amount': str(locked.converted_amount.amount),
                'destination': locked.destination,
                'cash_movement': str(cash_movement.pk) if cash_movement else None,
                'bank_movement': str(bank_movement.pk) if bank_movement else None,
                'allocations': [
                    {'item': str(a.item_id), 'amount': str(a.amount.amount)} for a in allocations
                ],
            },
        )
    payment.refresh_from_db()
