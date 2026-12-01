"""Tareas de la constructora."""
import logging

from celery import shared_task
from django_tenants.utils import schema_context

from apps.core.models import ReferenceRate

from .rates import PAIR, SOURCE_BCRD, fetch_divisa

logger = logging.getLogger(__name__)


@shared_task
def fetch_reference_rate():
    """Guarda la tasa de divisa.do en el schema public (una fila por effectiveDate). Nunca lanza."""
    data = fetch_divisa()
    if not data:
        logger.warning('Tasa de referencia: sin datos de divisa.do; se conserva la última guardada.')
        return None
    with schema_context('public'):
        ReferenceRate.objects.update_or_create(
            date=data['date'], pair=PAIR, source=SOURCE_BCRD,
            defaults={'buy': data['buy'], 'sell': data['sell'], 'stale': data['stale']},
        )
    return str(data['date'])
