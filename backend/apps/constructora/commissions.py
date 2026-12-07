"""Comisión del vendedor: alta con la venta, ganada por la regla del proyecto, pago y cancelación.

La comisión copia la regla del proyecto al crear la venta (`kind`, `value`, `earned_on`); cambiar
la regla después no toca las existentes. Base del porcentaje: el precio pactado. Se paga en la
moneda del proyecto con una salida de caja (sólo RD$) o de banco (cuenta de la misma moneda).

Orden de bloqueo (el del módulo): venta → comisión → turno de caja o cuenta de banco. Toda
transición y cambio de monto deja `AuditLog` en la misma transacción.
"""
import logging
from datetime import date as date_cls
from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from djmoney.money import Money

from apps.audit.models import AuditLog
from apps.cashbox.models import BankAccount, BankMovement, CashMovement
from apps.cashbox.services import find_open_session

from .models import Commission, PlanItem, Project, Sale, SalePayment
from .sales import MIN_DATE, MIN_DATE_MESSAGE, _lock_sale, _money, _tenant

CASH_CURRENCY = 'DOP'
CANCEL_BY_SALE = 'Venta cancelada'
WARNING_KEY = 'warning'

logger = logging.getLogger(__name__)

# Estados de la venta en que la regla puede cumplirse.
_SIGNED = (Sale.Status.ACTIVA, Sale.Status.INICIAL_SALDADO, Sale.Status.ENTREGADA)
_INITIAL_PAID = (Sale.Status.INICIAL_SALDADO, Sale.Status.ENTREGADA)
# Venta en la que la comisión ya no se mueve sola.
_FROZEN_SALE = (Sale.Status.BORRADOR, Sale.Status.CANCELADA)


class CommissionError(ValueError):
    """La operación sobre la comisión no procede (400). `code`: `estado`, `efectivo_moneda`,
    `sin_turno`, `cuenta`, `moneda_cuenta`, `regla`, `motivo`, `monto`, `fecha`, `destino`; en lote
    también `no_ganada` (con `ids`) y `monedas_mezcladas`."""

    def __init__(self, code: str, message: str, **extra):
        super().__init__(message)
        self.code = code
        self.extra = extra  # datos para la respuesta, p. ej. `ids` de las comisiones culpables


def commission_amount(*, kind: str, value: Decimal, price: Decimal) -> Decimal:
    """Monto de la comisión al centavo (ROUND_HALF_UP): `porcentaje` del precio o monto `fijo`."""
    if kind == Project.CommissionType.PORCENTAJE:
        return _money(price * value / 100)
    if kind == Project.CommissionType.FIJO:
        return _money(value)
    raise ValueError(f'Tipo de comisión desconocido: {kind}.')


def _label(commission) -> str:
    return f'Comisión de la venta {commission.sale.number}'


def _audit(commission, user, changes, action='update', **extra):
    AuditLog.log(
        tenant=_tenant(),
        user=user,
        action=action,
        model_name='Commission',
        object_id=commission.pk,
        object_repr=_label(commission),
        changes=changes,
        extra_data={
            'sale': commission.sale.number,
            'seller': str(commission.seller_id),
            'amount': str(commission.amount.amount),
            'currency': str(commission.amount.currency),
            **extra,
        },
    )


def _save(commission, user, fields):
    commission.updated_by = user if user is not None else commission.updated_by
    commission.save(update_fields=[*fields, 'updated_by', 'updated_at'])


# ---------------------------------------------------------------------------
# Alta y regla
# ---------------------------------------------------------------------------


