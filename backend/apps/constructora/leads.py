"""Prospectos: solicitudes que llegan de la web de la constructora, aviso al equipo y conversión.

Un prospecto no es un cliente ni una venta (no bloquea la unidad). Lleva datos personales: los
logs nombran sólo su id.
"""
import logging
import re
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.core.mail import EmailMessage
from django.db import connection, transaction
from django.utils import timezone

from apps.audit.models import AuditLog

from .models import Lead, Project
from .settings_api import get_settings

logger = logging.getLogger(__name__)

# Una solicitud igual a otra `nueva` de hace menos que esto no crea otro prospecto ni avisa (Q7).
REPEAT_WINDOW = timedelta(minutes=10)
NO_UNIT = 'sin unidad fija'
WHATSAPP_VALUE_MAX = 60
_WHITESPACE = re.compile(r'\s+')


class LeadError(ValueError):
    """La operación sobre el prospecto no procede; el mensaje es para el usuario."""


def _digits(value) -> str:
    return ''.join(ch for ch in (value or '') if ch.isdigit())


def _tenant():
    from .sales import _tenant as tenant_of_schema

    return tenant_of_schema()


def _current_tenant():
    """Tenant del schema activo; si la conexión sólo tiene el schema (`set_schema`), se busca."""
    from apps.tenants.models import Tenant

    return _tenant() or Tenant.objects.filter(schema_name=connection.schema_name).first()


def unit_label(unit) -> str:
    """`Edificio 2 · 502`, o «sin unidad fija»."""
    if unit is None:
        return NO_UNIT
    return f'{unit.building.name} · {unit.number}'


# ---------------------------------------------------------------------------
# Solicitud de la web
# ---------------------------------------------------------------------------


def _is_repeat(project, unit, phone, email) -> bool:
    """Q7: mismo proyecto y unidad (o ambas sin unidad), mismo teléfono (por sus dígitos) o mismo
    correo (sin mayúsculas), y un prospecto `nuevo` de los últimos 10 minutos."""
    recent = Lead.objects.filter(
        project=project, unit=unit, status=Lead.Status.NUEVO,
        created_at__gte=timezone.now() - REPEAT_WINDOW,
    ).values_list('phone', 'email')
    phone_digits, email = _digits(phone), (email or '').strip().lower()
    for other_phone, other_email in recent:
        if phone_digits and _digits(other_phone) == phone_digits:
            return True
        if email and (other_email or '').strip().lower() == email:
            return True
    return False


def _enqueue_notification(lead_id, schema_name):
    """Encola el aviso; si el broker falla, se registra y la solicitud sigue valiendo."""
    from .tasks import notify_new_lead as notify_task

    try:
        notify_task.delay(str(lead_id), schema_name)
    except Exception as exc:  # noqa: BLE001 — el aviso nunca hace fallar la solicitud
        logger.warning('Prospecto %s: no se pudo encolar el aviso (%s).', lead_id, type(exc).__name__)


def create_inquiry(*, project, unit, name, phone, email, message, origin):
    """Crea el prospecto de una solicitud web y encola el aviso al confirmar la transacción.

    Devuelve `None` (sin crear ni avisar) si la solicitud repite otra reciente (Q7). El candado
    del proyecto ordena dos solicitudes iguales simultáneas: la segunda ve la primera.
    """
    with transaction.atomic():
        # Sin llave: ordena las solicitudes sin trabar los INSERT/UPDATE con FK al proyecto.
        Project.objects.select_for_update(no_key=True).filter(pk=project.pk).first()
        if _is_repeat(project, unit, phone, email):
            return None
        lead = Lead.objects.create(
            project=project, unit=unit, name=name, phone=phone, email=email, message=message,
            source=Lead.Source.WEB, origin=(origin or '')[:255], status=Lead.Status.NUEVO,
        )
        schema_name = connection.schema_name
        transaction.on_commit(lambda: _enqueue_notification(lead.pk, schema_name))
    return lead


