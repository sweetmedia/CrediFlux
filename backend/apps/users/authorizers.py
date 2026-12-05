"""Autorizadores de reversos de pago (Task 14) y de condonaciones de mora (F3b-1b).

Un autorizador es un usuario activo de la financiera del request que es su dueño o tiene el rol
`admin`, con 2FA activa y secreto TOTP. Nunca un usuario de otra financiera: el filtro sale del
tenant del host (`request.tenant`), que `TenantMatches` ya ató al del usuario autenticado.
"""
from django.db.models import Q

from .models import User


def authorizers_queryset(request):
    tenant = getattr(request, 'tenant', None)
    if tenant is None or getattr(tenant, 'schema_name', 'public') == 'public':
        return User.objects.none()
    qs = (
        User.objects.filter(tenant_id=tenant.pk, is_active=True, is_2fa_enabled=True)
        .filter(Q(is_tenant_owner=True) | Q(role='admin'))
        .exclude(totp_secret__isnull=True)
        .exclude(totp_secret='')
    )
    # Nadie autoriza su propia solicitud, salvo el dueño.
    solicitante = getattr(request, 'user', None)
    if solicitante is not None and getattr(solicitante, 'pk', None) and not solicitante.is_tenant_owner:
        qs = qs.exclude(pk=solicitante.pk)
    return qs


def authorizer_or_none(request, authorizer_id):
    """El autorizador con ese id si es válido para este request; si no (o el id no sirve), None."""
    try:
        pk = int(str(authorizer_id).strip())
    except (TypeError, ValueError):
        return None
    return authorizers_queryset(request).filter(pk=pk).first()


def role_label(user):
    return 'Dueño' if user.is_tenant_owner else user.get_role_display()


AUTORIZACION_PROPIA = (
    'No puedes autorizar tu propia solicitud. Pide el código al dueño o a otro administrador.'
)
AUTORIZADOR_INVALIDO = 'Elige un autorizador válido: el dueño o un administrador con 2FA activa.'


def autorizar_con_totp(request, al_fallar):
    """Valida `authorizer_id` + `code` del cuerpo. Devuelve (autorizador, None) o (None, Response).

    Orden: no es el propio solicitante (salvo el dueño; 400 sin contar) → autorizador válido (si no, 400 en `authorizer_id` SIN contar fallo) → bloqueado (429)
    → formato del código (400 sin contar) → intento contado por autorizador (bloqueado → 429
    aunque el código sea bueno) → `verify_totp_once` (fallo → `al_fallar(autorizador, intentos)`
    para la traza y 400 con los intentos que quedan; acierto → se borran los fallos).

    Lo comparten el reverso de pagos y la condonación de mora: el mismo contador por autorizador
    (`apps/users/lockout.py`), así tres fallos lo bloquean 15 minutos para ambas.
    """
    import re

    from rest_framework import status
    from rest_framework.response import Response

    from .lockout import (
        REVERT_AUTH_FAIL_LIMIT,
        REVERT_AUTH_LOCK_MESSAGE,
        authorizer_locked,
        count_authorizer_attempt,
        reset_authorizer,
    )
    from .totp import verify_totp_once

    # Autorizarse a uno mismo (salvo el dueño) se rechaza antes de todo: sin contar fallo ni
    # consumir el código.
    solicitante = getattr(request, 'user', None)
    if (
        solicitante is not None
        and getattr(solicitante, 'pk', None)
        and not solicitante.is_tenant_owner
        and str(request.data.get('authorizer_id') or '').strip() == str(solicitante.pk)
    ):
        return None, Response(
            {'authorizer_id': [AUTORIZACION_PROPIA]}, status=status.HTTP_400_BAD_REQUEST,
        )

    authorizer = authorizer_or_none(request, request.data.get('authorizer_id'))
    if authorizer is None:
        return None, Response(
            {'authorizer_id': [AUTORIZADOR_INVALIDO]}, status=status.HTTP_400_BAD_REQUEST,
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
        al_fallar(authorizer, attempts)
        quedan = REVERT_AUTH_FAIL_LIMIT - attempts
        return None, Response(
            {'code': [f'Código incorrecto. Quedan {quedan} intentos.']},
            status=status.HTTP_400_BAD_REQUEST,
        )
    reset_authorizer(authorizer)
    return authorizer, None
