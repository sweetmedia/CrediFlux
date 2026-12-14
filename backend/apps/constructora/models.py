"""Inventario de la constructora: proyectos, edificios, tipos de unidad y unidades."""
from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models, transaction
from django.db.models import Q
from django.db.models.signals import post_delete
from django.dispatch import receiver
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

    # Configuración (sólo con `constructora.settings`): publicación, avisos y comisión del vendedor.
    class NotifyChannel(models.TextChoices):
        EMAIL = 'email', 'Correo'
        WHATSAPP = 'whatsapp', 'WhatsApp'
        AMBOS = 'ambos', 'Correo y WhatsApp'

    class CommissionType(models.TextChoices):
        PORCENTAJE = 'porcentaje', 'Porcentaje del precio'
        FIJO = 'fijo', 'Monto fijo'

    class CommissionEarnedOn(models.TextChoices):
        AL_FIRMAR = 'al_firmar', 'Al firmar'
        AL_SALDAR_INICIAL = 'al_saldar_inicial', 'Al saldar la inicial'
        MANUAL = 'manual', 'Manual'

    publish_price = models.BooleanField(default=True)
    notify_channel = models.CharField(max_length=10, choices=NotifyChannel.choices, default=NotifyChannel.AMBOS)
    commission_enabled = models.BooleanField(default=False)
    commission_type = models.CharField(max_length=10, choices=CommissionType.choices, blank=True, default='')
    commission_value = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    commission_earned_on = models.CharField(
        max_length=20, choices=CommissionEarnedOn.choices, blank=True, default='',
    )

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


class ProjectPhoto(UUIDModel, AuditModel):
    """Foto de la galería del proyecto (máx. 12, ver `views.MAX_PROJECT_PHOTOS`), con orden y pie.

    `Project.photo` sigue siendo la portada: es un archivo aparte (se copia al subir la primera foto
    si no había portada), así que borrar una foto no la toca.
    """

    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='photos')
    image = models.ImageField(upload_to=tenant_upload_to('constructora/projects'), max_length=255)
    caption = models.CharField(max_length=120, blank=True, default='')
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'constructora_project_photos'
        ordering = ['order', 'created_at']

    def __str__(self):
        return f'Foto {self.order} de {self.project_id}'


@receiver(post_delete, sender=ProjectPhoto)
def _delete_photo_file(sender, instance, **kwargs):
    """Borra el archivo al confirmar la transacción (si se deshace, la foto y su archivo siguen)."""
    name = instance.image.name if instance.image else ''
    if name:
        transaction.on_commit(lambda: instance.image.storage.delete(name))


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
    seller = models.ForeignKey('constructora.SellerProfile', on_delete=models.PROTECT, related_name='sales')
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
    # Aviso automático al comprador al recibir un pago (además del interruptor del proyecto).
    notify_buyer = models.BooleanField(default=True)
    # Segundo comprador (opcional): sale en balance, estado de cuenta y promesa. Nunca el mismo que `customer`.
    co_buyer = models.ForeignKey(
        'loans.Customer', on_delete=models.PROTECT, null=True, blank=True,
        related_name='constructora_co_buyer_sales',
    )
    # Fecha en que se firmó la promesa de compraventa (la registra el usuario; el PDF no la lleva).
    promise_signed_on = models.DateField(null=True, blank=True)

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


class PlanRevision(UUIDModel, AuditModel):
    """Versión anterior del plan, guardada al reacomodarlo (1, 2, …)."""

    sale = models.ForeignKey(Sale, on_delete=models.CASCADE, related_name='plan_revisions')
    version = models.PositiveIntegerField()
    reason = models.TextField()
    previous_items = models.JSONField(
        help_text='Ítems cobrables antes del reacomodo: id, kind, order, due_date, amount, paid_amount, status',
    )

    class Meta:
        db_table = 'constructora_plan_revisions'
        ordering = ['sale', 'version']
        constraints = [
            models.UniqueConstraint(fields=['sale', 'version'], name='constructora_revision_version_unica'),
        ]

    def __str__(self):
        return f'{self.sale} v{self.version}'