# ---------------------------------------------------------------------------
# Aviso al equipo
# ---------------------------------------------------------------------------


def _clean_for_whatsapp(value) -> str:
    """Espacios y saltos colapsados, máx. 60 caracteres; vacío → guion (Meta no acepta vacíos)."""
    text = _WHITESPACE.sub(' ', str(value or '')).strip()[:WHATSAPP_VALUE_MAX].strip()
    return text or '-'


def _email_body(lead) -> str:
    # El mensaje libre va al final, tras todos los campos del sistema y un separador: un texto con
    # saltos («\nOrigen: …») no puede hacerse pasar por un campo.
    return '\n'.join([
        f'Llegó una solicitud de información para {lead.project.name}.',
        '',
        f'Nombre: {lead.name}',
        f'Teléfono: {lead.phone or "-"}',
        f'Correo: {lead.email or "-"}',
        f'Unidad: {unit_label(lead.unit)}',
        f'Origen: {lead.origin or "-"}',
        '',
        'Revísela en la lista de prospectos.',
        '',
        '———— Mensaje del interesado (texto libre) ————',
        lead.message or '-',
    ])


def _send_emails(lead, recipients) -> int:
    sent = 0
    subject = f'Nueva solicitud — {lead.project.name}'
    body = _email_body(lead)
    reply_to = [lead.email] if lead.email else None
    for recipient in recipients:
        try:
            EmailMessage(
                subject=subject, body=body, from_email=settings.DEFAULT_FROM_EMAIL,
                to=[recipient], reply_to=reply_to,
            ).send()
            sent += 1
        except Exception as exc:  # noqa: BLE001 — un correo caído no detiene los demás
            logger.warning('Prospecto %s: no se pudo enviar el correo de aviso (%s).', lead.pk, type(exc).__name__)
    return sent


def _send_whatsapp(lead, tenant, phones) -> int:
    from apps.communications.whatsapp_template_service import send_template

    values = [
        _clean_for_whatsapp(lead.project.name),
        _clean_for_whatsapp(lead.name),
        _clean_for_whatsapp(unit_label(lead.unit)),
        _clean_for_whatsapp(lead.phone),
    ]
    sent = 0
    for phone in phones:
        try:
            # None = sin credenciales o plantilla sin aprobar: no es un error.
            if send_template(tenant, 'prospecto_nuevo', phone, values) is not None:
                sent += 1
        except Exception as exc:  # noqa: BLE001 — un envío caído no detiene los demás
            logger.warning('Prospecto %s: no se pudo enviar el WhatsApp de aviso (%s).', lead.pk, type(exc).__name__)
    return sent


# Tope diario de avisos por tenant (CONSTRUCTORA_LEAD_NOTICES_PER_DAY): el contador vive en cache
# por schema y fecha; dura algo más de un día para cubrir el cambio de fecha.
NOTICES_TTL = 60 * 60 * 36
CAP_SUBJECT = 'Se alcanzó el tope de avisos de hoy — prospectos'


def lead_notices_key() -> str:
    return f'constructora:lead_notices:{connection.schema_name}:{timezone.localdate().isoformat()}'


def _take_notice_slot() -> bool:
    """Cuenta un aviso del día y dice si todavía cabe en el tope. Si el cache falla, deja avisar."""
    key = lead_notices_key()
    try:
        cache.add(key, 0, timeout=NOTICES_TTL)
        try:
            count = cache.incr(key)
        except ValueError:  # la clave expiró entre add e incr
            cache.add(key, 1, timeout=NOTICES_TTL)
            count = 1
    except Exception as exc:  # noqa: BLE001 — sin cache se avisa como siempre
        logger.warning('Tope de avisos de prospectos: cache no disponible (%s).', type(exc).__name__)
        return True
    return count <= settings.CONSTRUCTORA_LEAD_NOTICES_PER_DAY


