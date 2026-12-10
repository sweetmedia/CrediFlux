"""
Celery tasks for the Billing app.
"""
import logging
from celery import shared_task

logger = logging.getLogger(__name__)


@shared_task(name='billing.check_pending_submissions')
def check_pending_submissions():
    """
    Consulta el estado de todas las facturas enviadas a DGII
    que aún no tienen respuesta definitiva.
    """
    from django.db import connection
    from .models import Invoice
    from .services.dgii_client import DGIIClient, DGIIClientError
    from .services.ecf_provider import DEFAULT_ECF_PROVIDER

    tenant = getattr(connection, 'tenant', None)
    if (getattr(tenant, 'ecf_provider', None) or DEFAULT_ECF_PROVIDER) == 'nexconnect':
        return _check_pending_nexconnect(tenant)

    pending = Invoice.objects.filter(
        status='submitted',
        dgii_trackid__isnull=False,
    ).exclude(dgii_trackid='')

    logger.info(f'Consultando estado de {pending.count()} facturas pendientes')

    results = {'checked': 0, 'accepted': 0, 'rejected': 0, 'errors': 0}

    for invoice in pending:
        try:
            cert = invoice.certificate
            if not cert:
                logger.warning(f'Factura {invoice.encf_number} sin certificado')
                continue

            client = DGIIClient(
                environment='testecf',  # TODO: obtener del tenant config
                certificate_path=cert.certificate_file.path if cert.certificate_file else None,
                certificate_password=cert.certificate_password,
            )
            result = client.query_result(invoice)
            results['checked'] += 1

            if invoice.status == 'accepted':
                results['accepted'] += 1
            elif invoice.status == 'rejected':
                results['rejected'] += 1

        except DGIIClientError as e:
            logger.error(f'Error consultando {invoice.encf_number}: {e}')
            results['errors'] += 1
        except Exception as e:
            logger.error(f'Error inesperado consultando {invoice.encf_number}: {e}')
            results['errors'] += 1

    logger.info(f'Resultado consulta pendientes: {results}')
    return results


def _check_pending_nexconnect(tenant):
    """Consulta en NexConnect las facturas cuyo estado aún puede cambiar."""
    from .models import Invoice
    from .services.ecf_provider import ECFProviderError
    from .services.nexconnect.mapping import PENDING_STATUSES
    from .services.nexconnect.provider import NexConnectProvider, nexconnect_invoice_id

    provider = NexConnectProvider(tenant)
    pending = Invoice.objects.filter(
        dgii_status__in=PENDING_STATUSES,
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
