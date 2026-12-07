"""Avisos al comprador: confirmación de un pago y envío del balance de cuotas.

- Automático (Q15): al registrar un pago a la caja, o al confirmar un depósito al banco, se encola
  (`queue_payment_notice` → `transaction.on_commit` → tarea `constructora.notify_buyer_payment`).
  Anular no avisa; un pago ya anulado cuando corre la tarea no se avisa.
- Canal por proyecto (`Project.notify_channel`, Q16); se apaga por proyecto (`Project.notify_buyer`) o
  por venta (`Sale.notify_buyer`): apagado no envía ni registra.
- A mano (`send_balance`): ignora los interruptores del aviso automático.
- Recordatorio (`send_due_reminders`, tarea diaria): `reminder_days` días antes del vencimiento de cada
  cuota cobrable pendiente, por los canales del proyecto y con los mismos interruptores del aviso
  automático; no repite por (cuota, canal) si ya salió.

Cada canal intentado queda en `SaleNotification` (`enviado`, `omitido` con el motivo o `fallido` con
el error). Nada de esto lanza: un aviso nunca tumba ni revierte el pago. El log nombra sólo ids
(la venta y el pago llevan datos personales del comprador).
"""
import logging
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.core.mail import EmailMessage
from django.db import connection, transaction
from django.utils import timezone

from .leads import _clean_for_whatsapp
from .models import ConstructoraSettings, PlanItem, Project, Sale, SaleNotification, SalePayment
from .printouts import (
    balance_data,
    business_name,
    fmt_long_date,
    fmt_money,
    plan_labels,
    render_balance,
    sale_queryset,
)

logger = logging.getLogger(__name__)

EMAIL = SaleNotification.Channel.EMAIL
WHATSAPP = SaleNotification.Channel.WHATSAPP
CHANNELS = (EMAIL, WHATSAPP)
DETAIL_MAX = 500
# Segundos mínimos entre dos envíos manuales del balance de la misma venta por el mismo canal.
BALANCE_COOLDOWN = 120
# Estados en los que no se envía el balance a mano.
BALANCE_CLOSED = (Sale.Status.BORRADOR, Sale.Status.CANCELADA)

_PROJECT_CHANNELS = {
    Project.NotifyChannel.EMAIL: [EMAIL],
    Project.NotifyChannel.WHATSAPP: [WHATSAPP],
    Project.NotifyChannel.AMBOS: [EMAIL, WHATSAPP],
}


# ---------------------------------------------------------------------------
# Canales
# ---------------------------------------------------------------------------


def _project_channels(project) -> list[str]:
    return list(_PROJECT_CHANNELS.get(project.notify_channel, [EMAIL, WHATSAPP]))


def channels_for(sale) -> list[str]:
    """Canales del aviso automático: `[]` si el proyecto o la venta lo tienen apagado."""
    project = sale.unit.building.project
    if not project.notify_buyer or not sale.notify_buyer:
        return []
    return _project_channels(project)


def validate_channels(channels) -> list[str]:
    """Canales pedidos, sin repetir y en orden. Lanza `ValueError` si alguno no existe."""
    result = []
    for channel in channels or []:
        if channel not in CHANNELS:
            raise ValueError(f'Canal desconocido: {channel}. Use email o whatsapp.')
        if channel not in result:
            result.append(channel)
    return result


# ---------------------------------------------------------------------------
# Textos
# ---------------------------------------------------------------------------


def unit_short(unit) -> str:
    """`Gabriel III · Ed. 3 · 302`."""
    return f'{unit.building.project.name} · {unit.building.name} · {unit.number}'


def _tenant():
    """Tenant del schema activo, leído de la BD (el de la conexión puede ser un FakeTenant o viejo)."""
    from apps.tenants.models import Tenant

    return Tenant.objects.filter(schema_name=connection.schema_name).first()


def _business(tenant) -> str:
    return business_name(tenant)


def _first_name(customer) -> str:
    return (customer.first_name or '').strip() or customer.get_full_name()


def _closing(tenant) -> list[str]:
    lines = []
    if getattr(tenant, 'email', ''):
        lines.append('Si tiene alguna pregunta, puede responder a este correo.')
    lines += ['', 'Atentamente,', _business(tenant)]
    return lines


