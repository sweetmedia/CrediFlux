"""Configuración del módulo Constructora en el tenant: clave pública, orígenes y destinatarios de avisos."""
import re
import secrets
from urllib.parse import urlsplit

from django.db import transaction
from django.utils import timezone

from apps.audit.models import AuditLog

from .models import ConstructoraSettings
from .sales import _tenant

MAX_ORIGINS = 20
KEY_PREFIX = 'pk_live_'
_DEFAULT_PORTS = {'http': 80, 'https': 443}
# Etiquetas DNS (letras, dígitos, guion; sin guion en los extremos) o IPv4.
_LABEL = re.compile(r'^(?!-)[a-z0-9-]{1,63}(?<!-)$')
_IPV4 = re.compile(r'^\d{1,3}(\.\d{1,3}){3}$')


def get_settings() -> ConstructoraSettings:
    """La fila de configuración del tenant; la crea si falta.

    `singleton` es único: si dos peticiones la crean a la vez, `get_or_create` atrapa el
    IntegrityError de la segunda y devuelve la fila de la primera.
    """
    settings, _ = ConstructoraSettings.objects.get_or_create(singleton=1)
    return settings


def locked_settings() -> ConstructoraSettings:
    """La fila con candado (`select_for_update`); llamar dentro de `transaction.atomic()`."""
    get_settings()
    return ConstructoraSettings.objects.select_for_update().get(singleton=1)


def rotate_public_key(user) -> str:
    """Genera una clave nueva (`pk_live_` + 32 hex); la anterior deja de valer al instante."""
    key = KEY_PREFIX + secrets.token_hex(16)
    with transaction.atomic():
        settings = locked_settings()
        had_key = bool(settings.public_key)
        settings.public_key = key
        settings.public_key_rotated_at = timezone.now()
        settings.updated_by = user
        settings.save(update_fields=['public_key', 'public_key_rotated_at', 'updated_by', 'updated_at'])
        AuditLog.log(
            tenant=_tenant(),
            user=user,
            action='config_change',
            model_name='ConstructoraSettings',
            object_id=settings.pk,
            object_repr=str(settings),
            extra_data={'event': 'public_key_rotated', 'replaced_previous': had_key},
        )
    return key


def _valid_host(host: str) -> bool:
    if _IPV4.match(host):
        return all(int(part) <= 255 for part in host.split('.'))
    return all(_LABEL.match(label) for label in host.split('.'))


def _normalize_origin(value) -> str:
    malo = ValueError(f'Origen inválido: {value!r}. Use http(s)://dominio[:puerto], sin ruta ni comodines.')
    if not isinstance(value, str):
        raise malo
    raw = value.strip()
    if not raw or '*' in raw:
        raise malo
    try:
        parts = urlsplit(raw)
        port = parts.port
    except ValueError:
        raise malo from None
    scheme = parts.scheme.lower()
    host = (parts.hostname or '').lower()
    if (
        scheme not in _DEFAULT_PORTS
        or not host
        or parts.username is not None
        or parts.password is not None
        or parts.path not in ('', '/')
        or parts.query
        or parts.fragment
        or '?' in raw
        or '#' in raw
        or not _valid_host(host)
    ):
        raise malo
    if port is None or port == _DEFAULT_PORTS[scheme]:
        return f'{scheme}://{host}'
    return f'{scheme}://{host}:{port}'


def normalize_origins(values: list[str]) -> list[str]:
    """`http(s)://host[:puerto]` en minúsculas, sin ruta, barra final, comodines ni repetidos (máx. 20).

    El puerto por defecto del esquema se quita (es como el navegador manda la cabecera `Origin`).
    Lanza `ValueError` con el origen malo.
    """
    result = []
    for value in values:
        origin = _normalize_origin(value)
        if origin not in result:
            result.append(origin)
    if len(result) > MAX_ORIGINS:
        raise ValueError(f'Como máximo {MAX_ORIGINS} orígenes.')
    return result
