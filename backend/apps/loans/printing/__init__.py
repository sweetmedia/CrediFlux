"""Impresos de préstamos (WeasyPrint)."""
from decimal import Decimal

from rest_framework.exceptions import ValidationError


def parse_formato(request, default: str, allowed: set[str]) -> str:
    """Lee ``?formato=`` de la petición; valor ausente → ``default``, no permitido → 400."""
    formato = request.query_params.get('formato') or default
    if formato not in allowed:
        opciones = ', '.join(sorted(allowed))
        raise ValidationError({'formato': f'Formato no válido. Use uno de: {opciones}.'})
    return formato


# Mismo texto que `ESTADO_PRESTAMO` del frontend (app/loans/[id]/tabs.tsx).
LOAN_STATUS_LABELS = {
    'pending': 'Por aprobar',
    'approved': 'Aprobado',
    'active': 'Activo',
    'paid': 'Liquidado',
    'defaulted': 'En mora',
    'written_off': 'Castigado',
    'rejected': 'Rechazado',
}


LOAN_TYPE_LABELS = {
    'personal': 'Personal',
    'auto': 'Vehículo',
    'mortgage': 'Hipotecario',
    'business': 'Comercial',
    'student': 'Estudiantil',
    'payday': 'Adelanto de sueldo',
}

INTEREST_TYPE_LABELS = {
    'flat': 'interés plano',
    'fixed': 'interés plano',
    'saldo_insoluto': 'saldo insoluto',
    'variable': 'saldo insoluto',
    'french': 'francés (cuota fija)',
    'german': 'alemán (capital fijo)',
    'variable_rd': 'variable (RD)',
}

FREQUENCY_LABELS = {
    'daily': 'diaria',
    'weekly': 'semanal',
    'biweekly': 'quincenal',
    'monthly': 'mensual',
    'quarterly': 'trimestral',
}


def moneda_prestamo(loan) -> str:
    """Código de la moneda del préstamo (la de su monto principal)."""
    return loan.principal_amount.currency.code


def loan_status_label(loan) -> str:
    """Estado del préstamo en español para los impresos (sin cambiar los choices del modelo)."""
    return LOAN_STATUS_LABELS.get(loan.status) or loan.get_status_display()


def saldo_de_cuota(schedule) -> Decimal:
    """Saldo de la cuota. Un `balance` en cero es cero (una Money en cero es «falsa»):
    sólo cae al total de la cuota si el saldo no existe."""
    if schedule.balance is not None:
        return schedule.balance.amount
    return schedule.total_amount.amount


_CONCEPTO_RECIBO = {'late_fee': 'la mora', 'interest': 'el interés', 'principal': 'el capital'}


def nota_de_reparto(politica) -> str:
    """Frase del recibo que dice cómo se reparte un pago con la política de la financiera."""
    a, b, c = (_CONCEPTO_RECIBO[k] for k in politica.orden)
    if politica.modo == 'por_concepto':
        return f'El pago cubre primero {a} de las cuotas vencidas y la siguiente, luego {b} y luego {c}.'
    sin_articulo = ', '.join(x.split(' ', 1)[1] for x in (a, b))
    return (
        'El pago se reparte cuota por cuota, de la más vieja a la más nueva: '
        f"{sin_articulo} y {c.split(' ', 1)[1]}."
    )