def _payment_email(sale, payment, pending, tenant) -> tuple[str, str]:
    unit = unit_short(sale.unit)
    received = fmt_money(payment.amount.amount, str(payment.amount.currency))
    lines = [
        f'{sale.customer.get_full_name()}:',
        '',
        f'{_business(tenant)} confirma que recibió su pago de {received} el {fmt_long_date(payment.date)} '
        f'para la unidad {unit}.',
        '',
        f'Número de recibo: {payment.number}',
    ]
    if str(payment.amount.currency) != sale.currency:
        applied = fmt_money(payment.converted_amount.amount, sale.currency)
        lines.append(f'Monto aplicado a su plan: {applied}')
    lines += [
        f'Le falta del inicial: {fmt_money(pending, sale.currency)}',
        '',
        'Adjuntamos su balance de cuotas actualizado.',
    ]
    return f'Recibimos su pago — {unit}', '\n'.join(lines + _closing(tenant))


def _balance_email(sale, summary, tenant) -> tuple[str, str]:
    unit = unit_short(sale.unit)
    lines = [
        f'{sale.customer.get_full_name()}:',
        '',
        f'{_business(tenant)} le envía el balance de cuotas de su unidad {unit}.',
        '',
        f'Pagado del inicial: {fmt_money(summary["paid"], sale.currency)}',
        f'Le falta del inicial: {fmt_money(summary["pending"], sale.currency)}',
        '',
        'Adjuntamos el detalle en PDF.',
    ]
    return f'Balance de cuotas — {unit}', '\n'.join(lines + _closing(tenant))


def _reminder_email(sale, item, label, pending, tenant) -> tuple[str, str]:
    unit = unit_short(sale.unit)
    lines = [
        f'{sale.customer.get_full_name()}:',
        '',
        f'{_business(tenant)} le recuerda que su {label} de la unidad {unit} vence el '
        f'{fmt_long_date(item.due_date)}.',
        '',
        f'Monto pendiente: {fmt_money(pending, sale.currency)}',
        '',
        'Si ya realizó el pago, puede ignorar este mensaje. Adjuntamos su balance de cuotas.',
    ]
    return f'Recordatorio de pago — {unit}', '\n'.join(lines + _closing(tenant))


def _scrub(text, tenant) -> str:
    """Texto de un error sin credenciales (token de WhatsApp, clave del correo), recortado."""
    text = str(text or '')
    for secret in (getattr(tenant, 'whatsapp_token', ''), getattr(settings, 'EMAIL_HOST_PASSWORD', '')):
        if secret:
            text = text.replace(secret, '***')
    return text[:DETAIL_MAX]


def _error(exc, tenant) -> str:
    return _scrub(f'{type(exc).__name__}: {exc}', tenant)


# ---------------------------------------------------------------------------
# Envío por canal (cada uno devuelve `(status, to, detail)` y nunca lanza)
# ---------------------------------------------------------------------------


def _send_email(sale, tenant, subject, body, pdf_factory):
    to = (sale.customer.email or '').strip()
    if not to:
        return SaleNotification.Status.OMITIDO, '', 'El cliente no tiene correo.'
    try:
        message = EmailMessage(
            subject=subject, body=body, from_email=settings.DEFAULT_FROM_EMAIL, to=[to],
            reply_to=[tenant.email] if getattr(tenant, 'email', '') else None,
        )
        message.attach(f'balance-{sale.number}.pdf', pdf_factory(), 'application/pdf')
        message.send()
    except Exception as exc:  # noqa: BLE001 — se registra como fallido
        return SaleNotification.Status.FALLIDO, to, _error(exc, tenant)
    return SaleNotification.Status.ENVIADO, to, ''