class SalePayment(UUIDModel, AuditModel):
    """Pago de una venta en la moneda recibida, convertido a la del proyecto y repartido en el plan.

    El dinero entra a la caja (`cash_movement`) o a una cuenta de banco (`bank_movement`, sin
    confirmar hasta `confirm_deposit`).
    """

    class RateSource(models.TextChoices):
        BCRD = 'bcrd', 'Banco Central'
        MANUAL = 'manual', 'Manual'
        NONE = 'none', 'Sin conversión'

    class Method(models.TextChoices):
        CASH = 'cash', 'Efectivo'
        TRANSFER = 'transfer', 'Transferencia'
        DEPOSIT = 'deposit', 'Depósito'
        CHECK = 'check', 'Cheque'
        CARD = 'card', 'Tarjeta'
        ZELLE = 'zelle', 'Zelle'

    class Destination(models.TextChoices):
        CAJA = 'caja', 'Caja'
        BANCO = 'banco', 'Banco'

    class Status(models.TextChoices):
        COMPLETADO = 'completado', 'Completado'
        ANULADO = 'anulado', 'Anulado'

    number = models.CharField(max_length=20, unique=True)
    sale = models.ForeignKey(Sale, on_delete=models.PROTECT, related_name='payments')
    date = models.DateField()
    amount = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    rate = models.DecimalField(max_digits=12, decimal_places=4)
    rate_source = models.CharField(max_length=10, choices=RateSource.choices)
    rate_edited = models.BooleanField(default=False)
    rate_original = models.DecimalField(max_digits=12, decimal_places=4, null=True, blank=True)
    converted_amount = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    method = models.CharField(max_length=10, choices=Method.choices)
    reference = models.CharField(max_length=100, blank=True)
    # Comprobante adjunto (captura o PDF); se sirve sólo por el endpoint autenticado, nunca por su URL.
    voucher = models.FileField(
        upload_to=tenant_upload_to('constructora/vouchers'), max_length=255, blank=True, null=True,
    )
    destination = models.CharField(max_length=10, choices=Destination.choices)
    bank_account = models.ForeignKey(
        'cashbox.BankAccount', on_delete=models.PROTECT, null=True, blank=True, related_name='+',
    )
    cash_movement = models.ForeignKey(
        'cashbox.CashMovement', on_delete=models.PROTECT, null=True, blank=True, related_name='+',
    )
    bank_movement = models.ForeignKey(
        'cashbox.BankMovement', on_delete=models.PROTECT, null=True, blank=True, related_name='+',
    )
    deposit_confirmed = models.BooleanField(default=False)
    deposit_confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )
    deposit_confirmed_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.COMPLETADO)
    voided_at = models.DateTimeField(null=True, blank=True)
    voided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )
    void_reason = models.TextField(blank=True)
    authorized_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )

    class Meta:
        db_table = 'constructora_sale_payments'
        ordering = ['date', 'number']
        constraints = [
            models.CheckConstraint(check=Q(amount__gt=0), name='constructora_pago_monto_positivo'),
            models.CheckConstraint(check=Q(rate__gt=0), name='constructora_pago_tasa_positiva'),
        ]

    def __str__(self):
        return self.number


class PaymentAllocation(UUIDModel, AuditModel):
    """Parte de un pago aplicada a un ítem del plan, en la moneda de la venta."""

    payment = models.ForeignKey(SalePayment, on_delete=models.PROTECT, related_name='allocations')
    item = models.ForeignKey(PlanItem, on_delete=models.PROTECT, related_name='allocations')
    position = models.PositiveIntegerField(help_text='Orden de aplicación dentro del pago (desde 1)')
    amount = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')

    class Meta:
        db_table = 'constructora_payment_allocations'
        # `payment_id` (no `payment`) para no arrastrar el orden de SalePayment.
        ordering = ['payment_id', 'position']
        constraints = [
            models.UniqueConstraint(fields=['payment', 'position'], name='constructora_asignacion_posicion_unica'),
            models.CheckConstraint(check=Q(amount__gt=0), name='constructora_asignacion_monto_positivo'),
        ]

    def __str__(self):
        return f'{self.payment} → {self.item}: {self.amount}'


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


def default_accepted_currencies():
    return ['DOP', 'USD']


