"""Registro de impresiones y marca «COPIA» (como las reimpresiones de NexFacturas).

Cada vez que un usuario genera el PDF de un documento se agrega una fila al log. Con 0 filas previas del
cliente es el original, sin marca; con una o más sale marcado «COPIA N». El conteo y el render van bajo
un candado por documento (`pg_advisory_xact_lock`) dentro de la misma transacción: dos impresiones
simultáneas no salen ambas como original. El render queda dentro del candado a propósito: es lo único
que hace atómicos «contar» y «pintar la marca con ese número».
"""
from django.db import connection, transaction
from django.utils import timezone

from apps.loans.models_impresiones import ImpresionDocumento


def etiqueta_copia(copia_n: int, cuando=None) -> str:
    """«COPIA 2 · 10/12/2026 15:40» (vacío si es el original)."""
    if copia_n < 1:
        return ''
    cuando = timezone.localtime(cuando or timezone.now())
    return f'COPIA {copia_n} · {cuando:%d/%m/%Y %H:%M}'


def imprimir_registrado(tipo: str, objeto_id, formato: str, usuario, render) -> bytes:
    """Cuenta las copias previas, llama a `render(copia_n)` y registra la impresión, todo bajo candado.

    Un superusuario (soporte de CrediFlux) imprime siempre limpio y su fila va con `de_soporte=True`:
    no gasta el original del cliente. Si el render falla, la transacción se revierte y no queda fila.
    """
    de_soporte = bool(getattr(usuario, 'is_superuser', False))
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', [f'{tipo}:{objeto_id}'])
        copias = 0 if de_soporte else ImpresionDocumento.copias_previas(tipo, objeto_id)
        pdf = render(copias)
        ImpresionDocumento.objects.create(
            tipo=tipo, objeto_id=objeto_id, formato=formato, impreso_por=usuario, de_soporte=de_soporte
        )
    return pdf


def resumen_de_impresiones(tipo: str, objeto_id) -> dict:
    """Cuántas veces imprimió el cliente el documento y la última (quién y cuándo)."""
    ultima = (
        ImpresionDocumento.del_cliente(tipo, objeto_id).select_related('impreso_por').order_by('-impreso_en').first()
    )
    return {'count': ImpresionDocumento.del_cliente(tipo, objeto_id).count(), 'ultima': ultima}
