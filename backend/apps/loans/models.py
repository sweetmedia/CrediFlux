"""
Loan models for managing loans, customers, payments, and schedules
"""
from django.db import models
from django.core.validators import MinValueValidator, MaxValueValidator
from django.utils import timezone
from djmoney.models.fields import MoneyField
from phonenumber_field.modelfields import PhoneNumberField
from apps.core.models import TimeStampedModel, UUIDModel, AuditModel
from apps.core.storage import tenant_upload_to
from decimal import Decimal
import uuid


class Customer(UUIDModel, AuditModel):
    """
    Customer model for loan applicants
    """
    # Personal Information
    customer_id = models.CharField(max_length=50, unique=True, editable=False)
    first_name = models.CharField(max_length=100)
    last_name = models.CharField(max_length=100)
    middle_name = models.CharField(max_length=100, blank=True, null=True)
    date_of_birth = models.DateField()
    gender = models.CharField(
        max_length=10,
        choices=[('M', 'Male'), ('F', 'Female'), ('O', 'Other')],
        blank=True, null=True
    )

    # Contact Information
    email = models.EmailField(blank=True, default='')
    phone = PhoneNumberField()
    alternate_phone = PhoneNumberField(blank=True, null=True)
    nickname = models.CharField('apodo', max_length=80, blank=True)

    # Supervisor inmediato (D4)
    supervisor_name = models.CharField('supervisor inmediato', max_length=120, blank=True)
    supervisor_phone = PhoneNumberField('teléfono del supervisor', blank=True)

    # Datos personales del formulario de alta
    MARITAL_STATUS_CHOICES = [
        ('S', 'Soltero/a'),
        ('C', 'Casado/a'),
        ('U', 'Unión libre'),
        ('D', 'Divorciado/a'),
        ('V', 'Viudo/a'),
    ]
    marital_status = models.CharField('estado civil', max_length=1, choices=MARITAL_STATUS_CHOICES, blank=True)
    sector = models.CharField('sector', max_length=100, blank=True)
    municipality = models.CharField('municipio', max_length=100, blank=True)
    birth_place = models.CharField('lugar de nacimiento', max_length=150, blank=True)
    HOUSING_TYPE_CHOICES = [
        ('propia', 'Propia'),
        ('alquilada', 'Alquilada'),
        ('familiar', 'Familiar'),
    ]
    housing_type = models.CharField('tipo de vivienda', max_length=10, choices=HOUSING_TYPE_CHOICES, blank=True)

    # Address
    address_line1 = models.CharField(max_length=255)
    address_line2 = models.CharField(max_length=255, blank=True, null=True)
    city = models.CharField(max_length=100)
    state = models.CharField(max_length=100)
    country = models.CharField(max_length=100, default='DO')
    postal_code = models.CharField(max_length=20, blank=True, default='')

    # Identification
    id_type = models.CharField(
        max_length=50,
        choices=[
            ('cedula', 'Cédula'),
            ('rnc', 'RNC (Registro Nacional de Contribuyentes)'),
            ('nss', 'NSS (Número de Seguridad Social)'),
            ('ncf', 'NCF (Número de Comprobante Fiscal)'),
            ('passport', 'Passport'),
            ('driver_license', 'Driver License'),
        ]
    )
    id_number = models.CharField(max_length=50, unique=True)
    id_expiry_date = models.DateField(blank=True, null=True)
    id_document = models.FileField(upload_to=tenant_upload_to('customer_documents/ids'), max_length=255, blank=True, null=True)

    # Employment Information
    employment_status = models.CharField(
        max_length=50,
        choices=[
            ('employed', 'Employed'),
            ('self_employed', 'Self Employed'),
            ('unemployed', 'Unemployed'),
            ('retired', 'Retired'),
        ],
        blank=True, null=True
    )
    employer_name = models.CharField(max_length=200, blank=True, null=True)
    occupation = models.CharField(max_length=100, blank=True, null=True)
    employment_start_date = models.DateField(
        blank=True, null=True,
        help_text='Fecha de ingreso al empleo actual'
    )
    monthly_income = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        blank=True,
        null=True
    )

    # Financial Information
    credit_score = models.IntegerField(
        validators=[MinValueValidator(300), MaxValueValidator(850)],
        blank=True,
        null=True
    )

    # Status
    STATUS_CHOICES = [
        ('active', 'Active'),
        ('inactive', 'Inactive'),
        ('blacklisted', 'Blacklisted'),
    ]
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='active')
    notes = models.TextField(blank=True, null=True)

    # Profile Photo
    photo = models.ImageField(upload_to=tenant_upload_to('customer_photos'), max_length=255, blank=True, null=True)

    class Meta:
        db_table = 'customers'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['customer_id']),
            models.Index(fields=['id_number']),
            models.Index(fields=['email']),
        ]

    def __str__(self):
        return f"{self.customer_id} - {self.get_full_name()}"

    def get_full_name(self):
        """Return customer's full name"""
        parts = [self.first_name, self.middle_name, self.last_name]
        return ' '.join(filter(None, parts))

    def save(self, *args, **kwargs):
        if not self.customer_id:
            # Generate unique customer ID
            self.customer_id = f"CUS-{uuid.uuid4().hex[:8].upper()}"
        super().save(*args, **kwargs)


