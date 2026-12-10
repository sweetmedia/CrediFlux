"""Envío de los comprobantes en cola (`Invoice.status='queued'`) a NexConnect, con reintentos.

`emitir_pendiente` toma la fila con candado, envía y deja el resultado en la factura. La llamada a
NexConnect ocurre dentro de su propia transacción corta, que sólo retiene el candado de la factura
(nunca los del préstamo ni del cobro). Reintentar con la misma Idempotency-Key y el mismo cuerpo es
seguro: NexConnect devuelve el mismo documento.
"""
import logging
from contextlib import contextmanager
from datetime import timedelta

from django.db import transaction
from django.utils import timezone

from apps.tenants.timezones import tenant_zone

from ..models import Invoice
from .ecf_provider import CANCELLABLE_STATUSES, ECFProviderError
from .nexconnect.client import NexConnectError
from .nexconnect.credentials import NexConnectCredentialsError
from .nexconnect.provider import NexConnectProvider

logger = logging.getLogger(__name__)

ESPERAS = (timedelta(minutes=5), timedelta(minutes=15), timedelta(hours=1))
ESPERA_LARGA = timedelta(hours=6)
INTENTOS_AVISO = 4


def espera_tras(intentos: int) -> timedelta:
    """Espera antes del próximo intento tras `intentos` fallidos: 5 min, 15 min, 1 h, luego 6 h."""
    if intentos <= 0:
        return ESPERAS[0]
    if intentos <= len(ESPERAS):
        return ESPERAS[intentos - 1]
    return ESPERA_LARGA


def es_transitorio(error: ECFProviderError) -> bool:
    """Si reintentar puede resolverlo: red/timeout, 429, 5xx o proveedor sin configurar.

    Cualquier otra causa (4xx, conflicto de idempotencia, factura que no se puede mapear) es definitiva.
    """
    causa = error.__cause__
    if isinstance(causa, NexConnectCredentialsError):
        return True
    if isinstance(causa, NexConnectError):
        codigo = causa.status_code
        return codigo is None or codigo == 429 or codigo >= 500
    return False


ERROR_INESPERADO = 'Error inesperado al enviar el comprobante; se reintentará.'


def mensaje_de_error(error: ECFProviderError) -> str:
    """Texto corto en español para `last_error` (lo ve la UI); el texto crudo queda solo en el log.

    Red y 5xx no traen nada útil para el usuario (`HTTPSConnectionPool(...)`, HTML de un proxy); un 4xx sí trae
    el motivo de NexConnect o de la DGII (p. ej. «RNC del comprador inválido») y se conserva.
    """
    causa = error.__cause__
    if isinstance(causa, NexConnectError) and causa.status_code != 409:
        codigo = causa.status_code
        if codigo is None:
            logger.warning('NexConnect sin conexión: %s', causa)
            return 'Sin conexión con NexConnect; se reintentará.'
        if codigo == 429:
            return 'NexConnect 429: demasiadas peticiones seguidas; se reintentará.'
        if codigo >= 500:
            logger.warning('NexConnect %s: %s', codigo, causa)
            return f'NexConnect {codigo}: el servicio no respondió bien; se reintentará.'
    return str(error)


def es_conflicto(error: ECFProviderError) -> bool:
    """409 de NexConnect: ya recibió ese documento (misma Idempotency-Key) con otro cuerpo."""
    causa = error.__cause__
    return isinstance(causa, NexConnectError) and causa.status_code == 409


def vencidos(ahora):
    """Facturas en cola cuyo próximo intento ya llegó, las más antiguas primero."""
    return Invoice.objects.filter(
        status='queued', next_attempt_at__isnull=False, next_attempt_at__lte=ahora,
    ).order_by('next_attempt_at')


@contextmanager
def bloquear_factura(invoice):
    """Fila fresca de `invoice` con candado hasta salir del bloque (emisión manual y de la cola)."""
    with transaction.atomic():
        yield Invoice.objects.select_for_update().get(pk=invoice.pk)


