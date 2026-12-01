"""
Core abstract models for reusability across apps
"""
from django.db import models
from django.contrib.auth import get_user_model
import uuid


class TimeStampedModel(models.Model):
    """
    Abstract model providing created_at and updated_at timestamps
    """
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class UUIDModel(models.Model):
    """
    Abstract model using UUID as primary key
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    class Meta:
        abstract = True


class AuditModel(TimeStampedModel):
    """
    Abstract model providing audit fields (who created/modified)
    """
    created_by = models.ForeignKey(
        get_user_model(),
        on_delete=models.SET_NULL,
        null=True,
        related_name='%(class)s_created',
        editable=False
    )
    updated_by = models.ForeignKey(
        get_user_model(),
        on_delete=models.SET_NULL,
        null=True,
        related_name='%(class)s_updated',
        editable=False
    )

    class Meta:
        abstract = True


class SoftDeleteModel(models.Model):
    """
    Abstract model providing soft delete functionality
    """
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        abstract = True

    def soft_delete(self):
        """Soft delete the object"""
        from django.utils import timezone
        self.is_deleted = True
        self.deleted_at = timezone.now()
        self.save()

    def restore(self):
        """Restore soft deleted object"""
        self.is_deleted = False
        self.deleted_at = None
        self.save()


# ============================================================
# JCE Padrón — Citizen registry (public schema, shared)
# ============================================================

class PadronJCE(models.Model):
    """
    Padrón electoral de la JCE (Junta Central Electoral).
    ~7.9 millones de ciudadanos dominicanos.
    Tabla en schema public, compartida entre todos los tenants.
    """
    cedula = models.CharField(max_length=11, primary_key=True)
    nombres = models.CharField(max_length=150)
    apellido1 = models.CharField(max_length=100)
    apellido2 = models.CharField(max_length=100, blank=True, null=True)
    fecha_nacimiento = models.DateField(blank=True, null=True)
    sexo = models.CharField(max_length=1, blank=True, null=True)
    estado_civil = models.CharField(max_length=1, blank=True, null=True)
    lugar_nacimiento = models.TextField(blank=True, null=True)

    class Meta:
        db_table = 'padron_jce'
        managed = False  # La tabla la crea la migración core.0001 con SQL (public.padron_jce), no el ORM
        verbose_name = 'Registro Padrón JCE'
        verbose_name_plural = 'Padrón JCE'

    def __str__(self):
        return f'{self.cedula} - {self.nombres} {self.apellido1}'

    @property
    def nombre_completo(self):
        parts = [self.nombres, self.apellido1]
        if self.apellido2:
            parts.append(self.apellido2)
        return ' '.join(parts)

    @property
    def cedula_formateada(self):
        """Formato: XXX-XXXXXXX-X"""
        c = self.cedula.replace('-', '').strip()
        if len(c) == 11:
            return f'{c[:3]}-{c[3:10]}-{c[10]}'
        return c


# ============================================================
# Tasa de referencia (public schema, compartida entre tenants)
# ============================================================

class ReferenceRate(models.Model):
    """Tasa de cambio de referencia de toda la plataforma (compra/venta del Banco Central vía divisa.do).

    La tabla vive en el schema public; los tenants la leen por el search_path.
    """
    date = models.DateField()
    pair = models.CharField(max_length=10, default='USD/DOP')
    buy = models.DecimalField(max_digits=12, decimal_places=4)
    sell = models.DecimalField(max_digits=12, decimal_places=4)
    source = models.CharField(max_length=20, default='bcrd')
    fetched_at = models.DateTimeField(auto_now=True)
    stale = models.BooleanField(default=False)

    class Meta:
        db_table = 'core_reference_rates'
        ordering = ['-date']
        constraints = [
            models.UniqueConstraint(fields=['date', 'pair', 'source'], name='uniq_reference_rate'),
        ]

    def __str__(self):
        return f'{self.pair} {self.date} {self.buy}/{self.sell} ({self.source})'
