"""
Celery tasks for the Billing app.
"""
import logging
from celery import shared_task
from django.db.models import Q

logger = logging.getLogger(__name__)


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

    Un tenant (o una factura) que falla se registra y no detiene al resto.
    """
    from django.utils import timezone
    from django_tenants.utils import schema_context

    from apps.tenants.models import Tenant
    from apps.tenants.timezones import use_tenant_timezone

    from .services import cola_ecf

    resultados = {}
    tenants = Tenant.objects.provisioned().filter(ecf_provider='nexconnect').order_by('schema_name')
    for tenant in list(tenants):
        try:
            with schema_context(tenant.schema_name), use_tenant_timezone(tenant):
                conteo = {}
                for invoice_id in list(cola_ecf.vencidos(timezone.now()).values_list('id', flat=True)):
                    try:
                        resultado = cola_ecf.emitir_pendiente(invoice_id, tenant)
                    except Exception:
                        logger.exception('Error enviando el e-CF en cola %s (%s)', invoice_id, tenant.schema_name)
                        resultado = 'error'
                    conteo[resultado] = conteo.get(resultado, 0) + 1
                resultados[tenant.schema_name] = conteo
                _check_pending_nexconnect(tenant)
        except Exception:
            logger.exception('Error en el barrido de e-CF del tenant %s', tenant.schema_name)
    return resultados


def _check_pending_nexconnect(tenant):
    """Consulta en NexConnect las facturas cuyo estado aún puede cambiar."""
    from .models import Invoice
    from .services.ecf_provider import ECFProviderError
    from .services.nexconnect.mapping import PENDING_STATUSES
    from .services.nexconnect.provider import NexConnectProvider, nexconnect_invoice_id

    provider = NexConnectProvider(tenant)
    # `status='submitted'` cubre un estado desconocido de NexConnect que dejó la factura sin estado final.
    pending = Invoice.objects.filter(
        Q(dgii_status__in=PENDING_STATUSES) | Q(status='submitted'),
        dgii_response__provider='nexconnect',
    )
    results = {'checked': 0, 'accepted': 0, 'rejected': 0, 'errors': 0}

    for invoice in pending:
        if not nexconnect_invoice_id(invoice):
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

    logger.info(f'Resultado consulta pendientes (NexConnect): {results}')
    return results
