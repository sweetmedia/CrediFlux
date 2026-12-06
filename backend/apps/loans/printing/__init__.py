"""Impresos de préstamos (WeasyPrint)."""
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


def loan_status_label(loan) -> str:
    """Estado del préstamo en español para los impresos (sin cambiar los choices del modelo)."""
    return LOAN_STATUS_LABELS.get(loan.status) or loan.get_status_display()
