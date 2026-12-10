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
from .ecf_provider import ECFProviderError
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


def _registrar_fallo(invoice_id, mensaje, ahora):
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
            NexConnectProvider(tenant).submit_invoice(invoice)
        except ECFProviderError as error:
            invoice.last_error = str(error)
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


def emitir_pendiente(invoice_id, tenant) -> str:
    """Envía una factura en cola. Devuelve 'enviado' | 'reintento' | 'rechazado' | 'omitido'."""
    ahora = timezone.now()
    intentos = fijar_intento(invoice_id, tenant, ahora=ahora)
    if intentos is None:
        return 'omitido'
    try:
        return _enviar(invoice_id, tenant, intentos, ahora)
    except Exception as error:
        logger.exception('Error inesperado enviando el e-CF en cola %s', invoice_id)
        _registrar_fallo(invoice_id, f'{type(error).__name__}: {error}', ahora)
        return 'reintento'