def create_for_sale(sale, user) -> Commission | None:
    """Crea la comisión `pendiente` de la venta con la regla del proyecto; `None` si el proyecto
    no la tiene encendida. Se llama dentro de la transacción de `create_sale`."""
    project = sale.unit.building.project
    if not project.commission_enabled:
        return None
    if (
        project.commission_type not in Project.CommissionType.values
        or project.commission_value is None or project.commission_value <= 0
        or project.commission_earned_on not in Project.CommissionEarnedOn.values
    ):
        # Regla incompleta (p. ej. editada desde el admin de Django): no tumba la venta.
        logger.warning(
            'Proyecto %s con comisión encendida pero regla incompleta; la venta %s queda sin comisión.',
            project.code, sale.number,
        )
        return None
    currency = sale.currency
    price = sale.agreed_price.amount
    amount = commission_amount(kind=project.commission_type, value=project.commission_value, price=price)
    if amount <= 0:
        # Un porcentaje ínfimo de un precio chico redondea a cero: no hay comisión que pagar.
        return None
    commission = Commission.objects.create(
        sale=sale,
        seller=sale.seller,
        kind=project.commission_type,
        value=project.commission_value,
        base=Money(price, currency),
        amount=Money(amount, currency),
        earned_on=project.commission_earned_on,
        status=Commission.Status.PENDIENTE,
        created_by=user,
        updated_by=user,
    )
    _audit(
        commission, user, {'status': {'old': None, 'new': commission.status}}, action='create',
        kind=commission.kind, value=str(commission.value), earned_on=commission.earned_on,
        base=str(price),
    )
    return commission


def condition_met(commission) -> bool:
    """¿Se cumple la regla? (Q11)

    `al_firmar`: venta activa o más adelante, todos los ítems `firma` pagados y ningún pago vigente
    aplicado a la firma con el depósito sin confirmar (sin ítem `firma`, basta con la venta activa). `al_saldar_inicial`: venta con el inicial saldado o entregada y sin
    pagos al banco vigentes por confirmar. `manual`: nunca sola.
    """
    sale = commission.sale
    if commission.earned_on == Project.CommissionEarnedOn.AL_FIRMAR:
        if sale.status not in _SIGNED:
            return False
        if PlanItem.objects.filter(sale_id=sale.pk, kind=PlanItem.Kind.FIRMA).exclude(
            status=PlanItem.Status.PAGADO,
        ).exists():
            return False
        # Dinero firme: ningún pago vigente aplicado a la firma puede ser un depósito sin confirmar.
        return not SalePayment.objects.filter(
            sale_id=sale.pk, status=SalePayment.Status.COMPLETADO,
            destination=SalePayment.Destination.BANCO, deposit_confirmed=False,
            allocations__item__kind=PlanItem.Kind.FIRMA,
        ).exists()
    if commission.earned_on == Project.CommissionEarnedOn.AL_SALDAR_INICIAL:
        if sale.status not in _INITIAL_PAID:
            return False
        return not SalePayment.objects.filter(
            sale_id=sale.pk, status=SalePayment.Status.COMPLETADO,
            destination=SalePayment.Destination.BANCO, deposit_confirmed=False,
        ).exists()
    return False


def _lock(commission):
    """Bloquea venta y comisión (en ese orden) y devuelve la comisión con su venta bloqueada."""
    sale = _lock_sale(commission.sale)
    locked = Commission.objects.select_for_update().get(pk=commission.pk)
    locked.sale = sale
    return locked


def _sync_locked(commission, user) -> None:
    status_ = commission.status
    if status_ == Commission.Status.CANCELADA or commission.sale.status in _FROZEN_SALE:
        return
    manual = commission.earned_on == Project.CommissionEarnedOn.MANUAL
    if status_ == Commission.Status.PENDIENTE:
        if condition_met(commission):
            commission.status = Commission.Status.GANADA
            commission.earned_at = timezone.now()
            _save(commission, user, ['status', 'earned_at'])
            _audit(commission, user, {'status': {'old': status_, 'new': commission.status}}, rule=commission.earned_on)
    elif status_ == Commission.Status.GANADA:
        if not manual and not condition_met(commission):
            commission.status = Commission.Status.PENDIENTE
            commission.earned_at = None
            _save(commission, user, ['status', 'earned_at'])
            _audit(
                commission, user, {'status': {'old': status_, 'new': commission.status}},
                rule=commission.earned_on, reason='La condición de la regla dejó de cumplirse.',
            )
    elif status_ == Commission.Status.PAGADA:
        if not manual and not condition_met(commission) and not _warned(commission):
            # Ya salió el dinero: no se toca, queda la advertencia para revisarla (una vez por
            # evento: no se repite mientras la condición siga sin cumplirse).
            _audit(
                commission, user, {}, rule=commission.earned_on,
                **{WARNING_KEY: 'La comisión está pagada y la condición de la regla dejó de cumplirse.'},
                sale_status=commission.sale.status,
            )