class CustomerDocument(UUIDModel, AuditModel):
    """
    Customer Document model for storing various customer documents
    (ID cards, proof of income, bank statements, etc.)
    """
    customer = models.ForeignKey(
        Customer,
        on_delete=models.CASCADE,
        related_name='documents'
    )

    # Document Type
    DOCUMENT_TYPE_CHOICES = [
        ('id_card', 'ID Card / Cédula'),
        ('passport', 'Passport'),
        ('drivers_license', 'Driver\'s License'),
        ('proof_of_income', 'Proof of Income'),
        ('bank_statement', 'Bank Statement'),
        ('proof_of_address', 'Proof of Address'),
        ('employment_letter', 'Employment Letter'),
        ('tax_return', 'Tax Return'),
        ('business_license', 'Business License'),
        ('utility_bill', 'Utility Bill'),
        ('contract', 'Contract / Agreement'),
        ('other', 'Other Document'),
    ]
    document_type = models.CharField(max_length=50, choices=DOCUMENT_TYPE_CHOICES)

    # Document Details
    title = models.CharField(
        max_length=200,
        help_text="Document title or description"
    )
    description = models.TextField(blank=True, null=True)
    document_file = models.FileField(
        upload_to=tenant_upload_to('customer_documents'),
        max_length=255,
        help_text="Upload document file (PDF, JPG, PNG, etc.)"
    )

    # File metadata
    file_size = models.IntegerField(
        blank=True,
        null=True,
        help_text="File size in bytes"
    )
    file_type = models.CharField(
        max_length=50,
        blank=True,
        null=True,
        help_text="MIME type of the file"
    )

    # Verification Status
    VERIFICATION_STATUS_CHOICES = [
        ('pending', 'Pending Verification'),
        ('verified', 'Verified'),
        ('rejected', 'Rejected'),
        ('expired', 'Expired'),
    ]
    verification_status = models.CharField(
        max_length=20,
        choices=VERIFICATION_STATUS_CHOICES,
        default='pending'
    )
    verified_by = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='verified_documents',
        help_text='User who verified this document'
    )
    verified_at = models.DateTimeField(blank=True, null=True)
    rejection_reason = models.TextField(
        blank=True,
        null=True,
        help_text='Reason for rejection if status is rejected'
    )

    # Document dates
    issue_date = models.DateField(
        blank=True,
        null=True,
        help_text='Document issue/creation date'
    )
    expiry_date = models.DateField(
        blank=True,
        null=True,
        help_text='Document expiration date (if applicable)'
    )

    # Additional metadata
    notes = models.TextField(blank=True, null=True)
    is_primary = models.BooleanField(
        default=False,
        help_text='Mark as primary document of this type'
    )

    class Meta:
        db_table = 'customer_documents'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['customer', 'document_type']),
            models.Index(fields=['verification_status']),
            models.Index(fields=['expiry_date']),
        ]

    def __str__(self):
        return f"{self.customer.get_full_name()} - {self.get_document_type_display()}"

    def save(self, *args, **kwargs):
        # Auto-populate file metadata
        if self.document_file and not self.file_size:
            self.file_size = self.document_file.size

        super().save(*args, **kwargs)

    @property
    def is_expired(self):
        """Check if document has expired"""
        if not self.expiry_date:
            return False
        return self.expiry_date < timezone.localdate()

    @property
    def file_size_mb(self):
        """Return file size in MB"""
        if self.file_size:
            return round(self.file_size / (1024 * 1024), 2)
        return None


