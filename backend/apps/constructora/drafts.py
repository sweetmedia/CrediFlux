"""Borradores del asistente «Nueva venta»: guardados en el servidor, uno o varios por usuario.

`SaleDraft.data` es JSON opaco del frontend: aquí sólo se valida que sea un objeto y que no pase de
20 KB. Un borrador no bloquea la unidad ni consume número de venta. Cada usuario ve y toca sólo los suyos.
"""
import json

from django.contrib.auth import get_user_model
from django.db import transaction

from .models import SaleDraft

MAX_DRAFTS = 20
MAX_DATA_BYTES = 20 * 1024


class DraftError(ValueError):
    """El borrador no se puede guardar; `code` lo clasifica (400)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def validate_data(data) -> dict:
    """`data` debe ser un objeto JSON de a lo sumo 20 KB (serializado en UTF-8)."""
    if not isinstance(data, dict):
        raise DraftError('datos_invalidos', 'Los datos del borrador deben ser un objeto JSON.')
    size = len(json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
    if size > MAX_DATA_BYTES:
        raise DraftError(
            'borrador_muy_grande',
            f'El borrador pesa {size // 1024 + 1} KB y el máximo es {MAX_DATA_BYTES // 1024} KB.',
        )
    return data


def drafts_for(user):
    return SaleDraft.objects.filter(owner=user).select_related('lead')


def create_draft(*, owner, label: str, data, lead=None) -> SaleDraft:
    """Crea un borrador del usuario; el 21.º se rechaza (`demasiados_borradores`).

    Se bloquea la fila del usuario para que dos altas simultáneas no pasen del tope.
    """
    data = validate_data(data)
    with transaction.atomic():
        get_user_model().objects.select_for_update(of=('self',)).get(pk=owner.pk)
        if SaleDraft.objects.filter(owner=owner).count() >= MAX_DRAFTS:
            raise DraftError(
                'demasiados_borradores',
                f'Ya tiene {MAX_DRAFTS} borradores guardados. Borre alguno para guardar otro.',
            )
        return SaleDraft.objects.create(
            owner=owner, label=label, data=data, lead=lead, created_by=owner, updated_by=owner,
        )
