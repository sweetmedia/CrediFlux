"""Bloqueo de unidades que se libera solo (R7).

Una venta `separada` vence `hold_days` días después de su fecha de separación: el último día todavía
vale (`vence = reservation_date + hold_days`) y está vencida cuando hoy es posterior a esa fecha. Con
`hold_days = 0` nada vence. La tarea diaria cancela las vencidas **sin ningún pago `completado`**;
las que sí tienen dinero recibido (confirmado o no) sólo se cuentan en `pending_review`: las libera
una persona.
"""
import logging
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from .models import ConstructoraSettings, Sale, SalePayment
from .sales import _lock_sale, cancel_sale

logger = logging.getLogger(__name__)


def configured_hold_days() -> int:
    """`hold_days` del tenant sin crear la fila de configuración (0 si no existe)."""
    return ConstructoraSettings.objects.filter(singleton=1).values_list('hold_days', flat=True).first() or 0


def hold_expires_on(sale, hold_days):
    """Último día de la separación, o `None` si la venta no está `separada` o `hold_days` es 0."""
    if not hold_days or sale.status != Sale.Status.SEPARADA:
        return None
    return sale.reservation_date + timedelta(days=hold_days)


def is_hold_expired(sale, hold_days, today=None) -> bool:
    """¿Hoy es posterior al último día de la separación? (`today` por defecto, `timezone.localdate()`)."""
    expires = hold_expires_on(sale, hold_days)
    return expires is not None and (today or timezone.localdate()) > expires


def expired_sales(hold_days, today=None):
    """Ventas `separada` vencidas (queryset sin ordenar)."""
    if not hold_days:
        return Sale.objects.none()
    cutoff = (today or timezone.localdate()) - timedelta(days=hold_days)
    return Sale.objects.filter(status=Sale.Status.SEPARADA, reservation_date__lt=cutoff)


def releasable_count(hold_days, today=None) -> int:
    """Cuántas separaciones cancelaría la tarea diaria con `hold_days`: vencidas y sin ningún pago
    `completado`. Sólo cuenta; sirve para avisar antes de encender o bajar los días de bloqueo."""
    paid = SalePayment.objects.filter(status=SalePayment.Status.COMPLETADO).values('sale_id')
    return expired_sales(hold_days, today).exclude(pk__in=paid).count()


def _completed_payments(sale) -> bool:
    return SalePayment.objects.filter(sale_id=sale.pk, status=SalePayment.Status.COMPLETADO).exists()


def release_expired(today=None) -> dict:
    """Cancela las ventas `separada` vencidas sin pagos `completado` (motivo «Separación vencida: N
    días sin pago», sin usuario) y cuenta las que tienen pagos en `pending_review`.

    Cada venta va en su transacción, con la venta bloqueada: el estado y los pagos se revisan ya
    bloqueada, así que un pago que entra a último momento la salva. Idempotente. Nunca lanza por una
    venta: registra sólo el tipo del error (sin datos del comprador) y sigue.
    """
    today = today or timezone.localdate()
    hold_days = configured_hold_days()
    result = {'released': 0, 'pending_review': 0}
    reason = f'Separación vencida: {hold_days} días sin pago'
    for pk in list(expired_sales(hold_days, today).order_by().values_list('pk', flat=True)):
        try:
            with transaction.atomic():
                locked = _lock_sale(Sale(pk=pk))
                if not is_hold_expired(locked, hold_days, today):
                    continue
                if _completed_payments(locked):
                    result['pending_review'] += 1
                    continue
                cancel_sale(locked, reason=reason, user=None)
                result['released'] += 1
        except Exception as exc:  # noqa: BLE001 — una venta mala no detiene a las demás
            logger.warning('Separación %s: no se pudo liberar (%s).', pk, type(exc).__name__)
    return result
