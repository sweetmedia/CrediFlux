"""
Celery tasks for the Billing app.
"""
import logging
import uuid
from datetime import timedelta

from celery import shared_task
from django.core.cache import cache
from django.db.models import Q

logger = logging.getLogger(__name__)

# Un solo barrido a la vez: si el anterior sigue (muchos tenants, NexConnect lento) el nuevo no arranca.
CANDADO_BARRIDO = 'billing:sweep_ecf_queue:candado'
CANDADO_BARRIDO_TTL = 15 * 60  # red de seguridad si el worker muere sin soltarlo

# Consulta de estado escalonada por antigüedad del envío: (más viejo que, consultar cada).
CONSULTA_ESCALONADA = (
    (timedelta(hours=24), timedelta(hours=6)),
    (timedelta(hours=1), timedelta(minutes=30)),
)


@shared_task(name='billing.emit_queued_invoice', ignore_result=True)
def emit_queued_invoice(schema_name: str, invoice_id: str):
    """Envía a NexConnect un comprobante en cola (lo encola el cobro al confirmarse)."""
    from django_tenants.utils import schema_context

    from apps.tenants.models import Tenant
    from apps.tenants.timezones import use_tenant_timezone

    from .services.cola_ecf import emitir_pendiente

    tenant = Tenant.objects.provisioned().filter(
        schema_name=schema_name, ecf_provider='nexconnect',
    ).first()
    if tenant is None:
        return 'omitido'
    with schema_context(schema_name), use_tenant_timezone(tenant):
        return emitir_pendiente(invoice_id, tenant)


@shared_task(name='billing.sweep_ecf_queue')
def sweep_ecf_queue():
    """Envía lo vencido de la cola y consulta el estado de lo ya enviado, tenant por tenant.

    Un tenant (o una factura) que falla se registra y no detiene al resto. Si otro barrido sigue en curso,
    no hace nada ('en_curso').
    """
    token = uuid.uuid4().hex
    if not cache.add(CANDADO_BARRIDO, token, CANDADO_BARRIDO_TTL):
        logger.info('Barrido de e-CF omitido: otro sigue en curso')
        return 'en_curso'
    try:
        return _barrer_tenants()
    finally:
        if cache.get(CANDADO_BARRIDO) == token:
            cache.delete(CANDADO_BARRIDO)


def _barrer_tenants():
    from django.utils import timezone
    from django_tenants.utils import schema_context

    from apps.tenants.models import Tenant
    from apps.tenants.timezones import use_tenant_timezone

    from .services import cola_ecf
    from .services.cobro_ecf import acreditar_cobros_revertidos

    resultados = {}
    tenants = Tenant.objects.provisioned().filter(ecf_provider='nexconnect').order_by('schema_name')
    for tenant in list(tenants):
        try:
            with schema_context(tenant.schema_name), use_tenant_timezone(tenant):
                conteo = {}
                # Antes de enviar: un cobro revertido cuyo paso fiscal falló no debe salir sin acreditarse.
                acreditados = acreditar_cobros_revertidos(tenant)
                if acreditados:
                    conteo['acreditado'] = acreditados
                for invoice_id in list(cola_ecf.vencidos(timezone.now()).values_list('id', flat=True)):
                    try:
                        resultado = cola_ecf.emitir_pendiente(invoice_id, tenant)
                    except Exception:
                        logger.exception('Error enviando el e-CF en cola %s (%s)', invoice_id, tenant.schema_name)
                        resultado = 'error'
                    conteo[resultado] = conteo.get(resultado, 0) + 1
                resultados[tenant.schema_name] = conteo
                consulta = _check_pending_nexconnect(tenant)
                if conteo or consulta['checked'] or consulta['errors']:
                    logger.info('Barrido de e-CF %s: cola %s, consulta %s', tenant.schema_name, conteo, consulta)
        except Exception:
            logger.exception('Error en el barrido de e-CF del tenant %s', tenant.schema_name)
    return resultados


def toca_consultar(invoice, ahora) -> bool:
    """¿Se consulta ya? Lo reciente en cada barrido; lo viejo, cada tanto según su antigüedad.

    La antigüedad se cuenta desde el envío (o la creación); la última consulta es `updated_at`, que la
    consulta mueve al guardar el estado.
    """
    edad = ahora - (invoice.dgii_submitted_at or invoice.created_at)
    for mayor_que, cada in CONSULTA_ESCALONADA:
        if edad > mayor_que:
            return invoice.updated_at <= ahora - cada
    return True


def _check_pending_nexconnect(tenant):
    """Consulta en NexConnect las facturas cuyo estado aún puede cambiar."""
    from django.utils import timezone

    from .models import Invoice
    from .services.ecf_provider import ECFProviderError
    from .services.nexconnect.mapping import PENDING_STATUSES
    from .services.nexconnect.provider import NexConnectProvider, nexconnect_invoice_id

    provider = NexConnectProvider(tenant)
    ahora = timezone.now()
    # `status='submitted'` cubre un estado desconocido de NexConnect que dejó la factura sin estado final; un
    # aceptado sin e-NCF (el webhook llegó antes que la respuesta del envío) se sigue consultando hasta tenerlo.
    pending = Invoice.objects.filter(
        Q(dgii_status__in=PENDING_STATUSES) | Q(status='submitted')
        | (Q(status__in=('accepted', 'conditionally_accepted')) & (Q(encf_number__isnull=True) | Q(encf_number=''))),
        dgii_response__provider='nexconnect',
    )
    results = {'checked': 0, 'accepted': 0, 'rejected': 0, 'errors': 0}

    for invoice in pending:
        if not nexconnect_invoice_id(invoice) or not toca_consultar(invoice, ahora):
            continue
        try:
            provider.query_status(invoice)
            results['checked'] += 1
            if invoice.status in ('accepted', 'conditionally_accepted'):
                results['accepted'] += 1
            elif invoice.status == 'rejected':
                results['rejected'] += 1
        except ECFProviderError as e:
            logger.error(f'Error consultando {invoice.encf_number} en NexConnect: {e}')
            results['errors'] += 1

    return results
