"""Monedas de la financiera y montos de su política por moneda (F4b, decisión 5a).

Los montos de la moneda por defecto viven en sus columnas de siempre (`min_loan_amount`, …);
los de cada otra moneda, en `Tenant.currency_limits[codigo]` como texto con 2 decimales o
`None` (sin tope / sin umbral). `currency_limits` nunca trae la moneda por defecto.
"""
from decimal import Decimal, InvalidOperation

SIMBOLOS_MONEDA = {'DOP': 'RD$', 'USD': 'US$', 'EUR': '€', 'GBP': '£'}

CAMPOS_MONTO_POR_MONEDA = (
    'min_loan_amount', 'max_loan_amount', 'guarantor_required_above', 'collateral_required_above',
    'auto_approval_max_amount', 'enhanced_verification_amount', 'late_fee_fixed_amount',
)

CENT = Decimal('0.01')


class MonedaNoAdmitida(ValueError):
    """La financiera no presta en esa moneda."""

    def __init__(self, moneda):
        self.moneda = moneda
        super().__init__(f'La financiera no presta en {simbolo_moneda(moneda)}.')


def simbolo_moneda(codigo):
    return SIMBOLOS_MONEDA.get(codigo, codigo)


NOMBRES_MONEDA_LETRAS = {
    'DOP': 'PESOS DOMINICANOS',
    'USD': 'DÓLARES ESTADOUNIDENSES',
    'EUR': 'EUROS',
    'GBP': 'LIBRAS ESTERLINAS',
}


# Plural -> (artículo, singular) para «UN PESO DOMINICANO», «UNA LIBRA ESTERLINA».
SINGULAR_MONEDA_LETRAS = {
    'PESOS': ('UN', 'PESO'),
    'PESOS DOMINICANOS': ('UN', 'PESO DOMINICANO'),
    'DÓLARES ESTADOUNIDENSES': ('UN', 'DÓLAR ESTADOUNIDENSE'),
    'EUROS': ('UN', 'EURO'),
    'LIBRAS ESTERLINAS': ('UNA', 'LIBRA ESTERLINA'),
}


def singular_moneda_letras(nombre):
    """(artículo, singular) del nombre en plural; un nombre desconocido (código ISO) no cambia."""
    return SINGULAR_MONEDA_LETRAS.get(nombre, ('UN', nombre))


def moneda_femenina(nombre):
    """¿El nombre en plural es femenino (LIBRAS ESTERLINAS)? Sale del artículo de su singular."""
    return singular_moneda_letras(nombre)[0] == 'UNA'


def nombre_moneda_letras(codigo):
    """Nombre de la moneda en mayúsculas para el monto en letras; otra moneda: su código."""
    return NOMBRES_MONEDA_LETRAS.get(codigo, codigo)


def formato_monto(valor, moneda):
    """`US$ 1,000.00`: el monto con 2 decimales y el símbolo de SU moneda."""
    return f'{simbolo_moneda(moneda)} {Decimal(str(valor)):,.2f}'


def a_decimal(valor):
    """Money / Decimal / número / texto / None → Decimal | None (texto vacío = None)."""
    valor = getattr(valor, 'amount', valor)
    if valor is None or valor == '':
        return None
    try:
        return Decimal(str(valor))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(valor) from exc


def cabe_en_columna(valor, field):
    """¿`valor` (Decimal) es finito y cabe en la columna `field` (max_digits, decimal_places)?

    Más decimales de los de la columna, o más cifras enteras, no se guardan (Postgres daría
    un DataError al pasar el monto a la columna).
    """
    if not valor.is_finite():
        return False
    enteras = max(valor.adjusted() + 1, 0)
    if enteras > field.max_digits - field.decimal_places:
        return False
    return valor == valor.quantize(Decimal(1).scaleb(-field.decimal_places))


def a_texto(valor):
    """Decimal | None → '500.00' | None (la forma guardada en `currency_limits`)."""
    return None if valor is None else str(valor.quantize(CENT))


def monedas_admitidas(tenant):
    """La moneda por defecto primero; más `supported_currencies` si se admiten varias."""
    monedas = [tenant.default_currency]
    if tenant.allow_multiple_currencies:
        for codigo in tenant.supported_currencies or []:
            if codigo not in monedas:
                monedas.append(codigo)
    return monedas


def montos_guardados(tenant, moneda):
    """Montos guardados para `moneda`, la admita o no la financiera hoy.

    Sirve a los préstamos vivos en una moneda que la financiera dejó de admitir: quitarla de
    `supported_currencies` no borra sus montos.
    """
    if moneda == tenant.default_currency:
        return {campo: a_decimal(getattr(tenant, campo)) for campo in CAMPOS_MONTO_POR_MONEDA}
    entrada = (tenant.currency_limits or {}).get(moneda) or {}
    return {campo: a_decimal(entrada.get(campo)) for campo in CAMPOS_MONTO_POR_MONEDA}


def montos_politica(tenant, moneda):
    """Montos de la política para `moneda`; `MonedaNoAdmitida` si la financiera no presta en ella."""
    if moneda not in monedas_admitidas(tenant):
        raise MonedaNoAdmitida(moneda)
    return montos_guardados(tenant, moneda)
