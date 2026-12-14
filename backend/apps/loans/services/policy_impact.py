"""Cuántos préstamos vivos quedarían fuera de los topes que se están editando (F4b).

«Vivo» = `active` o `defaulted`. Los topes nuevos no tocan a esos préstamos (la política se
valida al originar), pero la pantalla de Políticas dice cuántos tienen más/menos que el tope.
Cada tope es `Decimal | int | None`; `None` = sin tope.
"""
from django.db.models import Q

from ..models import Loan
from ..policy import monthly_equivalent_rate

ESTADOS_VIVOS = ('active', 'defaulted')


def _fuera_de_rango(valor, minimo, maximo):
    return (minimo is not None and valor < minimo) or (maximo is not None and valor > maximo)


def prestamos_fuera_de_topes(*, moneda, tasa_min, tasa_max, monto_min, monto_max, plazo_min, plazo_max):
    """`{'tasa': n, 'monto': n, 'plazo': n}`.

    Tasa y plazo se cuentan sobre todos los préstamos vivos (la tasa, como % mensual
    equivalente, igual que la política); el monto sólo sobre los de `moneda`.
    """
    vivos = Loan.objects.filter(status__in=ESTADOS_VIVOS)

    tasa = 0
    if tasa_min is not None or tasa_max is not None:
        filas = vivos.values_list('interest_rate', 'interest_type', 'payment_frequency')
        tasa = sum(
            1 for rate, tipo, frecuencia in filas
            if _fuera_de_rango(monthly_equivalent_rate(rate, tipo, frecuencia), tasa_min, tasa_max)
        )

    monto = 0
    if monto_min is not None or monto_max is not None:
        fuera = Q()
        if monto_min is not None:
            fuera |= Q(principal_amount__lt=monto_min)
        if monto_max is not None:
            fuera |= Q(principal_amount__gt=monto_max)
        monto = vivos.filter(principal_amount_currency=moneda).filter(fuera).count()

    plazo = 0
    if plazo_min is not None or plazo_max is not None:
        fuera = Q()
        if plazo_min is not None:
            fuera |= Q(term_months__lt=plazo_min)
        if plazo_max is not None:
            fuera |= Q(term_months__gt=plazo_max)
        plazo = vivos.filter(fuera).count()

    return {'tasa': tasa, 'monto': monto, 'plazo': plazo}
