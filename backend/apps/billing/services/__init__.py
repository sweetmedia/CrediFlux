# Billing services


def solo_digitos(valor) -> str:
    """Sólo los dígitos de `valor` (RNC, cédula…): fuente única para normalizar identificaciones."""
    return ''.join(ch for ch in str(valor or '') if ch.isdigit())
