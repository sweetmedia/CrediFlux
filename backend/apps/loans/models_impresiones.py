"""Log append-only de impresiones de documentos (recibos hoy; facturas e-CF cuando exista su impreso).

La CANTIDAD de filas previas decide si una impresión es el original (0) o una copia (>=1). Es un log
y no un contador a propósito: guarda quién reimprimió y cuándo, que es lo que sirve contra el fraude.
`objeto_id` es una referencia suelta: el log sobrevive a cualquier reorganización del documento.
"""
from django.conf import settings
from django.db import models

from apps.core.models import UUIDModel


class ImpresionDocumento(UUIDModel):
    class Tipo(models.TextChoices):
        RECIBO = 'recibo', 'Recibo de pago'
        FACTURA = 'factura', 'Factura (e-CF)'  # previsto: hoy no hay impreso del e-CF en CrediFlux

    tipo = models.CharField('tipo de documento', max_length=20, choices=Tipo.choices)
    objeto_id = models.UUIDField('documento', db_index=True)
    formato = models.CharField('formato', max_length=20)
    impreso_por = models.ForeignKey(
        settings.AUTH_USER_MODEL, verbose_name='impreso por', on_delete=models.PROTECT, related_name='+'
    )
    impreso_en = models.DateTimeField('impreso en', auto_now_add=True)
    # Impresión de un superusuario de CrediFlux (soporte) en la cuenta de una financiera: se guarda
    # (queda quién entró) pero no cuenta como copia del cliente ni gasta su original.
    de_soporte = models.BooleanField('de soporte', default=False)

    class Meta:
        db_table = 'document_prints'
        ordering = ['-impreso_en']
        indexes = [models.Index(fields=['tipo', 'objeto_id'])]
        verbose_name = 'impresión de documento'
        verbose_name_plural = 'impresiones de documentos'

    def __str__(self):
        return f'{self.tipo} · {self.objeto_id} · {self.formato} · {self.impreso_en:%Y-%m-%d %H:%M}'

    @classmethod
    def del_cliente(cls, tipo, objeto_id):
        """Las impresiones que cuentan para el cliente (las de soporte no)."""
        return cls.objects.filter(tipo=tipo, objeto_id=objeto_id, de_soporte=False)

    @classmethod
    def copias_previas(cls, tipo, objeto_id) -> int:
        return cls.del_cliente(tipo, objeto_id).count()