def _warned(commission) -> bool:
    """¿La última entrada de auditoría de la comisión ya es la advertencia de condición perdida?"""
    last = (
        AuditLog.objects.filter(model_name='Commission', object_id=str(commission.pk))
        .order_by('-timestamp').values_list('extra_data', flat=True).first()
    )
    return bool(last) and WARNING_KEY in last


def sync_commission(sale, user=None) -> None:
    """Pone la comisión de la venta al día con su regla (Q12). Sin comisión, una sola consulta."""
    pk = Commission.objects.filter(sale_id=sale.pk).order_by().values_list('pk', flat=True).first()
    if pk is None:
        return
    with transaction.atomic():
        locked_sale = _lock_sale(sale)
        commission = Commission.objects.select_for_update().get(pk=pk)
        commission.sale = locked_sale
        _sync_locked(commission, user)


def cancel_for_sale(sale, user) -> None:
    """Al cancelar la venta: la comisión `pendiente` pasa a `cancelada`; `ganada` y `pagada` quedan.
    Quien llama tiene la venta bloqueada."""
    commission = (
        Commission.objects.select_for_update()
        .filter(sale_id=sale.pk, status=Commission.Status.PENDIENTE).first()
    )
    if commission is None:
        return
    commission.sale = sale
    _cancel(commission, CANCEL_BY_SALE, user)


# ---------------------------------------------------------------------------
# Acciones del admin
# ---------------------------------------------------------------------------


def _reason(reason: str) -> str:
    reason = (reason or '').strip()
    if not reason:
        raise CommissionError('motivo', 'Indique el motivo.')
    return reason


def mark_earned(commission, user) -> None:
    """Marca ganada a mano una comisión de regla `manual` que está `pendiente`."""
    with transaction.atomic():
        locked = _lock(commission)
        if locked.earned_on != Project.CommissionEarnedOn.MANUAL:
            raise CommissionError(
                'regla', 'Sólo se marca ganada a mano una comisión de regla manual; las demás se ganan solas.',
            )
        if locked.status != Commission.Status.PENDIENTE:
            raise CommissionError('estado', f'La comisión está {locked.get_status_display().lower()}.')
        locked.status = Commission.Status.GANADA
        locked.earned_at = timezone.now()
        _save(locked, user, ['status', 'earned_at'])
        _audit(locked, user, {'status': {'old': Commission.Status.PENDIENTE, 'new': locked.status}}, rule='manual')
    commission.refresh_from_db()


def set_amount(commission, amount: Decimal, *, reason: str, user) -> None:
    """Cambia el monto (sólo `pendiente` o `ganada`), con motivo; audita el viejo y el nuevo."""
    reason = _reason(reason)
    amount = Decimal(amount)
    if amount <= 0:
        raise CommissionError('monto', 'El monto debe ser mayor que cero.')
    if _money(amount) != amount:
        raise CommissionError('monto', 'El monto debe tener como máximo 2 decimales.')
    with transaction.atomic():
        locked = _lock(commission)
        if locked.status not in (Commission.Status.PENDIENTE, Commission.Status.GANADA):
            raise CommissionError(
                'estado', f'No se cambia el monto de una comisión {locked.get_status_display().lower()}.',
            )
        old = locked.amount.amount
        locked.amount = Money(amount, locked.amount.currency)
        locked.amount_edited = True
        _save(locked, user, ['amount', 'amount_currency', 'amount_edited'])
        _audit(
            locked, user, {'amount': {'old': str(old), 'new': str(amount)}}, reason=reason,
        )
    commission.refresh_from_db()


def _cancel(locked, reason, user):
    old = locked.status
    locked.status = Commission.Status.CANCELADA
    locked.cancel_reason = reason
    _save(locked, user, ['status', 'cancel_reason'])
    _audit(locked, user, {'status': {'old': old, 'new': locked.status}}, reason=reason)


