"""Tareas de la constructora."""
import logging

from celery import shared_task
from django.db import transaction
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
    try:
        with schema_context('public'), transaction.atomic():
            ReferenceRate.objects.update_or_create(
                date=data['date'], pair=PAIR, source=SOURCE_BCRD,
                defaults={'buy': data['buy'], 'sell': data['sell'], 'stale': data['stale']},
            )
    except Exception as exc:  # noqa: BLE001 — la tarea nunca lanza
        # Sólo el tipo: el mensaje no debe llegar al log.
        logger.warning('Tasa de referencia: no se pudo guardar (%s); se conserva la última.', type(exc).__name__)
        return None
    return str(data['date'])
