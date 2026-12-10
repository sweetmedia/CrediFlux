"""Filtros de los impresos: ``{% load printing %}``."""
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

from django import template
from django.db import connection
from django.utils.html import escape
from django.utils.safestring import mark_safe

from apps.tenants.currency import SIMBOLOS_MONEDA, formato_monto

register = template.Library()


def _to_decimal(value) -> Decimal:
    amount = getattr(value, 'amount', value)  # djmoney.Money
    if amount is None or amount == '':
        return Decimal('0')
    try:
        return Decimal(str(amount))
    except InvalidOperation:
        return Decimal('0')


def moneda_por_defecto() -> str:
    """Moneda por defecto de la financiera activa (``DOP`` si no hay tenant con ese dato)."""
    return getattr(connection.tenant, 'default_currency', None) or 'DOP'


def monto_texto(value, moneda=None) -> str:
    """``RD$ 1,234.56`` / ``US$ 1,000.00`` / ``\u2212€ 30.00``: el monto con el símbolo de SU moneda.

    Con ``moneda`` (la del préstamo, pago o sesión del documento) se usa esa: los acumulados de un
    préstamo en dólares pueden traer un ``Money`` con la moneda por defecto del campo. Sin ella, un
    ``Money`` imprime su propia moneda; un ``Decimal``, número o texto sin moneda cae a la moneda
    por defecto de la financiera, que es el único «RD$» implícito de los impresos. ``None`` o vacío es cero.
    """
    code = moneda or getattr(getattr(value, 'currency', None), 'code', None) or moneda_por_defecto()
    amount = _to_decimal(value).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    texto = formato_monto(abs(amount), code)
    return f'\u2212{texto}' if amount < 0 else texto  # «\u2212US$ 5.00», como la pantalla


@register.filter
def monto(value, moneda=None):
    """``{{ x|monto }}`` (Money: su moneda) o ``{{ x|monto:moneda }}`` (la moneda del documento, que manda)."""
    return monto_texto(value, moneda)


@register.filter
def num(value):
    """``1,234.56`` sin prefijo de moneda (columnas de tablas)."""
    return f'{_to_decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP):,.2f}'


@register.filter
def cedula(value):
    """``XXX-XXXXXXX-X`` si tiene 11 dígitos; si no, el valor tal cual."""
    if value is None:
        return ''
    digits = re.sub(r'\D', '', str(value))
    if len(digits) == 11:
        return f'{digits[:3]}-{digits[3:10]}-{digits[10]}'
    return str(value)


@register.filter
def file_uri(path):
    """Ruta local → ``file://…`` (para el logo; el fetcher valida que esté bajo el media)."""
    return Path(path).as_uri() if path else ''


_SIMBOLOS = '|'.join([*(re.escape(simbolo) for simbolo in SIMBOLOS_MONEDA.values()), '[A-Z]{3}'])
_MONTO = re.compile(rf'(?:{_SIMBOLOS})\s?[\d,]+(?:\.\d{{2}})?')


@register.filter(is_safe=False)
def legal_text(value):
    """Texto legal de usuario: se escapa primero; luego los montos con símbolo de moneda (``RD$ …``, ``US$ …``, ``€ …``) van en ``<b>``
    y los saltos de línea en ``<br>``. Único ``mark_safe`` sobre texto de usuario, y sólo
    sobre lo ya escapado (el patrón no casa con ``<``, ``>``, ``&`` ni comillas)."""
    escaped = escape('' if value is None else str(value))
    bolded = _MONTO.sub(lambda m: f'<b>{m.group(0)}</b>', escaped)
    return mark_safe(bolded.replace('\r\n', '\n').replace('\n', '<br>'))
