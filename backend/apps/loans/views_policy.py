"""Impacto de los topes de la política sobre los préstamos vivos (F4b, Políticas)."""
from decimal import Decimal, InvalidOperation

from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.permissions import TenantMatches
from apps.tenants.currency import SIMBOLOS_MONEDA
from apps.users.authz import ViewPermissionRequired

from .policy import get_policy_tenant
from .services.policy_impact import prestamos_fuera_de_topes

# Cotas para que un valor enorme no desborde el numeric de Postgres (nunca 500).
MAX_NUMERO = Decimal('1e15')
MAX_PLAZO = 1201  # meses; hasta 1200
CENT = Decimal('0.01')

# (parámetro, clave del servicio, etiqueta del mensaje, entero)
TOPES = (
    ('min_interest_rate', 'tasa_min', 'La tasa mínima', False),
    ('max_interest_rate', 'tasa_max', 'La tasa máxima', False),
    ('min_loan_amount', 'monto_min', 'El monto mínimo', False),
    ('max_loan_amount', 'monto_max', 'El monto máximo', False),
    ('min_loan_term_months', 'plazo_min', 'El plazo mínimo', True),
    ('max_loan_term_months', 'plazo_max', 'El plazo máximo', True),
)
PARES = (
    ('min_interest_rate', 'max_interest_rate', 'La tasa mínima no puede ser mayor que la tasa máxima.'),
    ('min_loan_amount', 'max_loan_amount', 'El monto mínimo no puede ser mayor que el monto máximo.'),
    ('min_loan_term_months', 'max_loan_term_months', 'El plazo mínimo no puede ser mayor que el plazo máximo.'),
)


def _numero(texto, entero):
    """Texto → Decimal | int | None (vacío = sin tope); `ValueError` si no es un número válido."""
    texto = (texto or '').strip()
    if not texto:
        return None
    try:
        valor = Decimal(texto)
    except InvalidOperation as exc:
        raise ValueError(texto) from exc
    if not valor.is_finite() or valor < 0 or valor >= (MAX_PLAZO if entero else MAX_NUMERO):
        raise ValueError(texto)
    if entero:
        if valor != valor.to_integral_value():
            raise ValueError(texto)
        return int(valor)
    # Tasas y montos se guardan con 2 decimales; más (o un exponente como 1e-999999, que
    # desborda el numeric de Postgres) no es un tope válido.
    if valor != valor.quantize(CENT):
        raise ValueError(texto)
    return valor


class PolicyImpactView(APIView):
    """GET /api/loans/policy-impact/?currency=&min_interest_rate=&max_interest_rate=&...

    Devuelve `{tasa, monto, plazo}`: préstamos vivos fuera de los topes pedidos. Parámetro
    vacío o ausente = sin tope; error de validación → 400 `{parámetro: mensaje}`.
    """

    permission_classes = [IsAuthenticated, TenantMatches, ViewPermissionRequired]
    permission_codes = {'GET': 'settings.view'}

    def get(self, request):
        params = request.query_params
        errores = {}

        moneda = (params.get('currency') or '').strip().upper()
        if not moneda:
            tenant = get_policy_tenant(request)
            moneda = getattr(tenant, 'default_currency', None) or 'DOP'
        elif moneda not in SIMBOLOS_MONEDA:
            errores['currency'] = 'La moneda no es válida.'

        topes = {}
        for param, clave, etiqueta, entero in TOPES:
            try:
                topes[param] = _numero(params.get(param), entero)
            except ValueError:
                errores[param] = (f'{etiqueta} debe ser un número entero, 0 o mayor.' if entero
                                  else f'{etiqueta} debe ser un número, 0 o mayor.')

        for minimo, maximo, mensaje in PARES:
            bajo, alto = topes.get(minimo), topes.get(maximo)
            if minimo not in errores and maximo not in errores and bajo is not None \
                    and alto is not None and bajo > alto:
                errores[minimo] = mensaje

        if errores:
            return Response(errores, status=400)

        return Response(prestamos_fuera_de_topes(
            moneda=moneda, **{clave: topes[param] for param, clave, _, _ in TOPES},
        ))
