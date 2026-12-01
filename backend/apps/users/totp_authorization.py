"""Autorización con el TOTP de un dueño o administrador (reversos y anulaciones de pagos).

Lo usan el reverso de pagos de préstamos y la anulación de pagos de ventas de la constructora.
"""
import re
from collections.abc import Callable

from rest_framework import status
from rest_framework.response import Response

from .authorizers import authorizer_or_none
from .lockout import (
    REVERT_AUTH_FAIL_LIMIT,
    REVERT_AUTH_LOCK_MESSAGE,
    authorizer_locked,
    count_authorizer_attempt,
    reset_authorizer,
)
from .models import User
from .totp import verify_totp_once


def authorize_with_totp(
    request, on_failure: Callable[[User, int], None],
) -> tuple[User | None, Response | None]:
    """Valida `authorizer_id` y `code` del cuerpo. Devuelve (autorizador, None) o (None, Response).

    Orden: autorizador válido (si no, 400 en `authorizer_id` SIN contar fallo) → bloqueado (429,
    aun con un código mal escrito) → formato del código (400 sin contar) → intento contado por
    autorizador (pasado el límite → 429 aunque el código sea bueno) → `verify_totp_once` (fallo →
    `on_failure(autorizador, intentos)` y 400 con los intentos que quedan; acierto → se borran
    los fallos). `on_failure` deja la traza del fallo (nunca el código).
    """
    authorizer = authorizer_or_none(request, request.data.get('authorizer_id'))
    if authorizer is None:
        return None, Response(
            {'authorizer_id': [
                'Elige un autorizador válido: el dueño o un administrador con 2FA activa.'
            ]},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # Bloqueado → 429 siempre, aun con un código mal escrito (que no cuenta fallo).
    if authorizer_locked(authorizer):
        return None, Response(
            {'detail': REVERT_AUTH_LOCK_MESSAGE}, status=status.HTTP_429_TOO_MANY_REQUESTS,
        )

    code = str(request.data.get('code') or '').strip()
    if not re.fullmatch(r'[0-9]{6}', code):
        return None, Response(
            {'code': ['Ingresa el código de 6 dígitos del autorizador.']},
            status=status.HTTP_400_BAD_REQUEST,
        )

    attempts = count_authorizer_attempt(authorizer)
    if attempts > REVERT_AUTH_FAIL_LIMIT:
        return None, Response(
            {'detail': REVERT_AUTH_LOCK_MESSAGE}, status=status.HTTP_429_TOO_MANY_REQUESTS,
        )
    if not verify_totp_once(authorizer, code):
        on_failure(authorizer, attempts)
        quedan = REVERT_AUTH_FAIL_LIMIT - attempts
        return None, Response(
            {'code': [f'Código incorrecto. Quedan {quedan} intentos.']},
            status=status.HTTP_400_BAD_REQUEST,
        )
    reset_authorizer(authorizer)
    return authorizer, None
