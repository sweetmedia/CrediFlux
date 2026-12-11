"""
Serializers for loan module
"""
import logging
import re
from decimal import Decimal

from django.core.files.uploadedfile import UploadedFile
from django.db.models.fields.files import FieldFile
from rest_framework import serializers
from rest_framework.exceptions import APIException
from .models import Customer, CustomerDocument, Loan, LoanSchedule, LoanPayment, Collateral
from .models_collections import CollectionReminder, CollectionContact
from .models_contracts import ContractTemplate, Contract
from .models_guarantors import Guarantor
from apps.core.media import SignedFilesModelSerializer
from apps.core.serializer_fields import BlankAsNullMixin
from .fields import TenantUserField
from .utils_ids import normalize_id_number  # noqa: F401  (reexportada)
from .services.guarantors import guarantor_of
from apps.users.authz import has_perm
from .policy import (
    LOAN_LIFECYCLE_FIELDS, LOAN_LOCKED_FIELDS, LOAN_TERM_FIELDS, OPEN_CONTRACT_MESSAGE,
    get_policy_tenant, loan_has_open_contract, loan_terms_locked, validate_origination,
)

logger = logging.getLogger(__name__)

# `id_number` del cliente: sin caracteres que una hoja de cálculo interprete (=, +, @...).
ID_NUMBER_RE = re.compile(r'^[A-Za-z0-9 -]+$')
ID_NUMBER_DIGITS = {'cedula': 11, 'rnc': 9}


class MoneyAmountField(serializers.DecimalField):
    """Decimal field that can safely serialize djmoney Money objects."""

    def to_representation(self, value):
        if value is None:
            return None
        if hasattr(value, 'amount'):
            value = value.amount
        return super().to_representation(value)


class CustomerDocumentSerializer(SignedFilesModelSerializer):
    """Serializer for CustomerDocument model"""
    verified_by_name = serializers.CharField(source='verified_by.get_full_name', read_only=True, allow_null=True)
    is_expired = serializers.BooleanField(read_only=True)
    file_size_mb = serializers.FloatField(read_only=True)
    document_type_display = serializers.CharField(source='get_document_type_display', read_only=True)
    verification_status_display = serializers.CharField(source='get_verification_status_display', read_only=True)

    class Meta:
        model = CustomerDocument
        fields = [
            'id', 'customer', 'document_type', 'document_type_display',
            'title', 'description', 'document_file', 'file_size', 'file_type',
            'file_size_mb', 'verification_status', 'verification_status_display',
            'verified_by', 'verified_by_name', 'verified_at', 'rejection_reason',
            'issue_date', 'expiry_date', 'is_expired', 'notes', 'is_primary',
            'created_at', 'updated_at'
        ]
        read_only_fields = [
            'id', 'file_size', 'file_type', 'verified_by', 'verified_at',
            'verification_status', 'rejection_reason',
            'created_at', 'updated_at'
        ]

    def validate_document_file(self, value):
        """Validate document file size and type"""
        # Max file size: 10MB
        max_size = 10 * 1024 * 1024  # 10MB in bytes
        if value.size > max_size:
            raise serializers.ValidationError(f"File size cannot exceed 10MB. Current size: {value.size / (1024 * 1024):.2f}MB")

        # Allowed file types
        allowed_types = [
            'application/pdf',
            'image/jpeg',
            'image/jpg',
            'image/png',
            'image/gif',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ]

        if value.content_type not in allowed_types:
            raise serializers.ValidationError(
                f"File type '{value.content_type}' is not allowed. "
                "Allowed types: PDF, JPG, PNG, GIF, Word, Excel"
            )

        return value

    def create(self, validated_data):
        """Auto-populate file metadata on creation"""
        document_file = validated_data.get('document_file')
        if document_file:
            validated_data['file_size'] = document_file.size
            validated_data['file_type'] = document_file.content_type

        return super().create(validated_data)


class CustomerDocumentListSerializer(SignedFilesModelSerializer):
    """Lightweight serializer for document list"""
    document_type_display = serializers.CharField(source='get_document_type_display', read_only=True)
    verification_status_display = serializers.CharField(source='get_verification_status_display', read_only=True)
    is_expired = serializers.BooleanField(read_only=True)

    class Meta:
        model = CustomerDocument
        fields = [
            'id', 'document_type', 'document_type_display', 'title',
            'verification_status', 'verification_status_display',
            'is_expired', 'expiry_date', 'is_primary', 'created_at'
        ]


