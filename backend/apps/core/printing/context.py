"""Datos del membrete (`.lh`) a partir del tenant."""
import re
from pathlib import Path

from django.conf import settings

DEFAULT_PRIMARY_COLOR = '#163300'
_HEX_COLOR = re.compile(r'^#[0-9a-fA-F]{6}$')
_STOPWORDS = {'de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'srl', 'sa', 'eirl', 'inc', 'sas'}


def _initials(name: str) -> str:
    words = [w for w in re.findall(r'\w+', name) if w.lower() not in _STOPWORDS] or re.findall(r'\w+', name)
    if len(words) >= 2:
        return (words[0][0] + words[1][0]).upper()
    if words:
        return words[0][:2].upper()
    return 'CF'


def _logo_path(tenant):
    """Ruta local del logo bajo MEDIA_ROOT, o None (sin logo, storage remoto o archivo ausente)."""
    logo = getattr(tenant, 'logo', None)
    if not logo:
        return None
    try:
        path = Path(logo.path).resolve()
    except (NotImplementedError, ValueError):
        return None
    if not path.is_file() or not path.is_relative_to(Path(settings.MEDIA_ROOT).resolve()):
        return None
    return str(path)


def letterhead(tenant) -> dict:
    """Membrete del tenant. Los valores vacíos son ``""``, nunca ``None``."""
    name = (tenant.business_name or tenant.name or '').strip()
    color = (tenant.primary_color or '').strip()
    tax_id = (tenant.tax_id or '').strip()
    phone = (tenant.phone or '').strip()
    address = (tenant.address or '').strip()
    email = (tenant.email or '').strip()
    identity = ' · '.join(p for p in (f'RNC {tax_id}' if tax_id else '', phone) if p)
    return {
        'name': name,
        'tax_id': tax_id,
        'address': address,
        'phone': phone,
        'email': email,
        # Líneas del membrete ya sin vacíos (el membrete las separa con <br>).
        'sub_lines': [line for line in (identity, address, email) if line],
        'logo_path': _logo_path(tenant),
        'initials': _initials(name),
        # Va dentro de un <style>: sólo se acepta #rrggbb.
        'primary_color': color if _HEX_COLOR.match(color) else DEFAULT_PRIMARY_COLOR,
    }