def _send_cap_notice(lead, recipients) -> None:
    """Un único correo por día y tenant avisando que hay solicitudes nuevas sin aviso."""
    if not recipients or not cache.add(f'{lead_notices_key()}:cap', 1, timeout=NOTICES_TTL):
        return
    body = '\n'.join([
        f'Hoy se alcanzó el tope de {settings.CONSTRUCTORA_LEAD_NOTICES_PER_DAY} avisos de solicitudes de '
        'información.',
        '',
        'Siguen llegando solicitudes nuevas, pero desde ahora y hasta mañana se guardan sin aviso.',
        'Revise la lista de prospectos para atenderlas.',
    ])
    for recipient in recipients:
        try:
            EmailMessage(
                subject=CAP_SUBJECT, body=body, from_email=settings.DEFAULT_FROM_EMAIL, to=[recipient],
            ).send()
        except Exception as exc:  # noqa: BLE001 — un correo caído no detiene los demás
            logger.warning('Prospecto %s: no se pudo enviar el correo de tope (%s).', lead.pk, type(exc).__name__)


def notify_new_lead(lead) -> dict:
    """Avisa al equipo: correo a `inquiry_emails` (o al correo del tenant si la lista está vacía) y
    la plantilla `prospecto_nuevo` a cada teléfono de `inquiry_phones`. Nunca lanza.

    Pasado el tope diario del tenant no avisa: al cruzarlo manda un único correo de «tope alcanzado».
    Devuelve `{"emails": n, "whatsapp": n}` con los envíos hechos.
    """
    counts = {'emails': 0, 'whatsapp': 0}
    try:
        config = get_settings()
        tenant = _current_tenant()
        recipients = list(config.inquiry_emails or [])
        if not recipients and tenant is not None and tenant.email:
            recipients = [tenant.email]
        if not _take_notice_slot():
            logger.warning('Prospecto %s: tope diario de avisos alcanzado; se guarda sin aviso.', lead.pk)
            _send_cap_notice(lead, recipients)
            return counts
        counts['emails'] = _send_emails(lead, recipients)
        if config.inquiry_phones and tenant is not None:
            counts['whatsapp'] = _send_whatsapp(lead, tenant, config.inquiry_phones)
    except Exception as exc:  # noqa: BLE001 — el aviso nunca hace fallar a quien lo llama
        logger.warning('Prospecto %s: falló el aviso al equipo (%s).', getattr(lead, 'pk', None), type(exc).__name__)
    return counts


# ---------------------------------------------------------------------------
# Conversión
# ---------------------------------------------------------------------------


_CONVERTIBLE = (Lead.Status.NUEVO, Lead.Status.CONTACTADO)


def convert_lead(lead, sale, user) -> None:
    """Marca el prospecto `convertido` con su venta (Q10). Llamar dentro de la transacción de la venta.

    Exige estado `nuevo` o `contactado` y que la unidad vendida sea del proyecto del prospecto.
    Lanza `LeadError`.
    """
    with transaction.atomic():
        locked = Lead.objects.select_for_update().get(pk=lead.pk)
        if locked.status not in _CONVERTIBLE:
            raise LeadError(f'El prospecto está {locked.get_status_display().lower()}; no se puede convertir.')
        if sale.unit.building.project_id != locked.project_id:
            raise LeadError('El prospecto es de otro proyecto: la unidad vendida debe ser de su proyecto.')
        old_status = locked.status
        locked.status = Lead.Status.CONVERTIDO
        locked.sale = sale
        locked.updated_by = user
        locked.save(update_fields=['status', 'sale', 'updated_by', 'updated_at'])
        AuditLog.log(
            tenant=_tenant(),
            user=user,
            action='update',
            model_name='Lead',
            object_id=locked.pk,
            object_repr=str(locked),
            changes={'status': {'old': old_status, 'new': locked.status}},
            extra_data={'sale': sale.number, 'sale_id': str(sale.pk)},
        )
    lead.status, lead.sale = locked.status, sale