def cancel_commission(commission, *, reason: str, user) -> None:
    """Cancela una comisión `pendiente` o `ganada`, con motivo."""
    reason = _reason(reason)
    with transaction.atomic():
        locked = _lock(commission)
        if locked.status not in (Commission.Status.PENDIENTE, Commission.Status.GANADA):
            raise CommissionError('estado', f'Una comisión {locked.get_status_display().lower()} no se cancela.')
        _cancel(locked, reason, user)
    commission.refresh_from_db()


def _currency_label(currency: str) -> str:
    return 'US$' if currency == 'USD' else 'RD$' if currency == 'DOP' else currency


def _check_date(date) -> None:
    if not isinstance(date, date_cls) or date > timezone.localdate():
        raise CommissionError('fecha', 'La fecha del pago no puede ser futura.')
    if date < MIN_DATE:
        raise CommissionError('fecha', MIN_DATE_MESSAGE)


def _check_destination(destination) -> None:
    if destination not in Commission.Destination.values:
        raise CommissionError('destino', 'El destino del pago debe ser caja o banco.')


def _check_payable(commissions, *, destination, bank_account, user, batch, lock_account=False):
    """Reglas de un pago (de una comisión o de un lote) y devuelve `(cuenta, turno)`.

    Orden: todas `ganada` → una sola moneda → regla del destino (US$ sólo banco, la caja pide turno
    abierto) → cuenta de banco activa y de la misma moneda. `batch` sólo cambia el código del primer
    error (`no_ganada` con la lista de ids, en vez de `estado`). Con `lock_account` toma la cuenta con
    `select_for_update` (dentro de la transacción del pago); sin él, sólo la lee.
    """
    not_earned = [c for c in commissions if c.status != Commission.Status.GANADA]
    if not_earned:
        if not batch:
            raise CommissionError(
                'estado',
                f'Sólo se paga una comisión ganada; ésta está {not_earned[0].get_status_display().lower()}.',
            )
        raise CommissionError(
            'no_ganada', 'Sólo se pagan comisiones ganadas: quite las que no lo están.',
            ids=[str(c.pk) for c in not_earned],
        )
    currencies = {str(c.amount.currency) for c in commissions}
    if len(currencies) > 1:
        raise CommissionError(
            'monedas_mezcladas', 'Un lote lleva comisiones de una sola moneda (RD$ o US$): sepárelas.',
        )
    currency = currencies.pop()
    if destination == Commission.Destination.CAJA:
        if bank_account is not None:
            raise CommissionError('destino', 'La cuenta de banco sólo aplica a pagos por banco.')
        if currency != CASH_CURRENCY:
            raise CommissionError(
                'efectivo_moneda',
                'La caja sólo entrega efectivo en RD$: pague esta comisión desde una cuenta de banco '
                f'en {_currency_label(currency)}.',
            )
        session = find_open_session(user)
        if session is None:
            raise CommissionError('sin_turno', 'No hay un turno de caja abierto para entregar el efectivo.')
        return None, session
    if bank_account is None:
        raise CommissionError('cuenta', 'Indique la cuenta de banco del pago.')
    manager = BankAccount.objects.select_for_update() if lock_account else BankAccount.objects
    account = manager.get(pk=bank_account.pk)
    if not account.is_active:
        raise CommissionError('cuenta', 'La cuenta de banco no está activa.')
    if account.currency != currency:
        raise CommissionError(
            'moneda_cuenta',
            f'La cuenta de banco es en {account.get_currency_display()} y la comisión en '
            f'{_currency_label(currency)}: la moneda debe coincidir.',
        )
    return account, None


def check_pay(commission, *, destination, bank_account, date, user) -> None:
    """Revisa, sin tocar nada, que `pay_commission` aceptaría este pago (para pedir el código TOTP
    sólo cuando lo demás ya está bien)."""
    _check_date(date or timezone.localdate())
    _check_destination(destination)
    _check_payable([commission], destination=destination, bank_account=bank_account, user=user, batch=False)


