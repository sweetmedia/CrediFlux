"""Autorización con el TOTP de un dueño o administrador.

Nombre con el que la constructora (anulación de pagos, cancelación de ventas, pago de comisiones)
llama a la validación compartida con el reverso de pagos y la condonación de mora:
`apps.users.authorizers.autorizar_con_totp`. Una sola implementación, un solo contador de fallos.
"""
from collections.abc import Callable

from rest_framework.response import Response

from .authorizers import autorizar_con_totp
from .models import User


def authorize_with_totp(
    request, on_failure: Callable[[User, int], None],
) -> tuple[User | None, Response | None]:
    """Valida `authorizer_id` y `code` del cuerpo: (autorizador, None) o (None, Response).

    Orden y respuestas en `autorizar_con_totp`; `on_failure(autorizador, intentos)` deja la traza
    de un código fallido (nunca el código).
    """
    return autorizar_con_totp(request, on_failure)