class ConstructoraSettings(UUIDModel, AuditModel):
    """Configuración del módulo en el tenant: una sola fila por schema (ver `settings_api.get_settings`).

    La clave pública va en claro: es pública por diseño (la lleva el JavaScript de la web del cliente).
    """

    class RateSide(models.TextChoices):
        AUTO = 'auto', 'Automático (venta en RD$, compra en US$)'
        SELL = 'sell', 'Siempre venta'
        BUY = 'buy', 'Siempre compra'
        MANUAL = 'manual', 'Sólo la tasa manual del día'

    singleton = models.PositiveSmallIntegerField(default=1, unique=True, editable=False)
    public_key = models.CharField(max_length=64, blank=True, default='')
    public_key_rotated_at = models.DateTimeField(null=True, blank=True)
    allowed_origins = models.JSONField(default=list, blank=True)
    inquiry_emails = models.JSONField(default=list, blank=True)
    inquiry_phones = models.JSONField(default=list, blank=True)
    # Reglas de pago (R12). Los valores por defecto conservan la conducta de antes.
    accepted_currencies = models.JSONField(default=default_accepted_currencies)
    allocate_oldest_first = models.BooleanField(default=True)
    rate_side = models.CharField(max_length=10, choices=RateSide.choices, default=RateSide.AUTO)
    # Promesa de compraventa: texto de las cláusulas (vacío = cláusulas modelo marcadas «MODELO»).
    promise_clauses = models.TextField(blank=True, default='')
    # Cancelar una venta pide el código TOTP de un dueño o administrador (como anular un pago).
    cancel_requires_totp = models.BooleanField(default=False)
    # Reacomodar el plan exige motivo; en False se guarda «Sin motivo».
    replan_requires_reason = models.BooleanField(default=True)
    # Días que dura una separación sin pago; pasados, la tarea diaria la libera (0 = no vence).
    hold_days = models.PositiveSmallIntegerField(default=0, validators=[MaxValueValidator(90)])
    # Recordatorio al comprador `reminder_days` días antes de cada vencimiento (apagado por defecto).
    reminder_enabled = models.BooleanField(default=False)
    reminder_days = models.PositiveSmallIntegerField(
        default=3, validators=[MinValueValidator(1), MaxValueValidator(15)],
    )
    # Pagar una comisión (sola o en lote) pide el código TOTP de un dueño o administrador (U2).
    commission_pay_requires_totp = models.BooleanField(default=False)
    # Mostrar el crédito «Tasa: Divisa». Apagado, sólo se oculta cuando la tasa se escribió a mano (U3).
    show_rate_credit = models.BooleanField(default=True)

    class Meta:
        db_table = 'constructora_settings'
        constraints = [
            models.CheckConstraint(check=Q(singleton=1), name='constructora_settings_fila_unica'),
        ]

    def __str__(self):
        return 'Configuración de la constructora'


class SellerProfile(UUIDModel, AuditModel):
    """Vendedor: una persona del equipo (`user`) o alguien que no entra al sistema (sólo `name`).
    Lleva si es de la oficina o externo, su documento, contacto y la cuenta donde cobra. Las ventas
    y las comisiones apuntan aquí, no al usuario."""

    class Kind(models.TextChoices):
        OFICINA = 'oficina', 'De la oficina'
        EXTERNO = 'externo', 'Externo'

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, null=True, blank=True,
        related_name='constructora_seller_profile',
    )
    # Nombre de quien no tiene usuario; con usuario manda el nombre del usuario.
    name = models.CharField(max_length=150, blank=True, default='')
    # Falso = ya no vende (no sale para ventas nuevas; sus ventas y comisiones se conservan).
    is_active = models.BooleanField(default=True)
    class IdType(models.TextChoices):
        CEDULA = 'cedula', 'Cédula'
        RNC = 'rnc', 'RNC'
        PASSPORT = 'passport', 'Pasaporte'

    class AccountType(models.TextChoices):
        AHORROS = 'ahorros', 'Ahorros'
        CORRIENTE = 'corriente', 'Corriente'

    kind = models.CharField(max_length=10, choices=Kind.choices, default=Kind.OFICINA)
    notes = models.CharField(max_length=255, blank=True)
    # Datos para el comprobante de la comisión y para pagarle; todos opcionales.
    id_type = models.CharField(max_length=10, choices=IdType.choices, blank=True, default='')
    id_number = models.CharField(max_length=30, blank=True, default='')
    phone = models.CharField(max_length=30, blank=True, default='')
    address = models.CharField(max_length=255, blank=True, default='')
    bank_name = models.CharField(max_length=100, blank=True, default='')
    bank_account_type = models.CharField(max_length=10, choices=AccountType.choices, blank=True, default='')
    bank_account_number = models.CharField(max_length=40, blank=True, default='')
    # Correo de contacto; vacío = el de su usuario.
    email = models.EmailField(blank=True, default='')
    photo = models.ImageField(
        upload_to=tenant_upload_to('constructora/sellers'), max_length=255, blank=True, null=True,
    )

    class Meta:
        db_table = 'constructora_seller_profile'
        constraints = [
            models.CheckConstraint(
                check=Q(user__isnull=False) | ~Q(name=''), name='constructora_vendedor_con_usuario_o_nombre',
            ),
        ]

    def __str__(self):
        return self.display_name

    @property
    def display_name(self) -> str:
        if self.user_id is not None:
            return (self.user.get_full_name() or '').strip() or self.user.email
        return self.name

    @property
    def active(self) -> bool:
        """Puede figurar en una venta nueva: no se dio de baja y, si tiene usuario, sigue activo."""
        return self.is_active and (self.user_id is None or self.user.is_active)

    @classmethod
    def for_user(cls, user, by=None):
        """El vendedor de un usuario del equipo; si aún no lo es, nace como «de la oficina»."""
        profile, _ = cls.objects.get_or_create(user=user, defaults={'created_by': by, 'updated_by': by})
        return profile