class Loan(UUIDModel, AuditModel):
    """
    Loan model representing a loan agreement
    """
    # Loan Identification
    loan_number = models.CharField(max_length=50, unique=True, editable=False)
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        related_name='loans'
    )

    # Loan Type
    LOAN_TYPE_CHOICES = [
        ('personal', 'Personal Loan'),
        ('auto', 'Auto Loan'),
        ('mortgage', 'Mortgage'),
        ('business', 'Business Loan'),
        ('student', 'Student Loan'),
        ('payday', 'Payday Loan'),
    ]
    loan_type = models.CharField(max_length=50, choices=LOAN_TYPE_CHOICES)

    # Loan Amount Details
    principal_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP'
    )
    interest_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        validators=[MinValueValidator(0), MaxValueValidator(100)],
        help_text="Tasa de interés MENSUAL en porcentaje (5 = 5 % mensual). "
                  "Por período: diario /30, semanal /4, quincenal /2, trimestral ×3."
    )

    # Interest Type
    INTEREST_TYPE_CHOICES = [
        ('flat', 'Interés plano'),
        ('saldo_insoluto', 'Saldo insoluto'),
        ('french', 'Francés (cuota fija)'),
        ('german', 'Alemán (capital fijo)'),
        # Valores heredados (fixed ≈ flat, variable ≈ saldo_insoluto)
        ('fixed', 'Fixed Interest Rate'),
        ('variable', 'Variable Interest Rate'),
        ('variable_rd', 'Variable (RD) - Direct Rate per Period'),
    ]
    interest_type = models.CharField(
        max_length=20,
        choices=INTEREST_TYPE_CHOICES,
        default='fixed',
        help_text="Método de amortización (ver apps.loans.amortization)"
    )

    term_months = models.IntegerField(
        validators=[MinValueValidator(1)],
        help_text="Loan term in months"
    )

    # Payment Details
    PAYMENT_FREQUENCY_CHOICES = [
        ('daily', 'Daily'),
        ('weekly', 'Weekly'),
        ('biweekly', 'Bi-Weekly'),
        ('monthly', 'Monthly'),
        ('quarterly', 'Quarterly'),
    ]
    payment_frequency = models.CharField(
        max_length=20,
        choices=PAYMENT_FREQUENCY_CHOICES,
        default='monthly'
    )
    payment_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        help_text="Regular payment amount"
    )

    # Dates
    application_date = models.DateField(default=timezone.localdate)  # date, no datetime
    approval_date = models.DateField(blank=True, null=True)
    rejection_date = models.DateField(blank=True, null=True)
    disbursement_date = models.DateField(blank=True, null=True)
    first_payment_date = models.DateField(blank=True, null=True)
    maturity_date = models.DateField(blank=True, null=True)

    # Status
    STATUS_CHOICES = [
        ('pending', 'Pending Approval'),
        ('approved', 'Approved'),
        ('active', 'Active'),
        ('paid', 'Paid Off'),
        ('defaulted', 'Defaulted'),
        ('written_off', 'Written Off'),
        ('rejected', 'Rejected'),
    ]
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='pending')

    # Cláusula SEXTO: cuotas mínimas al saldar antes del plazo que dice el contrato del préstamo.
    # La fija services.contracts al generar el contrato (0 si su texto no trae la cláusula) y no
    # cambia una vez firmado, aunque la financiera cambie su número después.
    early_payoff_min_installments = models.PositiveSmallIntegerField(
        'Cuotas mínimas al saldar antes del plazo',
        default=0,
        validators=[MaxValueValidator(60)],
        help_text='La fija el contrato del préstamo; 0 = sólo el capital de las restantes.',
    )

    # Balances
    outstanding_balance = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )
    total_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )
    total_interest_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )
    late_fees = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )

    # Loan Officer
    loan_officer = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        related_name='managed_loans'
    )

    # Cobrador asignado (F4a): quien visita y cobra este préstamo. Distinto del oficial.
    collector = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='collected_loans',
        help_text='Cobrador asignado al préstamo.',
    )

    # Approval/Rejection tracking
    approved_by = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='approved_loans',
        help_text='User who approved this loan'
    )
    rejected_by = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='rejected_loans',
        help_text='User who rejected this loan'
    )
    approval_notes = models.TextField(blank=True, null=True, help_text='Notes from approval/rejection')

    # Additional Information
    purpose = models.TextField(blank=True, null=True)
    notes = models.TextField(blank=True, null=True)
    terms_accepted = models.BooleanField(default=False)
    contract_document = models.FileField(
        upload_to=tenant_upload_to('loan_contracts'),
        max_length=255,
        blank=True,
        null=True
    )

    class Meta:
        db_table = 'loans'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['loan_number']),
            models.Index(fields=['status']),
            models.Index(fields=['customer']),
        ]

    def __str__(self):
        return f"{self.loan_number} - {self.customer.get_full_name()}"

    def clean(self):
        """Validate Money fields"""
        from django.core.exceptions import ValidationError
        from decimal import Decimal

        errors = {}

        # Validate principal_amount
        if self.principal_amount and self.principal_amount.amount <= Decimal('0'):
            errors['principal_amount'] = 'Principal amount must be greater than 0'

        # Validate payment_amount
        if self.payment_amount and self.payment_amount.amount <= Decimal('0'):
            errors['payment_amount'] = 'Payment amount must be greater than 0'

        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        if not self.loan_number:
            # Generate unique loan number
            self.loan_number = f"LN-{timezone.now().year}-{uuid.uuid4().hex[:8].upper()}"
        if self.status == 'approved' and not self.approval_date:
            self.approval_date = timezone.localdate()
        if self.status == 'rejected' and not self.rejection_date:
            self.rejection_date = timezone.localdate()
        super().save(*args, **kwargs)

    def projected_totals(self):
        """
        Cuota, total a pagar e interés total con el mismo cálculo que la calculadora
        (`apps.loans.amortization`). Si el cronograma ya existe, los totales salen de él.
        """
        from decimal import Decimal

        from .amortization import build_installments, number_of_payments

        principal = self.principal_amount.amount
        schedules = list(self.payment_schedules.all()) if self.pk else []
        if schedules:
            total = sum((s.total_amount.amount for s in schedules), Decimal('0'))
            ordered = sorted(schedules, key=lambda s: s.installment_number)
            return {
                'payment': ordered[0].total_amount.amount,
                'total_amount': total,
                'total_interest': total - principal,
            }
        rows, payment, interest = build_installments(
            principal,
            self.interest_rate,
            number_of_payments(self.term_months, self.payment_frequency),
            self.payment_frequency,
            self.interest_type,
        )
        return {
            'payment': payment,
            'total_amount': sum((r['payment'] for r in rows), Decimal('0')),
            'total_interest': interest,
        }

    @property
    def total_amount(self):
        """Total a pagar (capital + interés), del mismo cálculo que la calculadora."""
        from moneyed import Money

        return Money(self.projected_totals()['total_amount'], self.principal_amount.currency)

    @property
    def total_interest(self):
        from moneyed import Money

        return Money(self.projected_totals()['total_interest'], self.principal_amount.currency)

    @property
    def is_overdue(self):
        """Check if loan has overdue payments"""
        if self.status != 'active':
            return False
        overdue_schedules = self.payment_schedules.filter(
            due_date__lt=timezone.localdate(),
            status='pending'
        )
        return overdue_schedules.exists()