def _send_whatsapp(sale, tenant, key, values, user):
    from apps.communications import whatsapp_template_service as service
    from apps.communications.models import WhatsAppMessage, WhatsAppTemplate
    from apps.communications.whatsapp_templates import CATALOG, TEMPLATE_LANGUAGE

    spec = CATALOG[key]
    if tenant is None or not tenant.enable_whatsapp_reminders:
        return SaleNotification.Status.OMITIDO, '', 'WhatsApp apagado en la configuración de la financiera.'
    if not service.has_template_credentials(tenant):
        return SaleNotification.Status.OMITIDO, '', 'WhatsApp sin credenciales configuradas.'
    template = WhatsAppTemplate.objects.filter(name=spec.name, language=TEMPLATE_LANGUAGE).first()
    if template is None or not template.is_approved:
        state = template.status if template else 'sin sincronizar'
        return SaleNotification.Status.OMITIDO, '', f'La plantilla {spec.name} no está aprobada ({state}).'
    phone = str(sale.customer.phone or '').strip()
    to = service.format_whatsapp_phone(phone) if phone else ''
    if not to:
        return SaleNotification.Status.OMITIDO, '', 'El cliente no tiene teléfono.'
    clean = [_clean_for_whatsapp(v) for v in values]
    try:
        message = service.send_template(tenant, key, phone, clean, customer=sale.customer, user=user)
    except Exception as exc:  # noqa: BLE001 — se registra como fallido
        return SaleNotification.Status.FALLIDO, to, _error(exc, tenant)
    if message is None:
        # Credenciales y plantilla ya comprobadas: Meta rechazó el envío (queda como mensaje fallido).
        failed = (
            WhatsAppMessage.objects.filter(status='failed', to_phone=to, metadata__template=spec.name)
            .order_by('-created_at').values_list('error_message', flat=True).first()
        )
        return SaleNotification.Status.FALLIDO, to, _scrub(f'Meta rechazó el mensaje: {failed or "sin detalle"}', tenant)
    return SaleNotification.Status.ENVIADO, to, ''


def _record(sale, payment, kind, channel, result, user, item=None):
    status, to, detail = result
    return SaleNotification.objects.create(
        sale=sale, payment=payment, item=item, kind=kind, channel=channel, status=status, to=to[:255],
        detail=detail, created_by=user, updated_by=user,
    )


def _dispatch(sale, channels, *, kind, payment, user, tenant, email, whatsapp, item=None):
    """Intenta cada canal; uno caído no detiene el otro. Devuelve los registros creados."""
    records = []
    for channel in channels:
        try:
            if channel == EMAIL:
                result = _send_email(sale, tenant, *email())
            else:
                result = _send_whatsapp(sale, tenant, *whatsapp(), user)
        except Exception as exc:  # noqa: BLE001 — armar el texto o el PDF tampoco tumba nada
            result = (SaleNotification.Status.FALLIDO, '', _error(exc, tenant))
        records.append(_record(sale, payment, kind, channel, result, user, item))
        if result[0] == SaleNotification.Status.FALLIDO:
            logger.warning('Venta %s: falló el aviso por %s (%s).', sale.pk, channel, kind)
    return records


# ---------------------------------------------------------------------------
# Servicios
# ---------------------------------------------------------------------------


def notify_payment(payment) -> list[SaleNotification]:
    """Avisa al comprador que se recibió `payment`, por los canales del proyecto. Nunca lanza.

    No avisa (ni registra) si el pago está anulado o el aviso está apagado en el proyecto o la venta.
    """
    payment_id = getattr(payment, 'pk', None)
    try:
        payment = SalePayment.objects.select_related('created_by').get(pk=payment_id)
        if payment.status == SalePayment.Status.ANULADO:
            return []
        sale = sale_queryset().get(pk=payment.sale_id)
        channels = channels_for(sale)
        if not channels:
            return []
        tenant = _tenant()
        user = payment.created_by
        today = timezone.localdate()
        data = balance_data(sale, today=today)
        pending = data['summary']['pending']
        values = [
            _first_name(sale.customer), _business(tenant),
            fmt_money(payment.amount.amount, str(payment.amount.currency)), fmt_long_date(payment.date),
            unit_short(sale.unit), payment.number, fmt_money(pending, sale.currency),
        ]
        return _dispatch(
            sale, channels, kind=SaleNotification.Kind.PAGO, payment=payment, user=user, tenant=tenant,
            email=lambda: (
                *_payment_email(sale, payment, pending, tenant),
                lambda: render_balance(sale, today=today, user=user, tenant=tenant),
            ),
            whatsapp=lambda: ('venta_pago_recibido', values),
        )
    except Exception as exc:  # noqa: BLE001 — el aviso nunca hace fallar a quien lo llama
        logger.warning('Pago %s: no se pudo avisar al comprador (%s).', payment_id, type(exc).__name__)
        return []


# ---------------------------------------------------------------------------
# Recordatorio antes del vencimiento
# ---------------------------------------------------------------------------

REMINDER_DEFAULT_DAYS = 3
# Ventas a las que se les recuerda.
REMINDER_STATUSES = (Sale.Status.SEPARADA, Sale.Status.ACTIVA)