class CustomerSerializer(BlankAsNullMixin, SignedFilesModelSerializer):
    """Serializer for Customer model"""
    full_name = serializers.CharField(source='get_full_name', read_only=True)
    total_loans = serializers.SerializerMethodField()
    active_loans = serializers.SerializerMethodField()
    documents = CustomerDocumentListSerializer(many=True, read_only=True)
    guarantor_of = serializers.SerializerMethodField()
    in_arrears = serializers.SerializerMethodField()

    # Ingreso: se escribe y se lee como número (no como Money ni string); al darlo de alta va en
    # la moneda por defecto de la financiera y al editarlo conserva la suya.
    monthly_income = MoneyAmountField(
        max_digits=14, decimal_places=2, min_value=Decimal('0'), coerce_to_string=False,
        allow_null=True, required=False,
    )
    monthly_income_currency = serializers.CharField(read_only=True)

    class Meta:
        model = Customer
        fields = [
            'id', 'customer_id', 'first_name', 'middle_name', 'last_name', 'full_name',
            'date_of_birth', 'gender', 'email', 'phone', 'alternate_phone',
            'nickname', 'supervisor_name', 'supervisor_phone',
            'marital_status', 'sector', 'municipality', 'birth_place', 'housing_type',
            'address_line1', 'address_line2', 'city', 'state', 'country', 'postal_code',
            'id_type', 'id_number', 'id_expiry_date', 'id_document',
            'employment_status', 'employer_name', 'occupation', 'employment_start_date', 'monthly_income',
            'monthly_income_currency', 'credit_score', 'status', 'notes', 'photo',
            'total_loans', 'active_loans', 'documents', 'guarantor_of', 'in_arrears', 'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'customer_id', 'created_at', 'updated_at']

    def create(self, validated_data):
        # El ingreso se guarda en la moneda por defecto de la financiera (como el del garante);
        # un PATCH no la cambia (`update` no la toca).
        request = self.context.get('request')
        tenant = getattr(request, 'tenant', None) if request else None
        moneda = getattr(tenant, 'default_currency', None)
        if moneda and validated_data.get('monthly_income') is not None:
            from moneyed import Money
            validated_data['monthly_income'] = Money(validated_data['monthly_income'], moneda)
        return super().create(validated_data)

    def get_in_arrears(self, obj):
        """Misma regla que la lista (services/arrears.py)."""
        from .services.arrears import loans_in_arrears
        return loans_in_arrears().filter(customer=obj).exists()

    def get_guarantor_of(self, obj):
        # Número y estado del préstamo garantizado sólo con loans.view (sin request, no).
        request = self.context.get('request')
        con_prestamo = bool(request and has_perm(request.user, 'loans.view'))
        return guarantor_of(obj.id_number, exclude_customer_id=obj.id, con_prestamo=con_prestamo)

    def get_total_loans(self, obj):
        return obj.loans.count()

    def get_active_loans(self, obj):
        return obj.loans.filter(status='active').count()

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if 'id_number' not in attrs and 'id_type' not in attrs:
            return attrs

        instance = self.instance
        id_number = attrs.get('id_number', getattr(instance, 'id_number', None)) or ''
        id_type = attrs.get('id_type', getattr(instance, 'id_type', None))

        # El formulario de edición envía un PUT completo: un cliente heredado con un
        # id que no cumple la regla debe poder editarse si el id no cambia.
        if instance is not None and id_type == instance.id_type and (
            normalize_id_number(id_number) == normalize_id_number(instance.id_number)
        ):
            if 'id_number' in attrs:
                attrs['id_number'] = instance.id_number  # se conserva tal cual (sin variantes)
            return attrs

        if not ID_NUMBER_RE.match(id_number):
            raise serializers.ValidationError({
                'id_number': 'El número de identificación sólo admite letras, dígitos, guiones y espacios.'
            })

        expected_digits = ID_NUMBER_DIGITS.get(id_type)
        if expected_digits:
            digits = normalize_id_number(id_number)
            if not (digits.isdigit() and len(digits) == expected_digits):
                label = 'La cédula' if id_type == 'cedula' else 'El RNC'
                raise serializers.ValidationError({
                    'id_number': f'{label} debe tener exactamente {expected_digits} dígitos.'
                })
        return attrs


class PublicContractCustomerSerializer(SignedFilesModelSerializer):
    """Minimal customer data for public contract views"""
    full_name = serializers.CharField(source='get_full_name', read_only=True)

    class Meta:
        model = Customer
        fields = ['full_name']


class PublicContractSerializer(SignedFilesModelSerializer):
    """Minimal contract payload safe for tokenized public access"""
    customer = PublicContractCustomerSerializer(source='loan.customer', read_only=True)
    loan_number = serializers.CharField(source='loan.loan_number', read_only=True)
    # La página pública de firma (frontend/app/sign/[token]) lee customer_name y content.
    customer_name = serializers.CharField(source='loan.customer.get_full_name', read_only=True)

    class Meta:
        model = Contract
        fields = [
            'id', 'contract_number', 'status', 'content', 'customer', 'customer_name',
            'loan_number', 'generated_at', 'customer_signed_at', 'officer_signed_at'
        ]
        read_only_fields = fields


class CustomerListSerializer(SignedFilesModelSerializer):
    """Fila de la lista de clientes.

    En la lista (`CustomerViewSet._annotate_list`) los conteos, el balance, el
    último pago y la mora vienen anotados; fuera de ella (p. ej. `customer_details`
    del préstamo) se calculan para ese único cliente.
    """
    full_name = serializers.CharField(source='get_full_name', read_only=True)
    total_loans = serializers.SerializerMethodField()
    active_loans = serializers.SerializerMethodField()
    total_balance = serializers.SerializerMethodField()
    last_payment_date = serializers.SerializerMethodField()
    in_arrears = serializers.SerializerMethodField()
    days_in_arrears = serializers.SerializerMethodField()
    monthly_income = MoneyAmountField(
        max_digits=14, decimal_places=2, coerce_to_string=False, allow_null=True, read_only=True,
    )
    monthly_income_currency = serializers.CharField(read_only=True)

    class Meta:
        model = Customer
        fields = [
            'id', 'customer_id', 'first_name', 'last_name', 'full_name', 'nickname',
            'email', 'phone', 'id_type', 'id_number', 'address_line1', 'address_line2',
            'city', 'state', 'country', 'postal_code', 'monthly_income', 'monthly_income_currency',
            'status', 'total_loans', 'active_loans',
            'total_balance', 'last_payment_date', 'in_arrears', 'days_in_arrears', 'created_at'
        ]

    def get_total_loans(self, obj):
        if hasattr(obj, '_total_loans'):
            return obj._total_loans
        return obj.loans.count()

    def get_active_loans(self, obj):
        if hasattr(obj, '_active_loans'):
            return obj._active_loans
        return obj.loans.filter(status='active').count()

    def get_total_balance(self, obj):
        """Saldo de los préstamos activos y en mora (exposición), uno por moneda."""
        saldos = self.context.get('saldos_por_cliente')
        if saldos is not None:
            return saldos.get(obj.pk, {})
        from django.db.models import Sum
        from apps.core.montos import sumar_por_moneda
        request = self.context.get('request')
        defecto = getattr(getattr(request, 'tenant', None), 'default_currency', None) or 'DOP'
        return sumar_por_moneda(
            obj.loans.filter(status__in=['active', 'defaulted']),
            'principal_amount_currency', Sum('outstanding_balance'), defecto=defecto,
        )

    def get_last_payment_date(self, obj):
        if hasattr(obj, '_last_payment_date'):
            value = obj._last_payment_date
        else:
            value = LoanPayment.objects.filter(loan__customer=obj, status='completed').order_by(
                '-payment_date'
            ).values_list('payment_date', flat=True).first()
        return value.isoformat() if value else None

    def get_in_arrears(self, obj):
        if hasattr(obj, '_in_arrears'):
            return bool(obj._in_arrears)
        from .services.arrears import loans_in_arrears
        return loans_in_arrears().filter(customer=obj).exists()

    def get_days_in_arrears(self, obj):
        """Días desde el vencimiento sin saldar más viejo de sus préstamos en mora; 0 si al día."""
        from django.utils import timezone
        from .services.arrears import loans_in_arrears, unpaid_past_due_schedules
        if not self.get_in_arrears(obj):
            return 0
        if hasattr(obj, '_arrears_since'):
            since = obj._arrears_since
        else:
            first = unpaid_past_due_schedules().filter(
                loan__in=loans_in_arrears().filter(customer=obj)
            ).order_by('due_date').first()
            since = first.due_date if first else None
        return (timezone.localdate() - since).days if since else 0


class CollateralSerializer(SignedFilesModelSerializer):
    """Serializer for Collateral model"""
    estimated_value = MoneyAmountField(max_digits=14, decimal_places=2)
    appraisal_value = MoneyAmountField(max_digits=14, decimal_places=2, allow_null=True, required=False)
    description = serializers.CharField(required=False, allow_blank=True, default='')
    currency = serializers.SerializerMethodField()

    class Meta:
        model = Collateral
        fields = [
            'id', 'loan', 'collateral_type', 'description',
            'estimated_value', 'appraisal_value', 'appraisal_date', 'currency',
            'documents', 'photos', 'status', 'notes', 'metadata',
            'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def get_currency(self, obj):
        return obj.estimated_value.currency.code

    def to_representation(self, instance):
        """Convert Money fields to decimal for reading"""
        data = super().to_representation(instance)
        if instance.estimated_value:
            data['estimated_value'] = float(instance.estimated_value.amount)
        if instance.appraisal_value:
            data['appraisal_value'] = float(instance.appraisal_value.amount)
        return data

    def create(self, validated_data):
        """Handle Money field creation"""
        from djmoney.money import Money

        currency = 'DOP'
        request = self.context.get('request')
        tenant = getattr(request, 'tenant', None) if request else None
        if tenant and getattr(tenant, 'default_currency', None):
            currency = tenant.default_currency

        # Convert decimal to Money for estimated_value
        if 'estimated_value' in validated_data:
            validated_data['estimated_value'] = Money(
                validated_data['estimated_value'], currency
            )

        # Convert decimal to Money for appraisal_value if present
        if validated_data.get('appraisal_value'):
            validated_data['appraisal_value'] = Money(
                validated_data['appraisal_value'], currency
            )

        collateral = super().create(validated_data)

        # Sin silenciar errores: corre dentro de la transacción de la vista y un fallo al
        # rehacer el contrato debe deshacer también la escritura de la garantía.
        from .utils_contracts import regenerate_latest_loan_contract
        regenerate_latest_loan_contract(collateral.loan, tenant)

        return collateral

    def update(self, instance, validated_data):
        """Handle Money field updates"""
        from djmoney.money import Money

        request = self.context.get('request')
        tenant = getattr(request, 'tenant', None) if request else None
        # Una garantía editada conserva su moneda (la de su alta), no toma la por defecto de hoy.
        currency = instance.estimated_value.currency.code

        # Convert decimal to Money for estimated_value
        if 'estimated_value' in validated_data:
            validated_data['estimated_value'] = Money(
                validated_data['estimated_value'], currency
            )

        # Convert decimal to Money for appraisal_value if present
        if validated_data.get('appraisal_value'):
            validated_data['appraisal_value'] = Money(
                validated_data['appraisal_value'], currency
            )

        collateral = super().update(instance, validated_data)

        # Sin silenciar errores: corre dentro de la transacción de la vista y un fallo al
        # rehacer el contrato debe deshacer también la escritura de la garantía.
        from .utils_contracts import regenerate_latest_loan_contract
        regenerate_latest_loan_contract(collateral.loan, tenant)

        return collateral


class LoanScheduleSerializer(SignedFilesModelSerializer):
    """Serializer for LoanSchedule model"""
    loan_number = serializers.CharField(source='loan.loan_number', read_only=True)
    customer_name = serializers.CharField(source='loan.customer.get_full_name', read_only=True)
    customer_phone = serializers.CharField(source='loan.customer.phone', read_only=True)
    customer_address = serializers.CharField(source='loan.customer.address_line1', read_only=True)
    customer_id = serializers.UUIDField(source='loan.customer.id', read_only=True)

    # Convert Money fields to decimal for frontend
    total_amount = serializers.DecimalField(source='total_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    principal_amount = serializers.DecimalField(source='principal_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    interest_amount = serializers.DecimalField(source='interest_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    paid_amount = serializers.DecimalField(source='paid_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    balance = serializers.DecimalField(source='balance.amount', max_digits=14, decimal_places=2, read_only=True)
    late_fee_amount = serializers.DecimalField(source='late_fee_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    late_fee_paid = serializers.DecimalField(source='late_fee_paid.amount', max_digits=14, decimal_places=2, read_only=True)
    late_fee_waived = serializers.DecimalField(source='late_fee_waived.amount', max_digits=14, decimal_places=2, read_only=True)
    currency = serializers.SerializerMethodField()

    class Meta:
        model = LoanSchedule
        fields = [
            'currency',
            'id', 'loan', 'loan_number', 'customer_name', 'customer_phone', 'customer_address', 'customer_id',
            'installment_number', 'due_date',
            'total_amount', 'principal_amount', 'interest_amount',
            'paid_amount', 'paid_date', 'status', 'balance',
            'actual_payment_date', 'days_overdue', 'late_fee_amount', 'late_fee_paid', 'late_fee_waived',
            'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'loan_number', 'customer_name', 'customer_phone', 'customer_address', 'customer_id', 'days_overdue', 'created_at', 'updated_at']

    def get_currency(self, obj):
        return obj.total_amount.currency.code


class LoanPaymentSerializer(SignedFilesModelSerializer):
    """Serializer for LoanPayment model (read-only)"""
    loan_number = serializers.CharField(source='loan.loan_number', read_only=True)
    customer_name = serializers.CharField(source='loan.customer.get_full_name', read_only=True)
    loan_status = serializers.CharField(source='loan.status', read_only=True)

    # Convert UUID fields to strings for frontend compatibility
    loan = serializers.SerializerMethodField()
    schedule = serializers.SerializerMethodField()

    # Convert Money fields to decimal for frontend
    amount = serializers.DecimalField(source='amount.amount', max_digits=14, decimal_places=2, read_only=True)
    principal_paid = serializers.DecimalField(source='principal_paid.amount', max_digits=14, decimal_places=2, read_only=True)
    interest_paid = serializers.DecimalField(source='interest_paid.amount', max_digits=14, decimal_places=2, read_only=True)
    late_fee_paid = serializers.DecimalField(source='late_fee_paid.amount', max_digits=14, decimal_places=2, read_only=True)
    loan_principal_amount = serializers.DecimalField(source='loan.principal_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    loan_outstanding_balance = serializers.DecimalField(source='loan.outstanding_balance.amount', max_digits=14, decimal_places=2, read_only=True)
    loan_total_paid = serializers.DecimalField(source='loan.total_paid.amount', max_digits=14, decimal_places=2, read_only=True)

    # F3b: lista y detalle de pagos.
    customer_id = serializers.SerializerMethodField()
    customer_id_number = serializers.CharField(source='loan.customer.id_number', read_only=True)
    created_by_name = serializers.SerializerMethodField()
    cuotas_label = serializers.SerializerMethodField()
    currency = serializers.SerializerMethodField()

    class Meta:
        model = LoanPayment
        fields = [
            'id', 'payment_number', 'currency', 'loan', 'loan_number', 'customer_name',
            'customer_id', 'customer_id_number',
            'schedule', 'payment_date', 'amount', 'principal_paid',
            'interest_paid', 'late_fee_paid', 'payment_method',
            'reference_number', 'status', 'notes', 'receipt',
            'loan_status', 'loan_principal_amount', 'loan_outstanding_balance', 'loan_total_paid',
            'reversed_at', 'reversed_by', 'reversal_reason',
            'created_by_name', 'cuotas_label',
            'created_at', 'updated_at'
        ]
        read_only_fields = [
            'id', 'payment_number', 'reversed_at', 'reversed_by', 'reversal_reason',
            'created_at', 'updated_at',
        ]

    def get_currency(self, obj):
        return obj.amount.currency.code

    def get_loan(self, obj):
        """Return loan UUID as string"""
        return str(obj.loan.id) if obj.loan else None

    def get_schedule(self, obj):
        """Return schedule UUID as string"""
        return str(obj.schedule.id) if obj.schedule else None

    def get_customer_id(self, obj):
        return str(obj.loan.customer_id) if obj.loan else None

    def get_created_by_name(self, obj):
        user = obj.created_by
        if user is None:
            return None
        return user.get_full_name() or user.email

    def get_cuotas_label(self, obj):
        """«cuota 3» / «cuotas 3–4» / «abono a capital» / «cuotas 3–5 + abono» (ver
        `services.payment_summary.etiqueta_cuotas`). Un pago sin líneas (pendiente o de un
        préstamo sin cronograma) cae a la cuota que tiene asignada, o None."""
        from .services.payment_summary import etiqueta_cuotas

        etiqueta = etiqueta_cuotas(
            [(a.schedule.installment_number, a.kind) for a in obj.allocations.all()]
        )
        if etiqueta is None and obj.schedule is not None:
            return f'cuota {obj.schedule.installment_number}'
        return etiqueta


class LoanPaymentDetailSerializer(LoanPaymentSerializer):
    """Detalle de un pago: además, sus líneas por cuota y su efecto en el préstamo."""

    allocations = serializers.SerializerMethodField()
    efecto = serializers.SerializerMethodField()
    impresiones = serializers.SerializerMethodField()
    comprobante_fiscal = serializers.SerializerMethodField()
    facturable = serializers.SerializerMethodField()

    class Meta(LoanPaymentSerializer.Meta):
        fields = LoanPaymentSerializer.Meta.fields + [
            'allocations', 'efecto', 'impresiones', 'comprobante_fiscal', 'facturable',
        ]

    def get_comprobante_fiscal(self, obj):
        """El e-CF del cobro (`None` si no tiene): e-NCF, estado, código de seguridad, consulta y nota de crédito."""
        from apps.billing.services.cobro_ecf import comprobante_fiscal_de

        try:
            return comprobante_fiscal_de(obj)
        except Exception:  # lo fiscal nunca rompe la lectura del cobro
            logger.exception('No se pudo leer el comprobante fiscal del pago %s', obj.pk)
            return None

    def get_facturable(self, obj):
        """Interés + mora cobrados: lo que un comprobante puede facturar (nunca el capital)."""
        from apps.billing.services.cobro_ecf import montos_facturables

        return f'{sum(montos_facturables(obj).values()):.2f}'

    def get_impresiones(self, obj):
        """Cuántas veces imprimió el cliente el recibo y la última: `{count, ultima: {por, en} | None}`.

        Las impresiones de soporte (superusuario de CrediFlux) no cuentan ni salen aquí."""
        from .printing.impresiones import resumen_de_impresiones

        request = self.context.get('request')
        if request is None or not has_perm(request.user, 'payments.receipt'):
            return None
        resumen = resumen_de_impresiones('recibo', obj.pk)
        ultima = resumen['ultima']
        return {
            'count': resumen['count'],
            'ultima': None if ultima is None else {
                'por': ultima.impreso_por.get_full_name() or ultima.impreso_por.email,
                'en': ultima.impreso_en,
            },
        }

    def _detalle(self, obj):
        from .services.payment_summary import detalle_de_pago

        if not hasattr(obj, '_detalle_f3b'):
            obj._detalle_f3b = detalle_de_pago(obj)
        return obj._detalle_f3b

    def get_allocations(self, obj):
        moneda = obj.amount.currency.code
        return [{**linea, 'currency': moneda} for linea in self._detalle(obj)[0]]

    def get_efecto(self, obj):
        return self._detalle(obj)[1]


FECHA_FUTURA = 'La fecha del pago no puede ser futura.'


def _fecha_de_pago_no_futura(value):
    """Una fecha futura cambiaría qué cuotas cuentan como vencidas: hasta hoy (zona de la financiera)."""
    from django.utils import timezone

    if value and value > timezone.localdate():
        raise serializers.ValidationError(FECHA_FUTURA)
    return value


def _dinero_en_moneda_del_prestamo(loan, valor, initial_data, campo, que):
    """`valor` (Money) en la moneda del préstamo.

    Sin `<campo>_currency` en el cuerpo, el monto toma la del préstamo (nunca la de omisión
    del campo, DOP). Con una moneda explícita distinta de la del préstamo, es un error de `campo`.
    """
    from moneyed import Money

    from apps.tenants.currency import simbolo_moneda

    moneda = loan.principal_amount.currency.code
    enviada = initial_data.get(f'{campo}_currency') if hasattr(initial_data, 'get') else None
    if enviada and str(enviada).upper() != moneda:
        raise serializers.ValidationError({
            campo: f'El préstamo es en {simbolo_moneda(moneda)}; {que} va en esa moneda.'
        })
    return Money(valor.amount, moneda)


class PaymentPreviewSerializer(serializers.Serializer):
    """Cuerpo de la vista previa: préstamo, monto opcional y fecha del pago (hoy por defecto)."""

    loan = serializers.PrimaryKeyRelatedField(queryset=Loan.objects.all())
    amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, required=False, allow_null=True,
        min_value=Decimal('0.01'),
        error_messages={'min_value': 'El monto debe ser mayor que 0.'},
    )
    payment_date = serializers.DateField(required=False, allow_null=True)

    def validate_payment_date(self, value):
        return _fecha_de_pago_no_futura(value)


class LoanPaymentCreateSerializer(SignedFilesModelSerializer):
    """Serializer for creating LoanPayment (write-only)"""

    class Meta:
        model = LoanPayment
        fields = [
            'id', 'payment_number',
            'loan', 'schedule', 'payment_date', 'amount',
            'payment_method', 'reference_number', 'status', 'notes'
        ]
        # El alta responde con `id` y `payment_number` (la pantalla abre el detalle con ellos).
        read_only_fields = ['id', 'payment_number']
        # principal_paid, interest_paid, and late_fee_paid are calculated automatically

    def validate_amount(self, value):
        """Validate that amount is positive"""
        from decimal import Decimal
        if value.amount <= Decimal('0'):
            raise serializers.ValidationError("Payment amount must be greater than 0")
        return value

    def validate_payment_date(self, value):
        return _fecha_de_pago_no_futura(value)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        loan = attrs.get('loan')
        if loan is not None and attrs.get('amount') is not None:
            attrs['amount'] = _dinero_en_moneda_del_prestamo(
                loan, attrs['amount'], self.initial_data, 'amount', 'el pago'
            )
        return attrs

    def create(self, validated_data):
        """
        Reparte el pago según la política de la financiera (`services.payment_allocation`).

        Con cronograma: lo pendiente de cada cuota sale de las líneas de los pagos
        completados; el pago se reparte siempre desde la cuota más vieja (el campo
        `schedule` recibido se ignora y queda la primera cuota tocada) y guarda una
        línea por cuota. Un monto mayor que «saldar» es un 400 en `amount`. Un pago
        `pending` no guarda líneas: se reparte al confirmarlo.

        Sin cronograma: interés de un periodo sobre el capital pendiente y el resto a
        capital, sin líneas.
        """
        from decimal import Decimal

        from django.utils import timezone
        from moneyed import Money

        from apps.billing.services.cobro_ecf import encolar_sin_fallar

        from .services.payment_allocation import (
            MontoExcedido,
            allocate,
            guardar_reparto,
            open_installments,
            politica_del_prestamo,
        )
        from .signals import reconcile_loan_from_payments

        loan = validated_data['loan']
        amount = validated_data['amount']
        currency = amount.currency

        for campo in ('principal_paid', 'interest_paid', 'late_fee_paid'):
            validated_data.pop(campo, None)
        validated_data.setdefault('status', 'completed')
        validated_data.setdefault('payment_date', timezone.localdate())

        if not loan.payment_schedules.exists():
            payment = super().create({**validated_data, **self._sin_cronograma(loan, amount, currency)})
            if payment.status == 'completed':
                encolar_sin_fallar(payment)
            return payment

        politica = politica_del_prestamo(loan, self.context.get('request'))
        cuotas = open_installments(loan, validated_data['payment_date'])
        try:
            reparto = allocate(cuotas, amount.amount, politica, currency.code)
        except MontoExcedido as exc:
            raise serializers.ValidationError({'amount': [str(exc)]})

        def suma(attr):
            return Money(sum((getattr(ln, attr) for ln in reparto.lineas), Decimal('0.00')), currency)

        validated_data['late_fee_paid'] = suma('mora')
        validated_data['interest_paid'] = suma('interes')
        validated_data['principal_paid'] = suma('capital')
        validated_data['schedule_id'] = reparto.lineas[0].schedule_id if reparto.lineas else None
        validated_data.pop('schedule', None)

        payment = LoanPayment(**validated_data)
        # La señal post_save concilia al crear; aquí se concilia después de guardar las líneas.
        payment._conciliar_despues = True
        payment.save()
        if payment.status == 'completed':
            guardar_reparto(payment, reparto)
            reconcile_loan_from_payments(loan)
            encolar_sin_fallar(payment)
        return payment

    @staticmethod
    def _sin_cronograma(loan, amount, currency):
        """Préstamo sin cuotas: interés de un periodo sobre el capital pendiente, resto a capital.

        Nunca sobre `outstanding_balance`: incluye intereses futuros.
        """
        from decimal import Decimal

        from moneyed import Money

        from .amortization import period_rate

        principal_paid = sum(
            (p.principal_paid.amount for p in loan.payments.filter(status='completed')),
            Decimal('0'),
        )
        pending_principal = max(loan.principal_amount.amount - principal_paid, Decimal('0'))
        interest_due = (
            pending_principal * period_rate(loan.interest_rate, loan.payment_frequency)
        ).quantize(Decimal('0.01'))
        interest = min(amount.amount, interest_due)
        return {
            'late_fee_paid': Money(Decimal('0'), currency),
            'interest_paid': Money(interest, currency),
            'principal_paid': Money(amount.amount - interest, currency),
        }


def _loan_is_overdue(loan):
    """Activo y en mora según services/arrears.py (la anotación `_in_arrears` si la hay).
    La misma regla en la lista y en el detalle; no el `Loan.is_overdue` del modelo."""
    from .services.arrears import loan_is_in_arrears
    return loan.status == 'active' and loan_is_in_arrears(loan)


def _primary_contract(loan):
    """Contrato vigente del préstamo: el último sin archivar (precargado en la lista)."""
    if hasattr(loan, '_open_contracts'):
        return loan._open_contracts[0] if loan._open_contracts else None
    if not hasattr(loan, '_primary_contract_cache'):
        loan._primary_contract_cache = (
            loan.contracts.filter(is_archived=False).select_related('template').order_by('-generated_at').first()
        )
    return loan._primary_contract_cache


def _moneda_del_prestamo(obj):
    """Código ISO de la moneda del préstamo (la de su monto principal)."""
    return obj.principal_amount.currency.code


class LoanSerializer(SignedFilesModelSerializer):
    """Full serializer for Loan model"""
    customer_name = serializers.CharField(source='customer.get_full_name', read_only=True)
    customer_details = CustomerListSerializer(source='customer', read_only=True)
    loan_officer = TenantUserField(required=False, allow_null=True)
    loan_officer_name = serializers.CharField(source='loan_officer.get_full_name', read_only=True)
    # El cobrador sólo cambia por POST /api/loans/assign-collector/ (collections.supervise).
    collector = serializers.PrimaryKeyRelatedField(read_only=True)
    collector_name = serializers.SerializerMethodField()
    approved_by_name = serializers.CharField(source='approved_by.get_full_name', read_only=True, allow_null=True)
    rejected_by_name = serializers.CharField(source='rejected_by.get_full_name', read_only=True, allow_null=True)

    currency = serializers.SerializerMethodField()
    # Convert Money fields to decimal for frontend
    principal_amount = serializers.DecimalField(source='principal_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    payment_amount = serializers.DecimalField(source='payment_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    outstanding_balance = serializers.DecimalField(source='outstanding_balance.amount', max_digits=14, decimal_places=2, read_only=True)
    total_paid = serializers.DecimalField(source='total_paid.amount', max_digits=14, decimal_places=2, read_only=True)
    total_interest_paid = serializers.DecimalField(source='total_interest_paid.amount', max_digits=14, decimal_places=2, read_only=True)
    # Mora pendiente de las cuotas (services/arrears.py), no el campo guardado Loan.late_fees.
    late_fees = serializers.SerializerMethodField()
    total_amount = serializers.DecimalField(source='total_amount.amount', max_digits=14, decimal_places=2, read_only=True)
    total_interest = serializers.DecimalField(source='total_interest.amount', max_digits=14, decimal_places=2, read_only=True)

    is_overdue = serializers.SerializerMethodField()
    days_overdue = serializers.SerializerMethodField()
    in_arrears = serializers.SerializerMethodField()
    contract = serializers.SerializerMethodField()
    collaterals = CollateralSerializer(many=True, read_only=True)
    payment_schedules = LoanScheduleSerializer(many=True, read_only=True)
    recent_payments = serializers.SerializerMethodField()
    contract_id = serializers.SerializerMethodField()
    contract_status = serializers.SerializerMethodField()
    contract_is_signed = serializers.SerializerMethodField()

    class Meta:
        model = Loan
        fields = [
            'id', 'loan_number', 'customer', 'customer_name', 'customer_details',
            'loan_type', 'principal_amount', 'currency', 'interest_rate', 'interest_type', 'term_months',
            'payment_frequency', 'payment_amount', 'application_date',
            'approval_date', 'rejection_date', 'disbursement_date', 'first_payment_date',
            'maturity_date', 'status', 'outstanding_balance', 'total_paid',
            'total_interest_paid', 'late_fees', 'loan_officer',
            'loan_officer_name', 'collector', 'collector_name', 'approved_by', 'approved_by_name',
            'rejected_by', 'rejected_by_name', 'approval_notes',
            'purpose', 'notes', 'terms_accepted',
            'contract_document', 'total_amount', 'total_interest', 'is_overdue', 'days_overdue',
            'in_arrears', 'contract_id', 'contract_status', 'contract_is_signed', 'contract',
            'collaterals', 'payment_schedules', 'recent_payments',
            'created_at', 'updated_at'
        ]
        read_only_fields = [
            'id', 'loan_number', 'outstanding_balance', 'total_paid',
            'total_interest_paid', 'created_at', 'updated_at',
            # Estado y aprobación sólo cambian por las acciones approve/reject/disburse.
            *LOAN_LIFECYCLE_FIELDS,
        ]

    # Deudor y términos económicos: lo que el aprobador revisó y el cliente firmó. Si cambian,
    # LoanViewSet.perform_update rehace cuota y contrato.
    TERM_FIELDS = LOAN_TERM_FIELDS
    # Lo que queda congelado con loan_terms_locked: los términos más el documento del contrato.
    LOCKED_FIELDS = LOAN_LOCKED_FIELDS

    def get_collector_name(self, obj):
        collector = obj.collector
        return (collector.get_full_name() or collector.email) if collector else None

    def _ensure_terms_editable(self, attrs):
        """Tras aprobar o firmar el contrato, deudor, términos y documento ya no cambian por PATCH/PUT."""
        changed = [f for f in self.LOCKED_FIELDS if f in attrs and self._differs(f, attrs[f])]
        if not changed:
            return
        if loan_terms_locked(self.instance):
            raise serializers.ValidationError({
                f: 'No se puede modificar después de aprobado el préstamo o firmado el contrato.'
                for f in changed
            })

    def _differs(self, field, value):
        # Un archivo subido siempre es un cambio (FieldFile compara sólo por nombre).
        if isinstance(value, UploadedFile):
            return True
        current = getattr(self.instance, field)
        # null sobre un FileField vacío (se guarda como '') no es un cambio; null sobre un
        # archivo existente sí lo es (borrarlo).
        if value is None and isinstance(current, FieldFile):
            return bool(current)
        return value != current

    def validate(self, attrs):
        if self.instance is not None:
            self._ensure_terms_editable(attrs)
        # Un PATCH/PUT no puede sacar el préstamo de la política del tenant.
        policy_fields = ('customer', 'interest_rate', 'term_months', 'interest_type', 'payment_frequency')
        if self.instance is not None and any(f in attrs for f in policy_fields):
            merged = {
                'interest_rate': attrs.get('interest_rate', self.instance.interest_rate),
                'term_months': attrs.get('term_months', self.instance.term_months),
                # El tope de tasa depende del método y la frecuencia (variable_rd es por cuota).
                'interest_type': attrs.get('interest_type', self.instance.interest_type),
                'payment_frequency': attrs.get('payment_frequency', self.instance.payment_frequency),
            }
            # El tope de préstamos por cliente sólo se revisa si el préstamo cambia de cliente.
            customer = attrs.get('customer')
            if customer is not None and customer.pk == self.instance.customer_id:
                customer = None
            validate_origination(
                merged, customer, self.context.get('request'), instance=self.instance
            )
        return attrs

    def get_days_overdue(self, obj):
        """Días de mora (services/arrears.py): 0 si el préstamo no está en mora."""
        from .services.arrears import loan_arrears_days
        return loan_arrears_days(obj)

    def get_in_arrears(self, obj):
        from .services.arrears import loan_is_in_arrears
        return loan_is_in_arrears(obj)

    def get_currency(self, obj):
        return _moneda_del_prestamo(obj)

    def get_late_fees(self, obj):
        from .services.arrears import loan_pending_late_fees
        return f'{loan_pending_late_fees(obj) or 0:.2f}'

    def get_is_overdue(self, obj):
        return _loan_is_overdue(obj)

    def _get_primary_contract(self, obj):
        return _primary_contract(obj)

    def get_contract(self, obj):
        """Contrato vigente (el último sin archivar) con el estado de sus firmas."""
        contract = self._get_primary_contract(obj)
        if contract is None:
            return None
        return {
            'id': str(contract.id),
            'contract_number': contract.contract_number,
            'status': contract.status,
            'template_name': contract.template.name if contract.template_id else None,
            'generated_at': contract.generated_at,
            'customer_signed_at': contract.customer_signed_at,
            'officer_signed_at': contract.officer_signed_at,
            'witness_name': contract.witness_name or None,
            'witness_signed_at': contract.witness_signed_at,
        }

    def get_recent_payments(self, obj):
        payments = (
            obj.payments.filter(status='completed')
            .select_related('loan__customer', 'schedule', 'created_by')
            .prefetch_related('allocations__schedule')
            .order_by('-payment_date')[:5]
        )
        return LoanPaymentSerializer(payments, many=True).data

    def get_contract_id(self, obj):
        contract = self._get_primary_contract(obj)
        return str(contract.id) if contract else None

    def get_contract_status(self, obj):
        contract = self._get_primary_contract(obj)
        return contract.status if contract else None

    def get_contract_is_signed(self, obj):
        contract = self._get_primary_contract(obj)
        return bool(contract and contract.customer_signed_at)


class LoanListSerializer(SignedFilesModelSerializer):
    """Lightweight serializer for loan list"""
    customer_name = serializers.CharField(source='customer.get_full_name', read_only=True)
    is_overdue = serializers.SerializerMethodField()
    days_overdue = serializers.SerializerMethodField()
    next_payment_date = serializers.SerializerMethodField()
    total_installments = serializers.SerializerMethodField()
    paid_installments = serializers.SerializerMethodField()
    late_fees = serializers.SerializerMethodField()
    contract_id = serializers.SerializerMethodField()
    contract_status = serializers.SerializerMethodField()
    contract_is_signed = serializers.SerializerMethodField()
    loan_officer_name = serializers.SerializerMethodField()
    collector = serializers.PrimaryKeyRelatedField(read_only=True)
    collector_name = serializers.SerializerMethodField()
    in_arrears = serializers.SerializerMethodField()
    customer_id_number = serializers.CharField(source='customer.id_number', read_only=True)
    customer_id_type = serializers.CharField(source='customer.id_type', read_only=True)

    currency = serializers.SerializerMethodField()
    # Use SerializerMethodField to convert Money to decimal
    principal_amount = serializers.SerializerMethodField()
    outstanding_balance = serializers.SerializerMethodField()
    total_paid = serializers.SerializerMethodField()
    payment_amount = serializers.SerializerMethodField()

    class Meta:
        model = Loan
        fields = [
            'id', 'loan_number', 'customer', 'customer_name', 'customer_id_number', 'customer_id_type', 'loan_type',
            'principal_amount', 'currency', 'interest_rate', 'interest_type', 'term_months',
            'payment_frequency', 'payment_amount', 'outstanding_balance', 'total_paid',
            'status', 'disbursement_date', 'first_payment_date', 'maturity_date',
            'next_payment_date', 'is_overdue', 'days_overdue', 'late_fees',
            'contract_id', 'contract_status', 'contract_is_signed',
            'total_installments', 'paid_installments', 'loan_officer_name', 'collector', 'collector_name', 'in_arrears', 'created_at'
        ]

    def get_in_arrears(self, obj):
        """Mora según services/arrears.py (anotada en la lista; si no, una consulta)."""
        from .services.arrears import loan_is_in_arrears
        return loan_is_in_arrears(obj)

    def get_is_overdue(self, obj):
        return _loan_is_overdue(obj)

    def get_loan_officer_name(self, obj):
        officer = obj.loan_officer
        return officer.get_full_name() if officer else None

    def get_collector_name(self, obj):
        collector = obj.collector
        return (collector.get_full_name() or collector.email) if collector else None

    def get_principal_amount(self, obj):
        return float(obj.principal_amount.amount) if obj.principal_amount else 0

    def get_outstanding_balance(self, obj):
        return float(obj.outstanding_balance.amount) if obj.outstanding_balance else 0

    def get_total_paid(self, obj):
        return float(obj.total_paid.amount) if obj.total_paid else 0

    def get_payment_amount(self, obj):
        return float(obj.payment_amount.amount) if obj.payment_amount else 0

    def get_currency(self, obj):
        return _moneda_del_prestamo(obj)

    def get_late_fees(self, obj):
        # Mora pendiente de las cuotas (services/arrears.py), no el campo guardado Loan.late_fees.
        from .services.arrears import loan_pending_late_fees
        return float(loan_pending_late_fees(obj) or 0)

    # En la lista (`LoanViewSet._annotate_list`) vienen anotados; fuera de ella
    # (p. ej. `customers/<id>/loans/`) se calculan para ese préstamo.
    def get_total_installments(self, obj):
        if hasattr(obj, '_total_installments'):
            return obj._total_installments
        return obj.payment_schedules.count()

    def get_paid_installments(self, obj):
        if hasattr(obj, '_paid_installments'):
            return obj._paid_installments
        return obj.payment_schedules.filter(status='paid').count()

    def get_next_payment_date(self, obj):
        """Vencimiento de la próxima cuota sin saldar."""
        if hasattr(obj, '_next_payment_date'):
            return obj._next_payment_date
        next_schedule = obj.payment_schedules.filter(
            status__in=['pending', 'overdue', 'partial']
        ).order_by('due_date').first()

        return next_schedule.due_date if next_schedule else None

    def _get_primary_contract(self, obj):
        return _primary_contract(obj)

    def get_days_overdue(self, obj):
        """Días de mora (services/arrears.py): 0 si el préstamo no está en mora."""
        from .services.arrears import loan_arrears_days
        return loan_arrears_days(obj)

    def get_contract_id(self, obj):
        contract = self._get_primary_contract(obj)
        return str(contract.id) if contract else None

    def get_contract_status(self, obj):
        contract = self._get_primary_contract(obj)
        return contract.status if contract else None

    def get_contract_is_signed(self, obj):
        contract = self._get_primary_contract(obj)
        return bool(contract and contract.customer_signed_at)


class SinPlantillaActiva(APIException):
    """400 con `code` plano (un ValidationError lo envolvería en lista)."""
    status_code = 400
    default_code = 'sin_plantilla'

    @classmethod
    def para_tipo(cls, loan_type):
        tipo = LOAN_TYPE_LABELS_ES.get(loan_type, loan_type)
        return cls({
            'contract_template': [
                f'No hay una plantilla de contrato activa para préstamos de tipo «{tipo}». '
                'Actívala o crea una en Contratos › Plantillas.'
            ],
            'code': 'sin_plantilla',
        })


LOAN_TYPE_LABELS_ES = {
    'personal': 'Personal',
    'auto': 'Automóvil',
    'mortgage': 'Hipotecario',
    'business': 'Empresarial',
    'student': 'Estudiantil',
    'payday': 'Día de Pago',
}


class LoanCreateSerializer(BlankAsNullMixin, SignedFilesModelSerializer):
    """Serializer for creating loans"""

    interest_type = serializers.ChoiceField(
        choices=['flat', 'saldo_insoluto', 'french', 'german', 'fixed', 'variable', 'variable_rd']
    )
    loan_officer = TenantUserField(required=False, allow_null=True)
    contract_template = serializers.PrimaryKeyRelatedField(
        queryset=ContractTemplate.objects.all(), required=False, allow_null=True, write_only=True,
        error_messages={
            'invalid': 'Identificador de plantilla de contrato no válido.',
            'does_not_exist': 'La plantilla de contrato elegida no existe.',
            'incorrect_type': 'Identificador de plantilla de contrato no válido.',
            'null': 'La plantilla de contrato no puede ser nula.',
        },
    )
    special_terms = serializers.CharField(required=False, allow_blank=True, write_only=True)

    class Meta:
        model = Loan
        fields = [
            'id', 'customer', 'loan_type', 'principal_amount', 'interest_rate', 'interest_type',
            'term_months', 'payment_frequency', 'payment_amount',
            'application_date', 'first_payment_date', 'loan_officer',
            'purpose', 'notes', 'contract_template', 'special_terms',
        ]
        read_only_fields = ['id']

    def to_internal_value(self, data):
        # "" en la plantilla equivale a no enviarla (usa la de por defecto del tipo).
        if hasattr(data, 'get') and data.get('contract_template') == '':
            data = data.copy()
            data.pop('contract_template')
        # Un monto sin `*_currency` va en la moneda del préstamo (`principal_amount_currency`,
        # validada contra las admitidas en `validate_origination`) o, sin ella, en la por defecto
        # de la financiera, no en el DOP del modelo (si no, una financiera en US$ sin RD$
        # admitido no podría prestar).
        if hasattr(data, 'get'):
            faltan = [c for c in self.MONEY_FIELDS if c in data and not data.get(f'{c}_currency')]
            if faltan:
                moneda = data.get('principal_amount_currency')
                if not moneda:
                    tenant = get_policy_tenant(self.context.get('request'))
                    moneda = getattr(tenant, 'default_currency', None)
                if moneda:
                    data = data.copy()
                    for campo in faltan:
                        data[f'{campo}_currency'] = moneda
        return super().to_internal_value(data)

    MONEY_FIELDS = ('principal_amount', 'payment_amount')

    def create(self, validated_data):
        # La plantilla y las cláusulas no son campos del préstamo: la vista crea el contrato.
        self.contract_template = validated_data.pop('contract_template', None)
        self.special_terms = validated_data.pop('special_terms', '')
        return super().create(validated_data)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        contract = getattr(instance, '_contract', None)
        if contract is not None:
            data['contract'] = {
                'id': str(contract.id),
                'contract_number': contract.contract_number,
                'status': contract.status,
            }
        return data

    def validate(self, attrs):
        from .utils_contracts import get_default_contract_template

        # For Money fields, compare with Money objects or use .amount attribute
        if attrs['principal_amount'].amount <= 0:
            raise serializers.ValidationError("Principal amount must be greater than 0")

        if attrs['interest_rate'] < 0 or attrs['interest_rate'] > 100:
            raise serializers.ValidationError("Interest rate must be between 0 and 100")

        if attrs['term_months'] < 1:
            raise serializers.ValidationError("Term must be at least 1 month")

        # Todo lo que cuelga del préstamo va en su moneda, la cuota también.
        from apps.tenants.currency import simbolo_moneda

        cuota = attrs.get('payment_amount')
        moneda = attrs['principal_amount'].currency.code
        if cuota is not None and cuota.currency.code != moneda:
            raise serializers.ValidationError({
                'payment_amount': f'El préstamo es en {simbolo_moneda(moneda)}; la cuota va en esa moneda.'
            })

        validate_origination(attrs, attrs.get('customer'), self.context.get('request'))

        chosen = attrs.get('contract_template')
        if chosen is not None:
            tipo = LOAN_TYPE_LABELS_ES.get(attrs['loan_type'], attrs['loan_type'])
            if not chosen.is_active:
                raise serializers.ValidationError({
                    'contract_template': 'La plantilla elegida está inactiva; elige otra o actívala.'
                })
            if chosen.loan_types and attrs['loan_type'] not in chosen.loan_types:
                raise serializers.ValidationError({
                    'contract_template': f'La plantilla elegida no aplica a préstamos de tipo «{tipo}».'
                })
            return attrs

        template = get_default_contract_template(attrs['loan_type'])
        if not template:
            raise SinPlantillaActiva.para_tipo(attrs['loan_type'])

        return attrs


class CollectionReminderSerializer(SignedFilesModelSerializer):
    """Serializer for CollectionReminder model"""
    loan_number = serializers.CharField(source='loan.loan_number', read_only=True)
    customer_name = serializers.CharField(source='customer.get_full_name', read_only=True)
    reminder_type_display = serializers.CharField(source='get_reminder_type_display', read_only=True)
    channel_display = serializers.CharField(source='get_channel_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    sent_by_name = serializers.CharField(source='sent_by.get_full_name', read_only=True, allow_null=True)

    class Meta:
        model = CollectionReminder
        fields = [
            'id', 'loan_schedule', 'loan', 'loan_number', 'customer', 'customer_name',
            'reminder_type', 'reminder_type_display', 'channel', 'channel_display',
            'scheduled_for', 'sent_at', 'status', 'status_display',
            'message_content', 'sent_by', 'sent_by_name', 'error_message',
            'customer_response', 'response_received_at', 'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'sent_at', 'sent_by', 'created_at', 'updated_at']

    def validate_scheduled_for(self, value):
        """Ensure scheduled_for is not in the past"""
        from django.utils import timezone
        if value < timezone.now():
            raise serializers.ValidationError("El recordatorio no puede programarse en el pasado")
        return value


class CollectionReminderCreateSerializer(SignedFilesModelSerializer):
    """Serializer for creating collection reminders"""

    class Meta:
        model = CollectionReminder
        fields = [
            'loan_schedule', 'loan', 'customer', 'reminder_type',
            'channel', 'scheduled_for', 'message_content'
        ]

    def validate(self, attrs):
        """Validate that loan, customer, and schedule are related"""
        loan = attrs.get('loan')
        customer = attrs.get('customer')
        loan_schedule = attrs.get('loan_schedule')

        if loan and customer and loan.customer != customer:
            raise serializers.ValidationError("El cliente no corresponde al préstamo seleccionado")

        if loan_schedule and loan_schedule.loan != loan:
            raise serializers.ValidationError("El cronograma no corresponde al préstamo seleccionado")

        return attrs


class CollectionContactSerializer(SignedFilesModelSerializer):
    """Serializer for CollectionContact model"""
    loan_number = serializers.CharField(source='loan.loan_number', read_only=True)
    customer_name = serializers.CharField(source='customer.get_full_name', read_only=True)
    contact_type_display = serializers.CharField(source='get_contact_type_display', read_only=True)
    outcome_display = serializers.CharField(source='get_outcome_display', read_only=True)
    contacted_by_name = serializers.CharField(source='contacted_by.get_full_name', read_only=True, allow_null=True)
    promise_amount = serializers.DecimalField(source='promise_amount.amount', max_digits=12, decimal_places=2, read_only=True, allow_null=True)
    currency = serializers.SerializerMethodField()

    class Meta:
        model = CollectionContact
        fields = [
            'currency',
            'id', 'loan', 'loan_number', 'customer', 'customer_name',
            'contact_date', 'contact_type', 'contact_type_display',
            'contacted_by', 'contacted_by_name', 'outcome', 'outcome_display',
            'promise_date', 'promise_amount', 'promise_kept',
            'notes', 'next_contact_date', 'requires_escalation',
            'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'contacted_by', 'created_at', 'updated_at']

    def get_currency(self, obj):
        # Sin promesa, la del préstamo (todo lo que cuelga de un préstamo va en su moneda).
        if obj.promise_amount is not None:
            return obj.promise_amount.currency.code
        return _moneda_del_prestamo(obj.loan)


class CollectionContactCreateSerializer(SignedFilesModelSerializer):
    """Serializer for creating collection contacts"""

    class Meta:
        model = CollectionContact
        fields = [
            'loan', 'customer', 'contact_date', 'contact_type',
            'outcome', 'promise_date', 'promise_amount', 'promise_kept',
            'notes', 'next_contact_date', 'requires_escalation'
        ]

    def validate(self, attrs):
        """Validate that customer belongs to the loan"""
        loan = attrs.get('loan')
        customer = attrs.get('customer')

        if loan and customer and loan.customer != customer:
            raise serializers.ValidationError("El cliente no corresponde al préstamo seleccionado")

        # If outcome is promise_to_pay, require promise_date and promise_amount
        outcome = attrs.get('outcome')
        if outcome in ['promise_to_pay', 'payment_plan']:
            if not attrs.get('promise_date'):
                raise serializers.ValidationError("Se requiere fecha de promesa de pago")
            if not attrs.get('promise_amount'):
                raise serializers.ValidationError("Se requiere monto de promesa de pago")

        # La promesa va en la moneda del préstamo.
        if loan is not None and attrs.get('promise_amount') is not None:
            attrs['promise_amount'] = _dinero_en_moneda_del_prestamo(
                loan, attrs['promise_amount'], self.initial_data, 'promise_amount', 'la promesa'
            )

        return attrs

    def create(self, validated_data):
        """Auto-assign contacted_by to current user"""
        # The view will set this via perform_create
        return super().create(validated_data)


# ============================================================================
# CONTRACT SERIALIZERS
# ============================================================================

class ContractTemplateSerializer(SignedFilesModelSerializer):
    """Serializer for ContractTemplate model"""
    created_by_name = serializers.CharField(source='created_by.get_full_name', read_only=True)

    class Meta:
        model = ContractTemplate
        fields = [
            'id', 'name', 'description', 'content', 'is_active', 'is_default',
            'loan_types', 'header_image', 'footer_text', 'includes_signatures',
            'created_by', 'created_by_name', 'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'created_by', 'created_at', 'updated_at']


class ContractTemplateListSerializer(SignedFilesModelSerializer):
    """Lightweight serializer for contract template list"""
    created_by_name = serializers.CharField(source='created_by.get_full_name', read_only=True)

    class Meta:
        model = ContractTemplate
        fields = [
            'id', 'name', 'description', 'is_active', 'is_default',
            'created_by_name', 'created_at', 'updated_at'
        ]
        read_only_fields = fields


class ContractSerializer(SignedFilesModelSerializer):
    """Serializer for Contract model"""
    loan_number = serializers.CharField(source='loan.loan_number', read_only=True)
    customer_name = serializers.CharField(source='loan.customer.get_full_name', read_only=True)
    template_name = serializers.CharField(source='template.name', read_only=True, allow_null=True)
    generated_by_name = serializers.CharField(source='generated_by.get_full_name', read_only=True)

    class Meta:
        model = Contract
        fields = [
            'id', 'contract_number', 'loan', 'loan_number', 'customer_name',
            'template', 'template_name', 'content', 'pdf_file', 'status',
            'customer_signed_at', 'customer_signature', 'officer_signed_at',
            'officer_signature', 'witness_name', 'witness_id', 'witness_signature',
            'witness_signed_at', 'special_terms', 'notes',
            'generated_by', 'generated_by_name', 'generated_at', 'updated_at',
            'is_fully_signed'
        ]
        read_only_fields = [
            'id', 'contract_number', 'generated_by', 'generated_at',
            'updated_at', 'is_fully_signed',
            # Préstamo y plantilla se fijan al crear (ContractCreateSerializer).
            'loan', 'template',
            # Contenido, estado y firmas sólo cambian por las acciones del contrato.
            'content', 'status', 'customer_signed_at', 'customer_signature',
            'officer_signed_at', 'officer_signature', 'witness_signature', 'witness_signed_at',
            # El PDF lo genera el servidor (generate_pdf); nunca se sube por la API.
            'pdf_file',
        ]


class ContractListSerializer(SignedFilesModelSerializer):
    """Lightweight serializer for contract list"""
    loan_number = serializers.CharField(source='loan.loan_number', read_only=True)
    customer_name = serializers.CharField(source='loan.customer.get_full_name', read_only=True)
    template_name = serializers.CharField(source='template.name', read_only=True, allow_null=True)

    class Meta:
        model = Contract
        fields = [
            'id', 'contract_number', 'loan_number', 'customer_name',
            'template_name', 'status', 'is_fully_signed',
            'generated_at', 'updated_at'
        ]
        read_only_fields = fields


class LoanCalculatorInputSerializer(serializers.Serializer):
    """Input serializer for the loan calculator endpoint"""

    principal_amount = serializers.DecimalField(max_digits=14, decimal_places=2)
    interest_rate = serializers.DecimalField(
        max_digits=7, decimal_places=4,
        help_text="Monthly interest rate as a percentage (e.g. 3.5 means 3.5% per month)"
    )
    term = serializers.IntegerField(min_value=1, max_value=600, help_text="Number of payments")
    payment_frequency = serializers.ChoiceField(
        choices=['daily', 'weekly', 'biweekly', 'monthly']
    )
    amortization_method = serializers.ChoiceField(
        choices=['saldo_insoluto', 'french', 'german', 'flat']
    )
    legal_fees = serializers.DecimalField(
        max_digits=14, decimal_places=2, required=False, default=0
    )
    legal_fees_condition = serializers.ChoiceField(
        choices=['financed', 'deducted'], required=False, default='deducted'
    )
    start_date = serializers.DateField()
    currency = serializers.CharField(
        required=False, max_length=3,
        help_text="Moneda de la simulación; por defecto la de la financiera. Debe estar admitida.",
    )

    def validate_currency(self, value):
        from django.db import connection

        from apps.tenants.currency import monedas_admitidas, simbolo_moneda

        codigo = value.strip().upper()
        tenant = connection.tenant
        if codigo not in monedas_admitidas(tenant):
            raise serializers.ValidationError(f"La financiera no presta en {simbolo_moneda(codigo)}.")
        return codigo

    def validate_principal_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("El monto principal debe ser mayor que cero.")
        return value

    def validate_interest_rate(self, value):
        if value < 0:
            raise serializers.ValidationError("La tasa de interés no puede ser negativa.")
        return value

    def validate_legal_fees(self, value):
        if value < 0:
            raise serializers.ValidationError("Los gastos no pueden ser negativos.")
        return value

    def validate(self, attrs):
        # Deducidos del desembolso: con gastos ≥ monto no queda nada que entregar.
        if (
            attrs.get('legal_fees_condition', 'deducted') == 'deducted'
            and attrs.get('legal_fees', 0) >= attrs['principal_amount']
        ):
            raise serializers.ValidationError({
                'legal_fees': ["Los gastos deducidos no pueden ser iguales o mayores que el monto."],
            })
        return attrs


class LoanCalculatorScheduleItemSerializer(serializers.Serializer):
    """A single row in the amortization schedule"""
    installment_number = serializers.IntegerField()
    due_date = serializers.DateField()
    payment = serializers.DecimalField(max_digits=14, decimal_places=2)
    principal = serializers.DecimalField(max_digits=14, decimal_places=2)
    interest = serializers.DecimalField(max_digits=14, decimal_places=2)
    balance = serializers.DecimalField(max_digits=14, decimal_places=2)


class LoanCalculatorResultSerializer(serializers.Serializer):
    """Output serializer for the loan calculator endpoint"""
    payment_amount = serializers.DecimalField(max_digits=14, decimal_places=2)
    total_loan = serializers.DecimalField(max_digits=14, decimal_places=2)
    total_interest = serializers.DecimalField(max_digits=14, decimal_places=2)
    total_disbursed = serializers.DecimalField(max_digits=14, decimal_places=2)
    schedule = LoanCalculatorScheduleItemSerializer(many=True)


class ContractCreateSerializer(SignedFilesModelSerializer):
    """Serializer for creating a new contract"""

    class Meta:
        model = Contract
        fields = ['id', 'contract_number', 'loan', 'template', 'special_terms', 'notes', 'status', 'generated_at']
        read_only_fields = ['id', 'contract_number', 'status', 'generated_at']

    def validate_loan(self, value):
        """Un préstamo con contrato vigente o por firmar no recibe otro (misma regla que el admin)."""
        if loan_has_open_contract(value):
            raise serializers.ValidationError(OPEN_CONTRACT_MESSAGE)
        return value


class GuarantorSerializer(BlankAsNullMixin, SignedFilesModelSerializer):
    """Full serializer for Guarantor CRUD"""
    full_name = serializers.SerializerMethodField()
    # Ingreso: se escribe y se lee como número; "" llega como nulo (BlankAsNullMixin). Al darlo de
    # alta va en la moneda por defecto de la financiera y al editarlo conserva la suya.
    monthly_income = MoneyAmountField(
        max_digits=14, decimal_places=2, min_value=Decimal('0'), coerce_to_string=False,
        allow_null=True, required=False,
    )
    monthly_income_currency = serializers.CharField(read_only=True)
    relationship_display = serializers.CharField(source='get_relationship_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    id_type_display = serializers.CharField(source='get_id_type_display', read_only=True)

    class Meta:
        model = Guarantor
        fields = [
            'id', 'loan',
            'first_name', 'last_name', 'full_name',
            'id_type', 'id_type_display', 'id_number', 'date_of_birth', 'gender',
            'phone', 'alternate_phone', 'email',
            'address', 'city', 'province',
            'employer_name', 'occupation', 'monthly_income', 'monthly_income_currency',
            'relationship', 'relationship_display',
            'id_document', 'proof_of_income',
            'status', 'status_display', 'notes',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate_relationship(self, value):
        aliases = {
            'conyuge': 'spouse',
            'padre_madre': 'parent',
            'hermano_a': 'sibling',
            'amigo_a': 'friend',
            'socio': 'business_partner',
            'compañero_trabajo': 'coworker',
            'companero_trabajo': 'coworker',
            'otro': 'other',
        }
        return aliases.get(value, value)

    def validate_id_type(self, value):
        aliases = {
            'pasaporte': 'passport',
        }
        return aliases.get(value, value)

    def validate(self, attrs):
        errors = {}
        if not attrs.get('phone'):
            errors['phone'] = 'El teléfono del garante es obligatorio.'
        if not attrs.get('address'):
            errors['address'] = 'La dirección del garante es obligatoria.'
        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    def create(self, validated_data):
        # El ingreso se guarda en la moneda por defecto de la financiera (como el valor de las garantías).
        request = self.context.get('request')
        tenant = getattr(request, 'tenant', None) if request else None
        moneda = getattr(tenant, 'default_currency', None)
        if moneda and validated_data.get('monthly_income') is not None:
            from djmoney.money import Money
            validated_data['monthly_income'] = Money(validated_data['monthly_income'], moneda)
        guarantor = super().create(validated_data)
        # Sin silenciar errores: corre dentro de la transacción de la vista y un fallo al
        # rehacer el contrato debe deshacer también la escritura del garante.
        from .utils_contracts import regenerate_latest_loan_contract
        request = self.context.get('request')
        tenant = getattr(request, 'tenant', None) if request else None
        regenerate_latest_loan_contract(guarantor.loan, tenant)
        return guarantor

    def update(self, instance, validated_data):
        guarantor = super().update(instance, validated_data)
        # Sin silenciar errores: corre dentro de la transacción de la vista y un fallo al
        # rehacer el contrato debe deshacer también la escritura del garante.
        from .utils_contracts import regenerate_latest_loan_contract
        request = self.context.get('request')
        tenant = getattr(request, 'tenant', None) if request else None
        regenerate_latest_loan_contract(guarantor.loan, tenant)
        return guarantor

    def get_full_name(self, obj):
        return obj.get_full_name()


class GuarantorListSerializer(SignedFilesModelSerializer):
    """Compact serializer for guarantor list views"""
    full_name = serializers.SerializerMethodField()
    relationship_display = serializers.CharField(source='get_relationship_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)

    class Meta:
        model = Guarantor
        fields = [
            'id', 'loan', 'full_name', 'id_type', 'id_number',
            'phone', 'relationship', 'relationship_display',
            'status', 'status_display', 'created_at',
        ]

    def get_full_name(self, obj):
        return obj.get_full_name()


# === Multi-Contact Serializers ===

from .models_contacts import CustomerPhone, CustomerEmail


class CustomerPhoneSerializer(SignedFilesModelSerializer):
    phone_type_display = serializers.CharField(source='get_phone_type_display', read_only=True)

    class Meta:
        model = CustomerPhone
        fields = [
            'id', 'customer', 'phone', 'phone_type', 'phone_type_display',
            'label', 'is_primary', 'is_whatsapp', 'notes', 'created_at',
        ]
        read_only_fields = ['id', 'created_at']


class CustomerEmailSerializer(SignedFilesModelSerializer):
    email_type_display = serializers.CharField(source='get_email_type_display', read_only=True)

    class Meta:
        model = CustomerEmail
        fields = [
            'id', 'customer', 'email', 'email_type', 'email_type_display',
            'label', 'is_primary', 'notes', 'created_at',
        ]
        read_only_fields = ['id', 'created_at']


# === Referencias del cliente ===

from .models_references import CustomerReference


class CustomerReferenceSerializer(SignedFilesModelSerializer):
    relationship_display = serializers.CharField(source='get_relationship_display', read_only=True)

    class Meta:
        model = CustomerReference
        fields = [
            'id', 'customer', 'full_name', 'phone', 'relationship',
            'relationship_display', 'notes', 'created_at',
        ]
        read_only_fields = ['id', 'created_at']


# === Condonación de mora (F3b-1b) ===

from .models import LateFeeWaiver


def _persona(user):
    return {'id': user.id, 'name': user.get_full_name()} if user else None


class LateFeeWaiverSerializer(serializers.ModelSerializer):
    """Una condonación (lectura): monto en texto con 2 decimales, personas como {id, name}."""
    installment_number = serializers.IntegerField(source='schedule.installment_number', read_only=True)
    amount = serializers.DecimalField(source='amount.amount', max_digits=14, decimal_places=2, read_only=True)
    authorized_by = serializers.SerializerMethodField()
    created_by = serializers.SerializerMethodField()
    voided_by = serializers.SerializerMethodField()
    currency = serializers.SerializerMethodField()

    class Meta:
        model = LateFeeWaiver
        fields = [
            'id', 'loan', 'schedule', 'installment_number', 'amount', 'currency', 'reason', 'authorized_by',
            'created_by', 'created_at', 'voided_at', 'voided_by', 'void_reason',
        ]
        read_only_fields = fields

    def get_currency(self, obj):
        return obj.amount.currency.code

    def get_authorized_by(self, obj):
        return _persona(obj.authorized_by)

    def get_created_by(self, obj):
        return _persona(obj.created_by)

    def get_voided_by(self, obj):
        return _persona(obj.voided_by)


class LateFeeWaiverItemSerializer(serializers.Serializer):
    schedule = serializers.UUIDField(error_messages={
        'required': 'Elige la cuota.', 'invalid': 'Cuota inválida.', 'null': 'Elige la cuota.',
    })
    amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, min_value=Decimal('0.01'),
        error_messages={
            'required': 'Indica el monto.',
            'null': 'Indica el monto.',
            'invalid': 'Monto inválido.',
            'min_value': 'El monto debe ser mayor que cero.',
            'max_decimal_places': 'El monto admite hasta 2 decimales.',
            'max_digits': 'Monto demasiado grande.',
            'max_whole_digits': 'Monto demasiado grande.',
        },
    )


class WaiveLateFeeSerializer(serializers.Serializer):
    """Cuerpo de `POST /api/loans/{id}/waive-late-fee/` (sin la autorización, que va aparte).

    Sin `items` (o vacío) se condona toda la mora pendiente del préstamo. Que cada monto no
    supere la mora pendiente de su cuota lo valida la vista con el préstamo bloqueado.
    """
    items = LateFeeWaiverItemSerializer(many=True, required=False)
    reason = serializers.CharField(error_messages={
        'required': 'Indica el motivo de la condonación.',
        'blank': 'Indica el motivo de la condonación.',
        'null': 'Indica el motivo de la condonación.',
    })