def check_pay_batch(commissions, *, destination, bank_account, date, user) -> None:
    """Lo mismo para un lote (orden: estado → moneda → destino → cuenta → fecha)."""
    _check_destination(destination)
    _check_payable(commissions, destination=destination, bank_account=bank_account, user=user, batch=True)
    _check_date(date or timezone.localdate())


def _apply_payment(locked, *, destination, account, session, reference, date, user, authorizer=None) -> None:
    """Crea la salida de caja o de banco de una comisión ya bloqueada y validada y la marca pagada.
    Camino único del pago: lo usan `pay_commission` y `pay_commissions_batch`."""
    sale = locked.sale
    description = f'Comisión de {locked.seller.get_full_name()} por la venta {sale.number}'[:300]
    if destination == Commission.Destination.CAJA:
        locked.cash_movement = CashMovement.objects.create(
            session=session, movement_type='outflow', category='seller_commission',
            amount=locked.amount, description=description, reference=reference or sale.number,
            recorded_by=user,
        )
        fields = ['cash_movement']
    else:
        locked.bank_account = account
        locked.bank_movement = BankMovement.objects.create(
            account=account, movement_type='outflow', category='seller_commission',
            amount=locked.amount, date=date, reference=reference, description=description,
            confirmed=False, recorded_by=user, created_by=user, updated_by=user,
        )
        fields = ['bank_account', 'bank_movement']

    locked.status = Commission.Status.PAGADA
    locked.paid_at = date
    locked.paid_reference = reference
    locked.paid_destination = destination
    locked.paid_by = user
    _save(locked, user, ['status', 'paid_at', 'paid_reference', 'paid_destination', 'paid_by', *fields])
    _audit(
        locked, user, {'status': {'old': Commission.Status.GANADA, 'new': locked.status}},
        action='payment', destination=destination, paid_at=date.isoformat(), reference=reference,
        cash_movement=str(locked.cash_movement_id) if locked.cash_movement_id else None,
        bank_movement=str(locked.bank_movement_id) if locked.bank_movement_id else None,
        **({'authorized_by': {'id': authorizer.pk, 'name': authorizer.get_full_name()}} if authorizer else {}),
    )


def pay_commission(commission, *, destination, bank_account, reference: str, date, user, authorizer=None) -> None:
    """Paga una comisión `ganada` con una salida de caja (RD$, turno abierto) o de banco (cuenta
    activa de la moneda del proyecto). Idempotente: la comisión se toma con `select_for_update` y
    el estado se revisa ya bloqueada, así que el segundo intento da `estado` y no crea otra salida.
    `authorizer` (quien dio su código TOTP) queda en la auditoría.
    """
    date = date or timezone.localdate()
    _check_date(date)
    _check_destination(destination)
    reference = (reference or '').strip()

    with transaction.atomic():
        locked = _lock(commission)
        account, session = _check_payable(
            [locked], destination=destination, bank_account=bank_account, user=user, batch=False,
            lock_account=True,
        )
        _apply_payment(
            locked, destination=destination, account=account, session=session, reference=reference,
            date=date, user=user, authorizer=authorizer,
        )
    commission.refresh_from_db()


def pay_commissions_batch(
    commissions, *, destination, bank_account, reference: str, date, user, authorizer=None,
) -> list[Commission]:
    """Paga varias comisiones `ganada` de la misma moneda en una sola transacción (todas o ninguna).

    Cada comisión lleva su propia salida de caja o de banco (la misma referencia) por el mismo camino
    que el pago individual. Se bloquean todas (por pk, siempre en el mismo orden: dos lotes que se
    cruzan no se traban ni pagan dos veces) antes de revisar su estado. Devuelve las comisiones pagadas.
    """
    date = date or timezone.localdate()
    reference = (reference or '').strip()
    ordered = sorted(commissions, key=lambda c: c.pk)
    with transaction.atomic():
        locked = [_lock(c) for c in ordered]
        _check_destination(destination)
        account, session = _check_payable(
            locked, destination=destination, bank_account=bank_account, user=user, batch=True, lock_account=True,
        )
        _check_date(date)
        for item in locked:
            _apply_payment(
                item, destination=destination, account=account, session=session, reference=reference,
                date=date, user=user, authorizer=authorizer,
            )
    return locked