class Lead(UUIDModel, AuditModel):
    """Prospecto: alguien pidió información de un proyecto (por la web o en la oficina).

    No es un cliente ni una venta: no bloquea la unidad. Pasa a `convertido` sólo al crear la
    venta con él (`leads.convert_lead`). Lleva datos personales: la API pública nunca lo devuelve.
    """

    class Source(models.TextChoices):
        WEB = 'web', 'Web'
        OFICINA = 'oficina', 'Oficina'
        WHATSAPP = 'whatsapp', 'WhatsApp'
        OTRO = 'otro', 'Otro'

    class Status(models.TextChoices):
        NUEVO = 'nuevo', 'Nuevo'
        CONTACTADO = 'contactado', 'Contactado'
        CONVERTIDO = 'convertido', 'Convertido'
        DESCARTADO = 'descartado', 'Descartado'

    project = models.ForeignKey(Project, on_delete=models.PROTECT, related_name='leads')
    unit = models.ForeignKey(Unit, on_delete=models.SET_NULL, null=True, blank=True, related_name='leads')
    name = models.CharField(max_length=150)
    phone = models.CharField(max_length=30, blank=True)
    email = models.EmailField(blank=True)
    message = models.TextField(max_length=1000, blank=True)
    source = models.CharField(max_length=10, choices=Source.choices, default=Source.OFICINA)
    origin = models.CharField(max_length=255, blank=True, help_text='Cabecera Origin de la solicitud web')
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.NUEVO)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='constructora_leads',
    )
    sale = models.ForeignKey(Sale, on_delete=models.SET_NULL, null=True, blank=True, related_name='leads')
    contacted_at = models.DateTimeField(null=True, blank=True)
    discard_reason = models.TextField(blank=True)

    class Meta:
        db_table = 'constructora_leads'
        ordering = ['-created_at']
        indexes = [
            # Lista por estado y búsqueda de solicitudes repetidas (proyecto, estado, recientes).
            models.Index(fields=['project', 'status', 'created_at'], name='constructora_lead_proj_st'),
        ]

    def __str__(self):
        return f'{self.name} ({self.project.code})'