def fijar_intento(invoice_id, tenant, *, forzar=False, ahora=None):
    """Primer paso, en su propia transacción corta: deja PERMANENTES `issue_date` y `emit_attempts`.

    Así, pase lo que pase después con la llamada a NexConnect, todo reintento manda el mismo cuerpo bajo
    la misma Idempotency-Key. Devuelve `emit_attempts` ya contado, o `None` si la fila no está disponible
    (bloqueada, fuera de la cola o, sin `forzar`, aún no vence).
    """
    ahora = ahora or timezone.now()
    with transaction.atomic():
        filtro = {'pk': invoice_id, 'status': 'queued'}
        if not forzar:
            filtro['next_attempt_at__lte'] = ahora
        invoice = Invoice.objects.select_for_update(skip_locked=True).filter(**filtro).first()
        if invoice is None:
            return None
        if invoice.emit_attempts == 0:
            invoice.issue_date = ahora.astimezone(tenant_zone(tenant)).date()
        invoice.emit_attempts += 1
        invoice.save(update_fields=['issue_date', 'emit_attempts', 'updated_at'])
        return invoice.emit_attempts


def registrar_fallo(invoice_id, mensaje, ahora):
    """Deja el error visible y reprograma (transacción aparte, tras revertir el envío)."""
    with transaction.atomic():
        invoice = Invoice.objects.select_for_update().filter(pk=invoice_id, status='queued').first()
        if invoice is None:
            return
        invoice.last_error = mensaje
        invoice.next_attempt_at = ahora + espera_tras(invoice.emit_attempts)
        invoice.save(update_fields=['last_error', 'next_attempt_at', 'updated_at'])
        if invoice.emit_attempts >= INTENTOS_AVISO:
            logger.warning('e-CF en cola %s lleva %s intentos fallidos: %s',
                           invoice.id, invoice.emit_attempts, mensaje)


def aplicar_error_envio(invoice, error, ahora) -> str:
    """Anota en la fila de la cola (con su candado) un error del proveedor al enviar.

    Transitorio: deja `last_error` y reprograma ('reintento'). Conflicto de idempotencia (409): el documento ya
    existe en NexConnect, así que no se rechaza (Reemitir crearía otro con otra clave); queda en la cola sin
    próximo intento automático y sale en «con problemas» ('conflicto'). Definitivo: pasa a `rejected` con el
    motivo en `last_error` y sale de la cola ('rechazado').
    """
    invoice.last_error = mensaje_de_error(error)
    if es_conflicto(error):
        invoice.next_attempt_at = None
        invoice.save(update_fields=['last_error', 'next_attempt_at', 'updated_at'])
        logger.warning('e-CF en cola %s: conflicto de idempotencia en NexConnect', invoice.id)
        return 'conflicto'
    if es_transitorio(error):
        invoice.next_attempt_at = ahora + espera_tras(invoice.emit_attempts)
        invoice.save(update_fields=['last_error', 'next_attempt_at', 'updated_at'])
        if invoice.emit_attempts >= INTENTOS_AVISO:
            logger.warning('e-CF en cola %s lleva %s intentos fallidos: %s',
                           invoice.id, invoice.emit_attempts, error)
        return 'reintento'
    invoice.status = 'rejected'
    invoice.next_attempt_at = None
    invoice.save(update_fields=['status', 'last_error', 'next_attempt_at', 'updated_at'])
    return 'rechazado'


def registrar_error_envio(invoice_id, error, ahora) -> str:
    """`aplicar_error_envio` en su propia transacción (tras revertir el envío fallido, p. ej. el manual)."""
    with transaction.atomic():
        invoice = Invoice.objects.select_for_update().filter(pk=invoice_id, status='queued').first()
        if invoice is None:
            return 'omitido'
        return aplicar_error_envio(invoice, error, ahora)


def cerrar_envio_correcto(invoice) -> str:
    """Deja la fila de la cola en orden tras un envío sin error del proveedor (con el candado de la fila).

    Sale de la cola (`next_attempt_at=None`); si el proveedor no movió el estado (estado desconocido o vacío de
    NexConnect) queda como `submitted` y se sigue por la consulta de estado; un rechazo inmediato conserva el
    motivo que dejó el proveedor; en los demás casos se limpia `last_error`. Devuelve 'enviado' | 'rechazado'.
    """
    invoice.next_attempt_at = None
    fields = ['next_attempt_at', 'updated_at']
    if invoice.status == 'queued':
        # Estado desconocido o vacío de NexConnect: el documento existe, se sigue por la consulta de estado.
        logger.warning('NexConnect devolvió el estado %r para el e-CF %s; queda como enviado',
                       invoice.dgii_status, invoice.id)
        invoice.status = 'submitted'
        fields.append('status')
    if invoice.status == 'rejected':  # rechazo inmediato: el proveedor dejó el motivo en last_error
        invoice.save(update_fields=fields)
        return 'rechazado'
    invoice.last_error = ''
    fields.append('last_error')
    invoice.save(update_fields=fields)
    return 'enviado'


