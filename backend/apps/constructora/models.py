"""Inventario de la constructora: proyectos, edificios, tipos de unidad y unidades."""
from decimal import Decimal

from django.core.validators import MinValueValidator
from django.db import models
from djmoney.models.fields import MoneyField
from djmoney.money import Money

from apps.core.models import AuditModel, UUIDModel
from apps.core.storage import tenant_upload_to

CURRENCY_CHOICES = [('USD', 'USD'), ('DOP', 'DOP')]


class Project(UUIDModel, AuditModel):
    """Proyecto inmobiliario. Su moneda es la de todas sus ventas."""

    class Status(models.TextChoices):
        PLANIFICADO = 'planificado', 'Planificado'
        EN_VENTA = 'en_venta', 'En venta'
        CERRADO = 'cerrado', 'Cerrado'

    name = models.CharField(max_length=150)
    code = models.CharField(max_length=10, unique=True)
    location = models.CharField(max_length=255, blank=True)
    photo = models.ImageField(
        upload_to=tenant_upload_to('constructora/projects'), max_length=255, blank=True, null=True,
    )
    currency = models.CharField(max_length=3, choices=CURRENCY_CHOICES, default='USD')
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PLANIFICADO)
    delivery_date = models.DateField(null=True, blank=True)
    default_initial_pct = models.DecimalField(
        max_digits=5, decimal_places=2, default=Decimal('25'),
        validators=[MinValueValidator(Decimal('0'))],
    )
    default_reservation = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('1000'))
    default_signing = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('2000'))
    default_installments = models.PositiveIntegerField(default=40)
    base_price = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    price_per_floor = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    min_installment = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    notify_buyer = models.BooleanField(default=True)

    class Meta:
        db_table = 'constructora_projects'
        ordering = ['name']

    def save(self, *args, **kwargs):
        self.code = (self.code or '').strip().upper()
        super().save(*args, **kwargs)

    def __str__(self):
        return f'{self.name} ({self.code})'

    def price_for_floor(self, floor):
        """`base_price + price_per_floor × (piso − 1)`; None si el proyecto no tiene precio base."""
        if self.base_price is None:
            return None
        return self.base_price + (self.price_per_floor or Decimal('0')) * (floor - 1)


class Building(UUIDModel, AuditModel):
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='buildings')
    name = models.CharField(max_length=100)
    floors = models.PositiveIntegerField(default=1, validators=[MinValueValidator(1)])

    class Meta:
        db_table = 'constructora_buildings'
        ordering = ['project__name', 'name']

    def __str__(self):
        return f'{self.project.code} - {self.name}'


class UnitType(UUIDModel, AuditModel):
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='unit_types')
    name = models.CharField(max_length=100)
    area_m2 = models.DecimalField(max_digits=8, decimal_places=2)
    bedrooms = models.PositiveSmallIntegerField(default=0)
    bathrooms = models.DecimalField(max_digits=3, decimal_places=1, default=Decimal('1'))
    floor_plan = models.FileField(
        upload_to=tenant_upload_to('constructora/floor_plans'), max_length=255, blank=True, null=True,
    )
    thumbnail = models.ImageField(
        upload_to=tenant_upload_to('constructora/thumbnails'), max_length=255, blank=True, null=True,
    )

    class Meta:
        db_table = 'constructora_unit_types'
        ordering = ['project__name', 'name']

    def __str__(self):
        return f'{self.name} ({self.project.code})'


class Unit(UUIDModel, AuditModel):
    class Status(models.TextChoices):
        DISPONIBLE = 'disponible', 'Disponible'
        BLOQUEADA = 'bloqueada', 'Bloqueada'
        VENDIDA = 'vendida', 'Vendida'

    building = models.ForeignKey(Building, on_delete=models.CASCADE, related_name='units')
    floor = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    number = models.CharField(max_length=20)
    unit_type = models.ForeignKey(UnitType, on_delete=models.PROTECT, related_name='units')
    area_m2 = models.DecimalField(max_digits=8, decimal_places=2)
    list_price = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    photo = models.ImageField(
        upload_to=tenant_upload_to('constructora/units'), max_length=255, blank=True, null=True,
    )
    floor_plan = models.FileField(
        upload_to=tenant_upload_to('constructora/floor_plans'), max_length=255, blank=True, null=True,
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DISPONIBLE)

    class Meta:
        db_table = 'constructora_units'
        ordering = ['building__name', 'floor', 'number']
        constraints = [
            models.UniqueConstraint(fields=['building', 'number'], name='constructora_unit_unique_number'),
        ]

    def save(self, *args, **kwargs):
        # La moneda de la unidad es la del proyecto y no se elige aparte.
        currency = self.building.project.currency
        if self.list_price is not None and str(self.list_price.currency) != currency:
            self.list_price = Money(self.list_price.amount, currency)
        super().save(*args, **kwargs)

    @property
    def effective_floor_plan(self):
        """Plano propio de la unidad o, si no tiene, el de su tipo."""
        return self.floor_plan or self.unit_type.floor_plan

    def __str__(self):
        return f'{self.building} / {self.number}'
