"""Totales monetarios por moneda (sin convertir entre monedas: no hay tasas).

Forma en la API: `{"DOP": "1200000.00", "USD": "15000.00"}`: la moneda por defecto de la
financiera primero, luego el resto por código; una moneda sin datos no aparece; sin ninguna, `{}`.
"""

import re
from decimal import Decimal

from rest_framework.exceptions import ValidationError

CERO = Decimal('0')
_CODIGO_MONEDA = re.compile(r'^[A-Z]{3}$')


def _ordenar(monedas, defecto):
    """Por código, con la moneda por defecto primero."""
    return sorted(set(monedas), key=lambda m: (m != defecto, m))


def agregados_por_moneda(qs, campo_moneda, *, defecto, **aggs):
    """`{moneda: {nombre: Decimal}}` con varios agregados a la vez (`total=Sum(...)`, …).

    Descarta las monedas cuyos agregados son todos nulos o 0. Las expresiones anotadas
    (`_saldo`, `_mora`…) son Decimal: se agrupa por la columna de moneda del modelo base.
    """
    filas = qs.order_by().values(campo_moneda).annotate(**{f'_agg_{k}': v for k, v in aggs.items()})
    por_moneda = {}
    for fila in filas:
        valores = {k: fila[f'_agg_{k}'] or CERO for k in aggs}
        if any(valores.values()):
            por_moneda[fila[campo_moneda]] = valores
    return {m: por_moneda[m] for m in _ordenar(por_moneda, defecto)}


def columna(agregados, nombre):
    """`{moneda: 'total'}` de un agregado de `agregados_por_moneda`; sin las monedas donde vale 0."""
    return {m: f'{v[nombre]:.2f}' for m, v in agregados.items() if v[nombre]}


def sumar_por_moneda(qs, campo_moneda, expr, *, defecto):
    """`{moneda: 'total'}` de una sola expresión (`Sum(...)`), con 2 decimales."""
    agregados = agregados_por_moneda(qs, campo_moneda, defecto=defecto, t=expr)
    return {m: f'{v["t"]:.2f}' for m, v in agregados.items()}


def monedas_con_datos(qs, campo_moneda, *, defecto):
    """Monedas con filas en `qs`; la por defecto siempre va incluida y primero."""
    monedas = set(qs.order_by().values_list(campo_moneda, flat=True).distinct())
    monedas.add(defecto)
    return _ordenar(monedas, defecto)


def moneda_con_datos(con_datos, *, defecto):
    """La moneda de un KPI que es porcentaje: la por defecto si tiene datos en el ámbito (o si
    ninguna los tiene); si no, la primera moneda, por código, que los tenga.

    `con_datos` es cualquier iterable de códigos (un `Montos` sirve: se usan sus claves).
    """
    monedas = set(con_datos)
    if not monedas or defecto in monedas:
        return defecto
    return sorted(monedas)[0]


def moneda_de_request(request, *, defecto):
    """`?moneda=XXX` (código ISO de 3 letras mayúsculas); 400 si no lo es, `defecto` si falta."""
    valor = request.query_params.get('moneda')
    if not valor:
        return defecto
    if not _CODIGO_MONEDA.match(valor):
        raise ValidationError({'moneda': 'Moneda inválida: use un código de 3 letras mayúsculas (p. ej. USD).'})
    return valor