def _enviar(invoice_id, tenant, intentos, ahora) -> str:
    with transaction.atomic():
        invoice = (
            Invoice.objects.select_for_update(skip_locked=True)
            .filter(pk=invoice_id, status='queued', emit_attempts=intentos)
            .first()
        )
        if invoice is None:
            return 'omitido'
        try:
            if invoice.origin == 'reverso':
                NexConnectProvider(tenant).submit_credit_note(invoice)
            else:
                NexConnectProvider(tenant).submit_invoice(invoice)
        except ECFProviderError as error:
            return aplicar_error_envio(invoice, error, ahora)

        return cerrar_envio_correcto(invoice)


ESPERA_ORIGINAL = timedelta(minutes=5)


def _revisar_original(invoice_id, ahora, *, forzar=False):
    """Antes de enviar una E34 de reverso: ¿el comprobante original ya puede acreditarse?

    Devuelve `None` si hay que enviar (o la fila no es un reverso vencido), `'reintento'` si el original sigue
    en tránsito (se reprograma a 5 minutos SIN contar intento) y `'omitido'` si el original terminó rechazado o
    anulado (la nota ya no tiene sentido y pasa a `cancelled`). `forzar` no exige que la nota haya vencido
    (emisión manual desde el endpoint `emit`).
    """
    with transaction.atomic():
        filtro = {'pk': invoice_id, 'status': 'queued', 'origin': 'reverso'}
        if not forzar:
            filtro['next_attempt_at__lte'] = ahora
        nota = Invoice.objects.select_for_update(skip_locked=True).filter(**filtro).first()
        if nota is None:
            return None
        original = Invoice.objects.filter(pk=nota.reference_invoice_id).first()
        if original is not None and original.status in CANCELLABLE_STATUSES:
            if original.encf_number and nota.notes.startswith('Anulación: '):
                # La nota se creó cuando el original aún no tenía e-NCF: se completa la referencia antes del
                # primer envío (después el cuerpo ya no cambia).
                nota.notes = NexConnectProvider.cancellation_text(
                    original.encf_number, nota.notes[len('Anulación: '):])
                nota.save(update_fields=['notes', 'updated_at'])
            return None
        if original is not None and original.status in ('queued', 'signed', 'submitted'):
            nota.next_attempt_at = ahora + ESPERA_ORIGINAL
            nota.save(update_fields=['next_attempt_at', 'updated_at'])
            return 'reintento'
        nota.status = 'cancelled'
        nota.next_attempt_at = None
        nota.save(update_fields=['status', 'next_attempt_at', 'updated_at'])
        if original is not None and original.status == 'rejected':
            _cancelar_rechazado_de_cobro_revertido(original.pk)
        return 'omitido'


def _cancelar_rechazado_de_cobro_revertido(original_id):
    """El original rechazado de un cobro ya revertido no tiene nada que reemitir: se cancela.

    Sin esperar el candado (`skip_locked`): si alguien lo tiene (p. ej. Reemitir), lo resuelve ese camino.
    """
    original = (
        # `of=self`: el join no debe bloquear la fila del pago (orden préstamo → pago → factura).
        Invoice.objects.select_for_update(skip_locked=True, of=('self',))
        .filter(pk=original_id, status='rejected', origin='cobro', payment__status='reversed')
        .first()
    )
    if original is not None:
        original.status = 'cancelled'
        original.next_attempt_at = None
        original.save(update_fields=['status', 'next_attempt_at', 'updated_at'])


def emitir_pendiente(invoice_id, tenant) -> str:
    """Envía una factura en cola. Devuelve 'enviado' | 'reintento' | 'rechazado' | 'conflicto' | 'omitido'."""
    ahora = timezone.now()
    espera = _revisar_original(invoice_id, ahora)
    if espera is not None:
        return espera
    intentos = fijar_intento(invoice_id, tenant, ahora=ahora)
    if intentos is None:
        return 'omitido'
    try:
        return _enviar(invoice_id, tenant, intentos, ahora)
    except Exception as error:
        logger.exception('Error inesperado enviando el e-CF en cola %s', invoice_id)
        registrar_fallo(invoice_id, ERROR_INESPERADO, ahora)  # el detalle va en el log de arriba
        return 'reintento'
