"""Tasa de cambio: consulta a divisa.do, resolución del día y conversión entre USD y DOP."""
import logging
from dataclasses import dataclass
from datetime import date as date_cls
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

import requests
from django.conf import settings

from apps.core.models import ReferenceRate

from .models import ExchangeRate

logger = logging.getLogger(__name__)

PAIR = 'USD/DOP'
SOURCE_MANUAL = 'manual'
SOURCE_BCRD = 'bcrd'
FALLBACK_DAYS = 4
CURRENCIES = {'USD', 'DOP'}
CENT = Decimal('0.01')
RATE_PLACES = Decimal('0.0001')
# `ReferenceRate.buy/sell` son DecimalField(max_digits=12, decimal_places=4): menos de 10^8.
RATE_LIMIT = Decimal('100000000')


@dataclass
class Rate:
    buy: Decimal
    sell: Decimal
    date: date_cls
    source: str  # 'manual' | 'bcrd'
    is_fallback: bool


def _fallback(day, rate_date):
    return (day - rate_date).days > FALLBACK_DAYS


def rate_for(day, *, manual_only=False):
    """Tasa manual del día; si no hay, la de referencia más reciente con fecha <= day.

    `manual_only` ignora la de referencia (regla `rate_side='manual'`).
    """
    manual = ExchangeRate.objects.filter(date=day, pair=PAIR).first()
    if manual:
        return Rate(manual.buy, manual.sell, manual.date, SOURCE_MANUAL, False)
    if manual_only:
        return None
    ref = ReferenceRate.objects.filter(pair=PAIR, source=SOURCE_BCRD, date__lte=day).order_by('-date').first()
    if ref:
        return Rate(ref.buy, ref.sell, ref.date, SOURCE_BCRD, _fallback(day, ref.date))
    return None


def credit_visible(settings, rate_source, rate_edited) -> bool:
    """¿Se muestra el crédito «Tasa: Divisa»? Sí si el tenant lo deja encendido o si la tasa usada vino
    de la referencia sin tocar; sólo se oculta con el ajuste apagado y la tasa escrita a mano."""
    return bool(settings.show_rate_credit) or (rate_source == SOURCE_BCRD and not rate_edited)


def side_value(rate, currency, rate_side='auto'):
    """El lado de `rate` que se precarga y usa para un pago en `currency`.

    `auto` (y `manual`, que sólo cambia de dónde sale la tasa): venta para RD$ y compra para US$.
    `sell`/`buy` fijan el lado sin mirar la moneda.
    """
    if rate_side == 'sell':
        return rate.sell
    if rate_side == 'buy':
        return rate.buy
    return rate.sell if currency == 'DOP' else rate.buy


def convert(amount, from_cur, to_cur, rate):
    """Convierte `amount` entre USD y DOP con `rate` (DOP por 1 USD), redondeo ROUND_HALF_UP a 2 decimales."""
    if from_cur not in CURRENCIES or to_cur not in CURRENCIES:
        raise ValueError('Moneda no soportada: sólo USD y DOP.')
    rate = Decimal(rate)
    if rate <= 0:
        raise ValueError('La tasa debe ser mayor que 0.')
    amount = Decimal(amount)
    if from_cur == to_cur:
        result = amount
    elif from_cur == 'USD':
        result = amount * rate
    else:
        result = amount / rate
    return result.quantize(CENT, rounding=ROUND_HALF_UP)


def _unwrap(payload):
    """El objeto de la tasa puede venir solo, bajo `data` o dentro de una lista."""
    if isinstance(payload, dict) and 'buy' not in payload and 'data' in payload:
        payload = payload['data']
    if isinstance(payload, list):
        payload = payload[0] if payload else None
    return payload if isinstance(payload, dict) else None


def _rate_value(raw):
    """La tasa como Decimal a 4 decimales, o `None` si no es finita, no es positiva o no cabe."""
    value = Decimal(str(raw))
    if not value.is_finite():
        return None
    value = value.quantize(RATE_PLACES, rounding=ROUND_HALF_UP)
    return value if Decimal('0') < value < RATE_LIMIT else None


def fetch_divisa():
    """Pide la tasa USD del Banco Central a divisa.do. `None` ante cualquier error o sin API key."""
    api_key = settings.DIVISA_API_KEY
    if not api_key:
        return None
    url = f"{settings.DIVISA_BASE_URL.rstrip('/')}/v1/rates"
    try:
        response = requests.get(
            url,
            params={'currency': 'USD', 'entity': 'bcrd'},
            headers={'Authorization': f'Bearer {api_key}'},
            timeout=10,
        )
        response.raise_for_status()
        data = _unwrap(response.json())
        if data is None:
            return None
        buy = _rate_value(data['buy'])
        sell = _rate_value(data['sell'])
        if buy is None or sell is None:
            logger.warning('divisa.do: tasa no válida (no finita, no positiva o fuera de rango)')
            return None
        effective = date_cls.fromisoformat(str(data['effectiveDate'])[:10])
    except (requests.RequestException, ValueError, KeyError, TypeError, InvalidOperation) as exc:
        # Sólo el tipo: el mensaje de requests puede incluir la URL y los encabezados no deben llegar al log.
        logger.warning('divisa.do: no se pudo obtener la tasa (%s)', type(exc).__name__)
        return None
    return {'buy': buy, 'sell': sell, 'date': effective, 'stale': bool(data.get('stale', False))}