def reminder_config() -> tuple[bool, int]:
    """`(encendido, días)` del tenant, sin crear la fila de configuración (apagado si no existe)."""
    row = ConstructoraSettings.objects.filter(singleton=1).values('reminder_enabled', 'reminder_days').first()
    if row is None:
        return False, REMINDER_DEFAULT_DAYS
    return bool(row['reminder_enabled']), row['reminder_days']


def _collectable(item) -> bool:
    return item.kind != PlanItem.Kind.ENTREGA and item.pending.amount > 0


def next_reminder(sale, *, today=None):
    """`{item, item_label, date}` del próximo recordatorio de la venta, o `None`.

    Es la primera cuota cobrable pendiente (por fecha) cuya fecha de aviso (`due_date − reminder_days`)
    es hoy o posterior. `None` si el recordatorio está apagado (tenant, proyecto o venta), la venta no
    está `separada`/`activa` o no queda nada. Usa los ítems ya cargados de la venta.
    """
    enabled, days = reminder_config()
    if not enabled or sale.status not in REMINDER_STATUSES or not channels_for(sale):
        return None
    today = today or timezone.localdate()
    items = sorted((i for i in sale.items.all() if _collectable(i)), key=lambda i: (i.due_date, i.order))
    channels = set(channels_for(sale))
    sent = None  # una sola consulta, y sólo si hay un candidato
    for item in items:
        remind_on = item.due_date - timedelta(days=days)
        if remind_on >= today:
            if sent is None:
                sent = {}
                for item_id, channel in SaleNotification.objects.filter(
                    sale=sale, kind=SaleNotification.Kind.RECORDATORIO, status=SaleNotification.Status.ENVIADO,
                ).values_list('item_id', 'channel'):
                    sent.setdefault(item_id, set()).add(channel)
            if channels <= sent.get(item.pk, set()):
                continue  # ya se avisó por todos los canales
            return {'item': item.pk, 'item_label': plan_labels(sale).get(item.pk), 'date': remind_on}
    return None


REMINDER_CLAIM_TTL = 36 * 60 * 60


def reminder_claim_key(sale_id, item_id, channel, day) -> str:
    return f'constructora:reminder:{connection.schema_name}:{sale_id}:{item_id}:{channel}:{day.isoformat()}'


def claim_reminder(sale_id, item_id, channel, day) -> bool:
    """Reclama (cuota, canal, día) con `cache.add`; False si otra corrida ya lo reclamó."""
    return cache.add(reminder_claim_key(sale_id, item_id, channel, day), 1, timeout=REMINDER_CLAIM_TTL)


def release_reminder(sale_id, item_id, channel, day) -> None:
    cache.delete(reminder_claim_key(sale_id, item_id, channel, day))


def _send_reminders_for(sale, items, today, tenant, counts):
    channels = channels_for(sale)
    if not channels:
        return
    labels = plan_labels(sale)
    for item in items:
        sent = set(
            SaleNotification.objects.filter(
                sale=sale, item=item, kind=SaleNotification.Kind.RECORDATORIO,
                status=SaleNotification.Status.ENVIADO,
            ).values_list('channel', flat=True)
        )
        pending_channels = [c for c in channels if c not in sent]
        counts['skipped'] += len(channels) - len(pending_channels)
        if not pending_channels:
            continue
        label = labels[item.pk]
        amount = fmt_money(item.pending.amount, sale.currency)
        values = [
            _first_name(sale.customer), _business(tenant), label, unit_short(sale.unit),
            fmt_long_date(item.due_date), amount,
        ]
        for channel in pending_channels:
            # Reclamo atómico antes de enviar: dos corridas a la vez no mandan el mismo aviso.
            if not claim_reminder(sale.pk, item.pk, channel, today):
                counts['skipped'] += 1
                continue
            try:
                record = _dispatch(
                    sale, [channel], kind=SaleNotification.Kind.RECORDATORIO, payment=None, item=item, user=None,
                    tenant=tenant,
                    email=lambda item=item, label=label: (
                        *_reminder_email(sale, item, label, item.pending.amount, tenant),
                        lambda: render_balance(sale, today=today, user=None, tenant=tenant),
                    ),
                    whatsapp=lambda values=values: ('venta_recordatorio', values),
                )[0]
            except BaseException:
                release_reminder(sale.pk, item.pk, channel, today)
                raise
            if record.status == SaleNotification.Status.ENVIADO:
                counts['sent'] += 1
                continue
            # Omitido o fallido: se suelta el reclamo para que otra corrida del día pueda reintentar.
            release_reminder(sale.pk, item.pk, channel, today)
            counts['failed' if record.status == SaleNotification.Status.FALLIDO else 'skipped'] += 1


