"""Inventario de la constructora: proyectos, edificios, tipos de unidad y unidades."""
from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q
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


class SaleSequence(UUIDModel, AuditModel):
    """Contador por clase y año para numerar ventas (VT-AAAA-NNNN) y pagos (PV-AAAA-NNNNNN)."""

    class Kind(models.TextChoices):
        VENTA = 'venta', 'Venta'
        PAGO = 'pago', 'Pago'

    kind = models.CharField(max_length=10, choices=Kind.choices)
    year = models.PositiveIntegerField()
    last = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'constructora_sale_sequences'
        constraints = [
            models.UniqueConstraint(fields=['kind', 'year'], name='constructora_sale_sequence_unique'),
        ]

    def __str__(self):
        return f'{self.kind} {self.year}: {self.last}'


class Sale(UUIDModel, AuditModel):
    """Venta de una unidad. Su moneda es la del proyecto y no cambia."""

    class Status(models.TextChoices):
        BORRADOR = 'borrador', 'Borrador'
        SEPARADA = 'separada', 'Separada'
        ACTIVA = 'activa', 'Activa'
        INICIAL_SALDADO = 'inicial_saldado', 'Inicial saldado'
        ENTREGADA = 'entregada', 'Entregada'
        CANCELADA = 'cancelada', 'Cancelada'

    number = models.CharField(max_length=20, unique=True)
    customer = models.ForeignKey(
        'loans.Customer', on_delete=models.PROTECT, related_name='constructora_sales',
    )
    unit = models.ForeignKey(Unit, on_delete=models.PROTECT, related_name='sales')
    seller = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name='constructora_sales',
    )
    reservation_date = models.DateField()
    agreed_price = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    initial_pct = models.DecimalField(max_digits=5, decimal_places=2)
    initial_amount = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    delivery_balance = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    currency = models.CharField(max_length=3, choices=CURRENCY_CHOICES)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.BORRADOR)
    cancel_reason = models.TextField(blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='constructora_sales_cancelled',
    )

    class Meta:
        db_table = 'constructora_sales'
        ordering = ['-reservation_date', '-number']
        constraints = [
            # Candado: una sola venta viva (que ocupa la unidad) por unidad.
            models.UniqueConstraint(
                fields=['unit'],
                condition=Q(status__in=['separada', 'activa', 'inicial_saldado', 'entregada']),
                name='constructora_unidad_una_venta_viva',
            ),
        ]

    def __str__(self):
        return self.number

    def _chargeable(self):
        return self.items.exclude(kind=PlanItem.Kind.ENTREGA)

    @property
    def paid_total(self) -> Decimal:
        """Cobrado del inicial (sólo ítems cobrables), en la moneda de la venta."""
        return sum((i.paid_amount.amount for i in self._chargeable()), Decimal('0'))

    @property
    def pending_total(self) -> Decimal:
        """Pendiente del inicial (sólo ítems cobrables), en la moneda de la venta."""
        return sum((i.pending.amount for i in self._chargeable()), Decimal('0'))


class PlanItem(UUIDModel, AuditModel):
    """Línea del plan de pago. `entrega` es informativa: no se cobra ni se vence."""

    class Kind(models.TextChoices):
        SEPARACION = 'separacion', 'Separación'
        FIRMA = 'firma', 'Firma'
        ADICIONAL = 'adicional', 'Adicional'
        CUOTA = 'cuota', 'Cuota'
        ENTREGA = 'entrega', 'Entrega'

    class Status(models.TextChoices):
        PENDIENTE = 'pendiente', 'Pendiente'
        PARCIAL = 'parcial', 'Parcial'
        PAGADO = 'pagado', 'Pagado'

    sale = models.ForeignKey(Sale, on_delete=models.CASCADE, related_name='items')
    kind = models.CharField(max_length=20, choices=Kind.choices)
    order = models.PositiveIntegerField()
    due_date = models.DateField()
    amount = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    paid_amount = MoneyField(max_digits=14, decimal_places=2, default=0, default_currency='USD')
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDIENTE)

    class Meta:
        db_table = 'constructora_plan_items'
        ordering = ['sale', 'order']

    def __str__(self):
        return f'{self.sale} #{self.order} {self.kind}'

    @property
    def pending(self) -> Money:
        return self.amount - self.paid_amount


class ExchangeRate(UUIDModel, AuditModel):
    """Tasa manual del tenant para un día; gana sobre la de referencia."""

    date = models.DateField()
    pair = models.CharField(max_length=10, default='USD/DOP')
    buy = models.DecimalField(max_digits=12, decimal_places=4)
    sell = models.DecimalField(max_digits=12, decimal_places=4)
    set_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+'
    )

    class Meta:
        db_table = 'constructora_exchange_rates'
        ordering = ['-date']
        constraints = [
            models.UniqueConstraint(fields=['date', 'pair'], name='uniq_exchange_rate_day_pair'),
        ]

    def __str__(self):
        return f'{self.pair} {self.date} {self.buy}/{self.sell}'