class LoanSchedule(UUIDModel, TimeStampedModel):
    """
    Payment schedule for a loan
    """
    loan = models.ForeignKey(
        Loan,
        on_delete=models.CASCADE,
        related_name='payment_schedules'
    )
    installment_number = models.IntegerField()
    due_date = models.DateField()

    # Amount breakdown
    total_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP'
    )
    principal_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP'
    )
    interest_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP'
    )

    # Payment tracking
    paid_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )
    paid_date = models.DateField(blank=True, null=True)

    # Late fee tracking (Mora)
    actual_payment_date = models.DateField(
        blank=True,
        null=True,
        help_text='Fecha real del pago (puede diferir de due_date)'
    )

    days_overdue = models.IntegerField(
        default=0,
        help_text='Días de atraso (auto-calculado)'
    )

    late_fee_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00'),
        help_text='Monto de mora acumulado'
    )

    late_fee_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00'),
        help_text='Mora pagada'
    )

    interest_waived = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00'),
        help_text='Interés condonado (abono a capital que cubrió el capital de la cuota)'
    )

    late_fee_waived = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00'),
        help_text='Mora condonada: Σ condonaciones no anuladas (`LateFeeWaiver`)'
    )

    STATUS_CHOICES = [
        ('pending', 'Pending'),
        ('paid', 'Paid'),
        ('overdue', 'Overdue'),
        ('partial', 'Partially Paid'),
        ('written_off', 'Written Off'),  # Castigado/Pérdida
    ]
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='pending')

    class Meta:
        db_table = 'loan_schedules'
        ordering = ['loan', 'installment_number']
        unique_together = ['loan', 'installment_number']

    def __str__(self):
        return f"{self.loan.loan_number} - Installment {self.installment_number}"

    @property
    def balance(self):
        """Lo que falta de la cuota: total − pagado − interés condonado (sin la mora)."""
        return self.total_amount - self.paid_amount - self.interest_waived


