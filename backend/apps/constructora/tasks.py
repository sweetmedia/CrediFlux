"""Tareas de la constructora."""
import logging
from datetime import timedelta

from celery import shared_task
from constance import config
from django.core.cache import cache
from django.core.mail import send_mail
from django.db import transaction
from django.utils import timezone
from django_tenants.utils import schema_context, tenant_context

from apps.core.models import ReferenceRate
from apps.tenants.timezones import use_tenant_timezone

from .rates import FALLBACK_DAYS, PAIR, SOURCE_BCRD, fetch_divisa

logger = logging.getLogger(__name__)


def _alert_stale_rate():
    """Avisa por correo al `ADMIN_EMAIL` (una vez al día) si no hay tasa o la última tiene más de 4 días.

    Nunca lanza ni incluye la API key o cabeceras en el correo.
    """
    try:
        today = timezone.localdate()
        with schema_context('public'):
            latest = (
                ReferenceRate.objects.filter(pair=PAIR, source=SOURCE_BCRD).order_by('-date')
                .values_list('date', flat=True).first()
            )
        if latest is not None and (today - latest) <= timedelta(days=FALLBACK_DAYS):
            return
        recipient = (config.ADMIN_EMAIL or '').strip()
        if not recipient:
            return
        key = f'constructora:rate_alert:{today.isoformat()}'
        if not cache.add(key, 1, timeout=60 * 60 * 36):
            return
        last = latest.isoformat() if latest else 'ninguna'
        try:
            send_mail(
                subject='CrediFlux: no se pudo actualizar la tasa de cambio',
                message=(
                    'La consulta de la tasa USD/DOP falló y la tasa de referencia está desactualizada.\n'
                    f'Última tasa guardada: {last}.\n'
                    'Mientras tanto las ventas en otra moneda piden la tasa manual del día.'
                ),
                from_email=None,
                recipient_list=[recipient],
                fail_silently=False,
            )
        except Exception as exc:  # noqa: BLE001 — se reintenta en la siguiente corrida
            # Sin la marca del día, la próxima corrida vuelve a intentarlo. Sólo el tipo: el mensaje
            # del SMTP puede traer credenciales o direcciones.
            cache.delete(key)
            logger.warning('Tasa de referencia: no se pudo enviar el aviso (%s); se reintentará.', type(exc).__name__)
    except Exception as exc:  # noqa: BLE001 — el aviso nunca hace fallar la tarea
        logger.warning('Tasa de referencia: no se pudo enviar el aviso (%s).', type(exc).__name__)


@shared_task
def fetch_reference_rate():
    """Guarda la tasa de divisa.do en el schema public (una fila por effectiveDate). Nunca lanza."""
    data = fetch_divisa()
    if not data:
        logger.warning('Tasa de referencia: sin datos de divisa.do; se conserva la última guardada.')
        _alert_stale_rate()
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
        _alert_stale_rate()
        return None
    return str(data['date'])


@shared_task(name='constructora.notify_new_lead')
def notify_new_lead(lead_id, tenant_schema):
    """Aviso al equipo de un prospecto nuevo, dentro del schema del tenant. Nunca lanza.

    Devuelve los conteos `{"emails": n, "whatsapp": n}` (ceros si algo falló).
    """
    from apps.tenants.models import Tenant

    from . import leads
    from .models import Lead

    try:
        with schema_context('public'):
            tenant = Tenant.objects.get(schema_name=tenant_schema)
        with tenant_context(tenant):
            lead = Lead.objects.select_related('project', 'unit__building').get(pk=lead_id)
            return leads.notify_new_lead(lead)
    except Exception as exc:  # noqa: BLE001 — la tarea nunca lanza; sin datos del prospecto en el log
        logger.warning('Prospecto %s: no se pudo avisar al equipo (%s).', lead_id, type(exc).__name__)
        return {'emails': 0, 'whatsapp': 0}


@shared_task(name='constructora.notify_buyer_payment')
def notify_buyer_payment(payment_id, tenant_schema):
    """Aviso al comprador de un pago recibido, dentro del schema del tenant. Nunca lanza.

    Devuelve `[{"channel": …, "status": …}]` por canal intentado (vacío si no se avisó).
    """
    from apps.tenants.models import Tenant

    from . import notifications

    try:
        with schema_context('public'):
            tenant = Tenant.objects.get(schema_name=tenant_schema)
        with tenant_context(tenant):
            from .models import SalePayment

            payment = SalePayment.objects.filter(pk=payment_id).first()
            if payment is None:
                return []
            records = notifications.notify_payment(payment)
            return [{'channel': r.channel, 'status': r.status} for r in records]
    except Exception as exc:  # noqa: BLE001 — la tarea nunca lanza; sin datos del comprador en el log
        logger.warning('Pago %s: no se pudo avisar al comprador (%s).', payment_id, type(exc).__name__)
        return []


def _module_tenants():
    """Tenants activos, con schema propio (ni el público ni los pendientes) y el módulo `constructora`."""
    from apps.tenants.models import Tenant

    with schema_context('public'):
        return [
            tenant for tenant in Tenant.objects.provisioned().filter(is_active=True)
            if tenant.has_module('constructora')
        ]


@shared_task(name='constructora.release_expired_holds')
def release_expired_holds():
    """Libera las separaciones vencidas de cada tenant activo con el módulo `constructora` (diaria,
    06:00), con «hoy» en la zona de cada tenant.

    Un tenant que falla no detiene a los demás; en el log va sólo el esquema y el tipo del error,
    nada de compradores. Devuelve el total `{"released": n, "pending_review": n}` de todos los tenants.
    """
    from . import holds

    total = {'released': 0, 'pending_review': 0}
    for tenant in _module_tenants():
        try:
            with tenant_context(tenant), use_tenant_timezone(tenant):
                result = holds.release_expired()
        except Exception as exc:  # noqa: BLE001 — un tenant malo no detiene a los demás
            logger.warning('Separaciones vencidas: falló el tenant %s (%s).', tenant.schema_name, type(exc).__name__)
            continue
        total['released'] += result['released']
        total['pending_review'] += result['pending_review']
    return total


@shared_task(name='constructora.send_due_reminders')
def send_due_reminders(today=None):
    """Recordatorio de vencimiento a los compradores de cada tenant activo con el módulo `constructora` y
    el recordatorio encendido (diaria, 09:00), con «hoy» en la zona de cada tenant. `today` (ISO) sólo
    para pruebas.

    Un tenant que falla no detiene a los demás; en el log va sólo el esquema y el tipo del error, nada
    de compradores. Devuelve el total `{"sent": n, "skipped": n, "failed": n}` de todos los tenants.
    """
    from datetime import date

    from . import notifications

    day = date.fromisoformat(today) if today else None
    total = {'sent': 0, 'skipped': 0, 'failed': 0}
    for tenant in _module_tenants():
        try:
            with tenant_context(tenant), use_tenant_timezone(tenant):
                result = notifications.send_due_reminders(today=day)
        except Exception as exc:  # noqa: BLE001 — un tenant malo no detiene a los demás
            logger.warning('Recordatorios: falló el tenant %s (%s).', tenant.schema_name, type(exc).__name__)
            continue
        for key in total:
            total[key] += result[key]
    return total