class Commission(UUIDModel, AuditModel):
    """Comisión del vendedor por una venta. Copia la regla del proyecto al crear la venta: cambiar
    la regla después no la toca. Pasa sola de `pendiente` a `ganada` (`commissions.sync_commission`)
    y se paga con una salida de caja o de banco en la moneda del proyecto.
    """

    class Status(models.TextChoices):
        PENDIENTE = 'pendiente', 'Pendiente'
        GANADA = 'ganada', 'Ganada'
        PAGADA = 'pagada', 'Pagada'
        CANCELADA = 'cancelada', 'Cancelada'

    class Destination(models.TextChoices):
        CAJA = 'caja', 'Caja'
        BANCO = 'banco', 'Banco'

    sale = models.OneToOneField(Sale, on_delete=models.PROTECT, related_name='commission')
    seller = models.ForeignKey('constructora.SellerProfile', on_delete=models.PROTECT, related_name='commissions')
    kind = models.CharField(max_length=10, choices=Project.CommissionType.choices)
    value = models.DecimalField(max_digits=14, decimal_places=2)
    base = MoneyField(max_digits=14, decimal_places=2, default_currency='USD', help_text='Precio pactado')
    amount = MoneyField(max_digits=14, decimal_places=2, default_currency='USD')
    amount_edited = models.BooleanField(default=False)
    earned_on = models.CharField(max_length=20, choices=Project.CommissionEarnedOn.choices)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDIENTE)
    earned_at = models.DateTimeField(null=True, blank=True)
    paid_at = models.DateField(null=True, blank=True)
    paid_reference = models.CharField(max_length=100, blank=True)
    paid_destination = models.CharField(max_length=10, choices=Destination.choices, blank=True)
    bank_account = models.ForeignKey(
        'cashbox.BankAccount', on_delete=models.PROTECT, null=True, blank=True, related_name='+',
    )
    cash_movement = models.ForeignKey(
        'cashbox.CashMovement', on_delete=models.PROTECT, null=True, blank=True, related_name='+',
    )
    bank_movement = models.ForeignKey(
        'cashbox.BankMovement', on_delete=models.PROTECT, null=True, blank=True, related_name='+',
    )
    paid_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )
    cancel_reason = models.TextField(blank=True)

    class Meta:
        db_table = 'constructora_commissions'
        ordering = ['-created_at']
        constraints = [
            models.CheckConstraint(check=Q(amount__gt=0), name='constructora_comision_monto_positivo'),
        ]

    def __str__(self):
        return f'Comisión de {self.sale}'


class SaleNotification(UUIDModel, AuditModel):
    """Aviso al comprador de una venta por un canal: confirmación de un pago o envío del balance.

    Un registro por canal intentado. `omitido` y `fallido` llevan el motivo en `detail` (nunca
    credenciales). `to` es el correo o el teléfono usado.
    """

    class Kind(models.TextChoices):
        PAGO = 'pago', 'Pago recibido'
        BALANCE = 'balance', 'Balance de cuotas'
        RECORDATORIO = 'recordatorio', 'Recordatorio de vencimiento'

    class Channel(models.TextChoices):
        EMAIL = 'email', 'Correo'
        WHATSAPP = 'whatsapp', 'WhatsApp'

    class Status(models.TextChoices):
        ENVIADO = 'enviado', 'Enviado'
        FALLIDO = 'fallido', 'Fallido'
        OMITIDO = 'omitido', 'Omitido'

    sale = models.ForeignKey(Sale, on_delete=models.PROTECT, related_name='notifications')
    payment = models.ForeignKey(
        SalePayment, on_delete=models.PROTECT, null=True, blank=True, related_name='notifications',
    )
    # Cuota que se recuerda (sólo en los `recordatorio`).
    item = models.ForeignKey(PlanItem, on_delete=models.SET_NULL, null=True, blank=True, related_name='notifications')
    kind = models.CharField(max_length=15, choices=Kind.choices)
    channel = models.CharField(max_length=10, choices=Channel.choices)
    status = models.CharField(max_length=10, choices=Status.choices)
    to = models.CharField(max_length=255, blank=True)
    detail = models.TextField(blank=True)

    class Meta:
        db_table = 'constructora_sale_notifications'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['sale', 'created_at'], name='constructora_notif_sale'),
        ]

    def __str__(self):
        return f'{self.get_kind_display()} · {self.get_channel_display()} · {self.sale}'


class SaleDraft(UUIDModel, AuditModel):
    """Borrador del asistente «Nueva venta», guardado en el servidor y sólo visible para su dueño.

    `data` es JSON opaco del frontend (un objeto). No bloquea la unidad ni consume número de venta.
    """

    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='constructora_sale_drafts',
    )
    label = models.CharField(max_length=120, blank=True)
    data = models.JSONField(default=dict)
    lead = models.ForeignKey(
        Lead, on_delete=models.SET_NULL, null=True, blank=True, related_name='sale_drafts',
    )

    class Meta:
        db_table = 'constructora_sale_drafts'
        ordering = ['-updated_at']

    def __str__(self):
        return self.label or f'Borrador {self.pk}'