class LoanPayment(UUIDModel, AuditModel):
    """
    Payment made towards a loan
    """
    payment_number = models.CharField(max_length=50, unique=True, editable=False)
    loan = models.ForeignKey(
        Loan,
        on_delete=models.PROTECT,
        related_name='payments'
    )
    schedule = models.ForeignKey(
        LoanSchedule,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='payments'
    )

    # Payment Details
    payment_date = models.DateField(default=timezone.localdate)  # date, no datetime
    amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP'
    )

    # Amount allocation
    principal_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )
    interest_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )
    late_fee_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=0
    )

    # Payment Method
    PAYMENT_METHOD_CHOICES = [
        ('cash', 'Cash'),
        ('check', 'Check'),
        ('bank_transfer', 'Bank Transfer'),
        ('card', 'Credit/Debit Card'),
        ('mobile_payment', 'Mobile Payment'),
    ]
    payment_method = models.CharField(max_length=50, choices=PAYMENT_METHOD_CHOICES)
    reference_number = models.CharField(max_length=100, blank=True, null=True)

    # Status
    STATUS_CHOICES = [
        ('pending', 'Pending'),
        ('completed', 'Completed'),
        ('failed', 'Failed'),
        ('cancelled', 'Cancelled'),
        ('reversed', 'Reversed'),
    ]
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='completed')

    # Reverso / anulación (traza obligatoria; el detalle completo va en AuditLog)
    reversed_at = models.DateTimeField(blank=True, null=True)
    reversed_by = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='reversed_payments',
    )
    reversal_reason = models.TextField(blank=True, default='')

    notes = models.TextField(blank=True, null=True)
    receipt = models.FileField(upload_to=tenant_upload_to('payment_receipts'), max_length=255, blank=True, null=True)

    class Meta:
        db_table = 'loan_payments'
        ordering = ['-payment_date', '-created_at']
        indexes = [
            models.Index(fields=['payment_number']),
            models.Index(fields=['loan']),
            models.Index(fields=['payment_date']),
        ]

    def __str__(self):
        return f"{self.payment_number} - {self.amount}"

    def clean(self):
        """Validate Money fields"""
        from django.core.exceptions import ValidationError
        from decimal import Decimal

        errors = {}

        # Validate amount
        if self.amount and self.amount.amount <= Decimal('0'):
            errors['amount'] = 'Payment amount must be greater than 0'

        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        if not self.payment_number:
            # Generate unique payment number
            self.payment_number = f"PMT-{timezone.now().year}-{uuid.uuid4().hex[:8].upper()}"
        super().save(*args, **kwargs)


class PaymentAllocation(UUIDModel, TimeStampedModel):
    """Cuánto de un pago fue a cada cuota (una línea por cuota tocada).

    Lo pendiente de una cuota es su total menos las líneas de los pagos
    `completed` (`services.payment_allocation.open_installments`); revertir un
    pago sólo excluye sus líneas.
    """
    KIND_CHOICES = [
        ('cuota', 'Cuota'),
        ('abono', 'Abono a capital'),
    ]

    payment = models.ForeignKey(
        LoanPayment,
        on_delete=models.CASCADE,
        related_name='allocations'
    )
    # RESTRICT: una cuota con líneas no se borra sola, pero no estorba a la cascada del
    # préstamo cuando sus pagos (y con ellos las líneas) se borran en la misma operación.
    schedule = models.ForeignKey(
        LoanSchedule,
        on_delete=models.RESTRICT,
        related_name='allocations'
    )
    kind = models.CharField(max_length=10, choices=KIND_CHOICES, default='cuota')
    late_fee_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00')
    )
    interest_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00')
    )
    principal_paid = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00')
    )
    interest_waived = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00')
    )

    class Meta:
        db_table = 'loan_payment_allocations'
        ordering = ['schedule__installment_number']

    def __str__(self):
        return f"{self.payment_id} → cuota {self.schedule_id} ({self.kind})"


