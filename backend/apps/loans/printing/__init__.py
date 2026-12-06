"""Impresos de préstamos (WeasyPrint)."""
from rest_framework.exceptions import ValidationError


def parse_formato(request, default: str, allowed: set[str]) -> str:
    """Lee ``?formato=`` de la petición; valor ausente → ``default``, no permitido → 400."""
    formato = request.query_params.get('formato') or default
    if formato not in allowed:
        opciones = ', '.join(sorted(allowed))
        raise ValidationError({'formato': f'Formato no válido. Use uno de: {opciones}.'})
    return formato