def send_due_reminders(today=None) -> dict:
    """Recuerda al comprador las cuotas que vencen dentro de `reminder_days` días. Devuelve
    `{sent, skipped, failed}` (`skipped`: ya enviado antes u omitido, p. ej. sin correo).

    No hace nada con el recordatorio apagado. Una venta que falla no detiene a las demás; el log
    nombra sólo ids y el tipo del error (nunca datos del comprador).
    """
    counts = {'sent': 0, 'skipped': 0, 'failed': 0}
    enabled, days = reminder_config()
    if not enabled:
        return counts
    today = today or timezone.localdate()
    target = today + timedelta(days=days)
    tenant = _tenant()
    sale_ids = list(
        Sale.objects.filter(status__in=REMINDER_STATUSES, items__due_date=target).order_by().values_list('pk', flat=True)
        .distinct()
    )
    for sale_id in sale_ids:
        try:
            sale = sale_queryset().get(pk=sale_id)
            items = sorted(
                (i for i in sale.items.all() if i.due_date == target and _collectable(i)), key=lambda i: i.order,
            )
            if items:
                _send_reminders_for(sale, items, today, tenant, counts)
        except Exception as exc:  # noqa: BLE001 — una venta mala no detiene a las demás
            logger.warning('Venta %s: no se pudo enviar el recordatorio (%s).', sale_id, type(exc).__name__)
    return counts


def balance_channels(sale, channels) -> list[str]:
    """Canales del envío a mano: los pedidos o, si no hay, los del proyecto. `ValueError` si uno no existe."""
    return validate_channels(channels) or _project_channels(sale.unit.building.project)


def balance_cooldown_key(sale_id, channel) -> str:
    return f'constructora:send_balance:{connection.schema_name}:{sale_id}:{channel}'


def claim_balance_cooldown(sale, channels) -> bool:
    """Marca la espera de cada canal; si alguno está en espera no marca ninguno y devuelve False."""
    claimed = []
    for channel in channels:
        key = balance_cooldown_key(sale.pk, channel)
        if not cache.add(key, 1, timeout=BALANCE_COOLDOWN):
            cache.delete_many(claimed)
            return False
        claimed.append(key)
    return True


def send_balance(sale, *, channels, user, tenant=None) -> list[SaleNotification]:
    """Envía a mano el balance de cuotas por `channels` (vacío = los del proyecto), aunque el aviso
    automático esté apagado. Lanza `ValueError` si un canal no existe; los envíos no lanzan."""
    channels = validate_channels(channels)
    sale = sale_queryset().get(pk=sale.pk)
    if not channels:
        channels = _project_channels(sale.unit.building.project)
    tenant = _tenant() if tenant is None else tenant
    today = timezone.localdate()
    summary = balance_data(sale, today=today)['summary']
    values = [
        _first_name(sale.customer), _business(tenant), unit_short(sale.unit),
        fmt_money(summary['paid'], sale.currency), fmt_money(summary['pending'], sale.currency),
    ]
    return _dispatch(
        sale, channels, kind=SaleNotification.Kind.BALANCE, payment=None, user=user, tenant=tenant,
        email=lambda: (
            *_balance_email(sale, summary, tenant),
            lambda: render_balance(sale, today=today, user=user, tenant=tenant),
        ),
        whatsapp=lambda: ('venta_balance', values),
    )


def _enqueue(payment_id, schema_name):
    """Encola el aviso; si el broker falla, se registra y el pago sigue valiendo."""
    from .tasks import notify_buyer_payment

    try:
        notify_buyer_payment.delay(str(payment_id), schema_name)
    except Exception as exc:  # noqa: BLE001 — el aviso nunca hace fallar el pago
        logger.warning('Pago %s: no se pudo encolar el aviso al comprador (%s).', payment_id, type(exc).__name__)


def queue_payment_notice(payment) -> None:
    """Encola el aviso del pago para cuando se confirme la transacción en curso."""
    payment_id, schema_name = payment.pk, connection.schema_name
    transaction.on_commit(lambda: _enqueue(payment_id, schema_name))
