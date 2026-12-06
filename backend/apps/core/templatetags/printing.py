"""Filtros de los impresos: ``{% load printing %}``."""
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

from django import template

register = template.Library()


def _to_decimal(value) -> Decimal:
    amount = getattr(value, 'amount', value)  # djmoney.Money
    if amount is None or amount == '':
        return Decimal('0')
    try:
        return Decimal(str(amount))
    except InvalidOperation:
        return Decimal('0')


@register.filter
def rd(value):
    """``RD$ 1,234.56`` (Money, Decimal, float, None → ``RD$ 0.00``)."""
    amount = _to_decimal(value).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    return f'RD$ {amount:,.2f}'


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