class LateFeeWaiver(UUIDModel, TimeStampedModel):
    """Mora condonada de una cuota, con motivo y el autorizador (dueño o admin con 2FA).

    No se borra ni se edita: se anula (`voided_at`, `voided_by`, `void_reason`). La mora
    pendiente de una cuota es `late_fee_amount − late_fee_paid − late_fee_waived`, donde
    `LoanSchedule.late_fee_waived` = Σ condonaciones no anuladas (lo reconstruye
    `signals.recalculate_schedules_from_payments`).
    """
    # PROTECT/RESTRICT: ni el préstamo ni la cuota se borran con condonaciones.
    loan = models.ForeignKey(
        Loan,
        on_delete=models.PROTECT,
        related_name='late_fee_waivers'
    )
    schedule = models.ForeignKey(
        LoanSchedule,
        on_delete=models.RESTRICT,
        related_name='late_fee_waivers'
    )
    amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP'
    )
    reason = models.TextField()
    authorized_by = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        related_name='authorized_late_fee_waivers',
    )
    created_by = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        related_name='created_late_fee_waivers',
    )
    voided_at = models.DateTimeField(blank=True, null=True)
    voided_by = models.ForeignKey(
        'users.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='voided_late_fee_waivers',
    )
    void_reason = models.TextField(blank=True, default='')

    class Meta:
        db_table = 'loan_late_fee_waivers'
        ordering = ['-created_at']
        indexes = [models.Index(fields=['loan', 'voided_at'])]

    def __str__(self):
        return f"Condonación {self.amount} → cuota {self.schedule_id}"


class Collateral(UUIDModel, AuditModel):
    """
    Collateral/guarantee for a loan
    """
    loan = models.ForeignKey(
        Loan,
        on_delete=models.CASCADE,
        related_name='collaterals'
    )

    # Collateral Type
    COLLATERAL_TYPE_CHOICES = [
        ('vehicle', 'Vehicle'),
        ('property', 'Property/Real Estate'),
        ('equipment', 'Equipment'),
        ('inventory', 'Inventory'),
        ('securities', 'Securities/Stocks'),
        ('cash_deposit', 'Cash Deposit'),
        ('other', 'Other'),
    ]
    collateral_type = models.CharField(max_length=50, choices=COLLATERAL_TYPE_CHOICES)

    # Collateral Details
    description = models.TextField(blank=True, default='')
    estimated_value = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP'
    )
    appraisal_value = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        blank=True,
        null=True
    )
    appraisal_date = models.DateField(blank=True, null=True)

    # Documentation
    documents = models.FileField(
        upload_to=tenant_upload_to('collateral_documents'),
        max_length=255,
        blank=True,
        null=True
    )
    photos = models.ImageField(
        upload_to=tenant_upload_to('collateral_photos'),
        max_length=255,
        blank=True,
        null=True
    )

    # Status
    STATUS_CHOICES = [
        ('active', 'Active'),
        ('released', 'Released'),
        ('liquidated', 'Liquidated'),
    ]
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='active')

    notes = models.TextField(blank=True, null=True)

    # Type-specific metadata stored as JSON
    # For vehicles: {brand, model, year, plate, color, vin, engine_number}
    # For property: {address, size_sqm, title_deed_number, registry_number}
    # For equipment: {brand, model, serial_number}
    metadata = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = 'loan_collaterals'
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.get_collateral_type_display()} - {self.loan.loan_number}"


# Import collection models
from .models_collections import CollectionReminder, CollectionContact

# Import contract models
from .models_contracts import ContractTemplate, Contract

# Import guarantor model
from .models_guarantors import Guarantor
from .models_geolocation import CollectorVisit, CollectorLocation
from .models_contacts import CustomerPhone, CustomerEmail
from .models_references import CustomerReference
from .models_impresiones import ImpresionDocumento
