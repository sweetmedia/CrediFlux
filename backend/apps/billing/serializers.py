"""
DRF Serializers for the Billing app.
"""
import logging

from django.utils import timezone
from rest_framework import serializers

from apps.core.media import SignedFilesModelSerializer
from .services import solo_digitos
from .models import (
    DigitalCertificate, FiscalSequence, Invoice, InvoiceItem, ECFSubmission
)

logger = logging.getLogger(__name__)

# Estados locales en los que la DGII ya no va a cambiar nada.
FINAL_INVOICE_STATUSES = {'accepted', 'conditionally_accepted', 'rejected', 'cancelled'}


class DigitalCertificateSerializer(serializers.ModelSerializer):
    class Meta:
        model = DigitalCertificate
        fields = [
            'id', 'name', 'issuer', 'serial_number',
            'valid_from', 'valid_until', 'is_active',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']


class DigitalCertificateUploadSerializer(SignedFilesModelSerializer):
    """Serializer para subir certificado con password."""
    class Meta:
        model = DigitalCertificate
        fields = [
            'id', 'name', 'certificate_file', 'certificate_password',
            'is_active',
        ]
        extra_kwargs = {
            # Material de clave privada: se sube, nunca se devuelve (ni firmado).
            'certificate_file': {'write_only': True},
            'certificate_password': {'write_only': True},
        }


class FiscalSequenceSerializer(serializers.ModelSerializer):
    available_count = serializers.ReadOnlyField()
    is_exhausted = serializers.ReadOnlyField()
    ecf_type_display = serializers.CharField(source='get_ecf_type_display', read_only=True)

    class Meta:
        model = FiscalSequence
        fields = [
            'id', 'ecf_type', 'ecf_type_display', 'prefix',
            'range_from', 'range_to', 'current_number',
            'expiration_date', 'is_active', 'authorization_number',
            'available_count', 'is_exhausted',
            'created_at', 'updated_at',
        ]
        read_only_fields = [
            'id', 'current_number', 'available_count', 'is_exhausted', 'created_at', 'updated_at',
        ]

    def create(self, validated_data):
        # El contador sólo lo avanza get_next_encf; una secuencia nueva arranca al inicio del rango.
        validated_data['current_number'] = validated_data['range_from']
        return super().create(validated_data)


class InvoiceItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = InvoiceItem
        fields = [
            'id', 'line_number', 'description', 'quantity',
            'unit_price', 'unit_price_currency',
            'discount_amount', 'discount_amount_currency',
            'itbis_rate', 'itbis_amount', 'itbis_amount_currency',
            'total', 'total_currency',
        ]
        read_only_fields = ['id', 'itbis_amount', 'total']


class InvoiceListSerializer(serializers.ModelSerializer):
    """Serializer resumido para listados."""
    ecf_type_display = serializers.CharField(source='get_ecf_type_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    payment_number = serializers.CharField(source='payment.payment_number', read_only=True, default=None)

    class Meta:
        model = Invoice
        fields = [
            'id', 'encf_number', 'ecf_type', 'ecf_type_display',
            'comprador_razon_social', 'comprador_rnc',
            'total', 'total_currency',
            'status', 'status_display', 'origin',
            'payment', 'payment_number',
            'issue_date', 'due_date',
            'dgii_status', 'dgii_submitted_at',
            'created_at',
        ]


class InvoiceDetailSerializer(serializers.ModelSerializer):
    """Serializer completo para detalle."""
    items = InvoiceItemSerializer(many=True, read_only=True)
    ecf_type_display = serializers.CharField(source='get_ecf_type_display', read_only=True)
    status_display = serializers.CharField(source='get_status_display', read_only=True)
    payment_method_display = serializers.CharField(source='get_payment_method_display', read_only=True)
    ecf_provider = serializers.SerializerMethodField(
        help_text='Flujo de emisión de esta factura: "nexconnect" (Emitir en un paso) o el '
                  'proveedor del tenant ("direct" = Generar XML → Firmar → Enviar)'
    )
    is_final = serializers.SerializerMethodField(
        help_text='La DGII ya resolvió la factura (aceptada, condicional, rechazada o anulada)'
    )
    dgii_error_message = serializers.SerializerMethodField()
    credit_notes = serializers.SerializerMethodField(
        help_text='Notas de crédito/débito que referencian esta factura (p. ej. la E34 de anulación)'
    )

    class Meta:
        model = Invoice
        fields = [
            'id', 'encf_number', 'ecf_type', 'ecf_type_display',
            'fiscal_sequence', 'security_code',
            'status', 'status_display', 'origin',
            'ecf_provider', 'is_final', 'dgii_error_message', 'credit_notes',
            # Emisor
            'emisor_rnc', 'emisor_razon_social',
            # Comprador
            'comprador_rnc', 'comprador_razon_social',
            # Vinculación
            'loan', 'payment', 'customer', 'reference_invoice',
            # Fechas
            'issue_date', 'due_date',
            'payment_method', 'payment_method_display',
            # Totales
            'subtotal', 'subtotal_currency',
            'total_itbis', 'total_itbis_currency',
            'total_discount', 'total_discount_currency',
            'total', 'total_currency',
            # DGII
            'dgii_trackid', 'dgii_status', 'dgii_response', 'dgii_submitted_at',
            # XML
            'xml_content', 'signed_xml',
            'certificate',
            # Items
            'items',
            # Meta
            'notes', 'created_at', 'updated_at', 'created_by',
        ]
        read_only_fields = [
            'id', 'encf_number', 'xml_content', 'signed_xml',
            'dgii_trackid', 'dgii_status', 'dgii_response', 'dgii_submitted_at',
            'created_at', 'updated_at', 'created_by',
            # Estado e identidad fiscal: sólo los fija el flujo (generate/sign/submit).
            'status', 'origin', 'fiscal_sequence', 'certificate', 'security_code',
            # El enlace con el cobro se fija al crear (con su validación); no se reasigna después.
            'payment',
            'emisor_rnc', 'emisor_razon_social', 'comprador_rnc', 'comprador_razon_social',
            # Totales: salen de las líneas (Invoice.recalculate_totals).
            'subtotal', 'total_itbis', 'total_discount', 'total',
            'subtotal_currency', 'total_itbis_currency', 'total_discount_currency', 'total_currency',
        ]

    def get_ecf_provider(self, obj):
        from .services.nexconnect.provider import PROVIDER_KEY, nexconnect_invoice_id
        from .services.ecf_provider import current_tenant, tenant_provider_key

        # Una factura ya emitida por NexConnect sigue en ese flujo aunque el tenant cambie.
        if nexconnect_invoice_id(obj):
            return PROVIDER_KEY
        tenant = self.context.get('tenant') or current_tenant()
        return tenant_provider_key(tenant)

    def get_is_final(self, obj):
        return obj.status in FINAL_INVOICE_STATUSES

    def get_dgii_error_message(self, obj):
        data = obj.dgii_response if isinstance(obj.dgii_response, dict) else {}
        return data.get('dgii_error_message') or ''

    def get_credit_notes(self, obj):
        notes = obj.credit_debit_notes.all().order_by('created_at')
        return [
            {
                'id': str(note.id),
                'ecf_type': note.ecf_type,
                'encf_number': note.encf_number or '',
                'status': note.status,
                'status_display': note.get_status_display(),
                'created_at': note.created_at,
            }
            for note in notes
        ]


class InvoiceCreateSerializer(serializers.ModelSerializer):
    """Serializer para crear factura con items."""
    items = InvoiceItemSerializer(many=True)

    class Meta:
        model = Invoice
        fields = [
            'ecf_type', 'customer', 'loan', 'payment',
            'issue_date', 'due_date', 'payment_method',
            'reference_invoice', 'notes', 'items',
        ]

    def validate(self, attrs):
        """Una factura enlazada a un cobro: el cobro debe ser del préstamo y del cliente de la factura."""
        payment = attrs.get('payment')
        if payment is not None:
            from .services.conciliacion import comprobantes_vivos_del_cobro

            # Un cobro tiene un solo comprobante vivo (las notas de crédito acreditan otro y no cuentan).
            if attrs.get('ecf_type') != '34' and comprobantes_vivos_del_cobro(payment).exists():
                raise serializers.ValidationError({'payment': 'El cobro ya tiene un comprobante vivo.'})
            loan = attrs.get('loan')
            if loan is not None and payment.loan_id != loan.id:
                raise serializers.ValidationError({'payment': 'El cobro no pertenece al préstamo indicado.'})
            customer = attrs.get('customer')
            if customer is not None and payment.loan.customer_id != customer.id:
                raise serializers.ValidationError({'payment': 'El cobro no pertenece al cliente indicado.'})
        return attrs

    def create(self, validated_data):
        items_data = validated_data.pop('items')
        invoice = Invoice.objects.create(**validated_data)
        for item_data in items_data:
            InvoiceItem.objects.create(invoice=invoice, **item_data)
        return invoice


class ECFSubmissionSerializer(serializers.ModelSerializer):
    action_display = serializers.CharField(source='get_action_display', read_only=True)
    environment_display = serializers.CharField(source='get_environment_display', read_only=True)

    class Meta:
        model = ECFSubmission
        fields = [
            'id', 'invoice', 'action', 'action_display',
            'environment', 'environment_display',
            'trackid', 'response_status', 'response_body',
            'http_status_code', 'error_message', 'submitted_at',
        ]
        read_only_fields = ['id', 'submitted_at']


def hay_comprobantes_en_cola() -> bool:
    from .models import Invoice

    return Invoice.objects.filter(status='queued').exists()


class ECFProviderConfigSerializer(serializers.Serializer):
    """
    Configuración e-CF del tenant. La API key es de solo escritura: se guarda
    cifrada y nunca se devuelve (solo ``has_api_key``).
    """
    ecf_provider = serializers.ChoiceField(choices=[], required=False)
    dgii_environment = serializers.ChoiceField(choices=[], required=False)
    api_key = serializers.CharField(
        write_only=True, required=False, allow_blank=True, trim_whitespace=True,
        style={'input_type': 'password'},
    )
    clear_api_key = serializers.BooleanField(write_only=True, required=False, default=False)
    ecf_auto_emision = serializers.BooleanField(required=False)
    ecf_modo_emision = serializers.ChoiceField(choices=[], required=False)
    ecf_hora_cierre = serializers.TimeField(required=False)
    ecf_auto_desde = serializers.DateTimeField(read_only=True)

    # Sólo estos tres se ofrecen; dgmax/ef2 siguen en el modelo (se leen, no se eligen).
    OFFERED_PROVIDERS = [
        ('nexconnect', 'NexConnect'),
        ('direct', 'DGII directo'),
        ('none', 'Sin facturación'),
    ]

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        from apps.tenants.models import Tenant
        self.fields['ecf_provider'].choices = self.OFFERED_PROVIDERS
        self.fields['ecf_provider'].error_messages['invalid_choice'] = 'Ese proveedor ya no se ofrece.'
        self.fields['dgii_environment'].choices = Tenant._meta.get_field('dgii_environment').choices
        self.fields['ecf_modo_emision'].choices = Tenant._meta.get_field('ecf_modo_emision').choices

    def validate(self, attrs):
        if attrs.get('api_key') and attrs.get('clear_api_key'):
            raise serializers.ValidationError('Envíe api_key o clear_api_key, no ambos.')
        self._validar_produccion_con_key_de_prueba(attrs)
        self._validar_cambio_de_proveedor_sin_cola(attrs)
        efectivo = attrs.get('ecf_auto_emision', self.instance.ecf_auto_emision)
        if efectivo:
            self._validar_activacion_automatica(attrs, ya_activa=self.instance.ecf_auto_emision)
        return attrs

    def _validar_cambio_de_proveedor_sin_cola(self, attrs):
        """Cambiar de proveedor o quitar la clave con comprobantes en cola → 400 (nadie los enviaría).

        Vale aunque el mismo PATCH apague la emisión automática: la cola ya creada sigue necesitando la clave.
        """
        from .services.ecf_provider import tenant_provider_key

        nuevo = attrs.get('ecf_provider')
        cambia = (nuevo is not None and nuevo != tenant_provider_key(self.instance)) or attrs.get('clear_api_key')
        if cambia and hay_comprobantes_en_cola():
            raise serializers.ValidationError({'ecf_provider': (
                'Hay comprobantes por emitir; espere a que salgan o cancélelos antes de cambiar de proveedor.')})

    def _validar_activacion_automatica(self, attrs, ya_activa=False):
        """Resultado efectivo del PATCH: NexConnect + clave + RNC del tenant, y el RNC del
        emisor de la clave (si NexConnect lo devuelve) debe coincidir con el del tenant."""
        from apps.core.crypto import SecretDecryptionError
        from .services.ecf_provider import tenant_provider_key
        from .services.nexconnect.client import NexConnectClient, NexConnectError
        from .services.nexconnect.credentials import (
            NexConnectCredentials, NexConnectCredentialsError, credentials_for_tenant,
        )

        def error(mensaje):
            if ya_activa:
                mensaje += ' Desactive primero la «emisión automática».'
            return serializers.ValidationError({'ecf_auto_emision': mensaje})

        tenant = self.instance
        provider = attrs.get('ecf_provider') or tenant_provider_key(tenant)
        if provider != 'nexconnect':
            raise error('La emisión automática sólo está disponible con NexConnect.')
        try:
            if attrs.get('clear_api_key'):
                raise NexConnectCredentialsError('sin clave')
            credentials = (NexConnectCredentials(api_key=attrs['api_key'])
                           if attrs.get('api_key') else credentials_for_tenant(tenant))
        except (NexConnectCredentialsError, SecretDecryptionError):
            raise error('Configure la API key de NexConnect antes de activar la emisión automática.')
        rnc_tenant = solo_digitos(tenant.tax_id)
        if not rnc_tenant:
            raise error('Registre el RNC de la empresa antes de activar la emisión automática.')
        if ya_activa and not attrs.get('api_key') and not attrs.get('ecf_provider'):
            return  # ya estaba verificada y ni el proveedor ni la clave cambian
        try:
            datos = NexConnectClient(credentials).me()
            if not isinstance(datos, dict):
                raise ValueError(f'respuesta de /v1/me que no es un objeto: {type(datos).__name__}')
            rnc_emisor = solo_digitos(datos.get('rnc'))
        except (NexConnectError, ValueError) as e:
            # Texto corto para la UI; el detalle crudo (`HTTPSConnectionPool(...)`) solo al log.
            logger.warning('No se pudo verificar la API key de NexConnect del tenant %s: %s', tenant.schema_name, e)
            codigo = getattr(e, 'status_code', None)
            if isinstance(e, NexConnectError) and codigo is None:
                raise error('No se pudo conectar con NexConnect para verificar la API key; intente de nuevo.')
            if codigo in (401, 403):
                raise error('NexConnect no aceptó la API key: revísela.')
            raise error('NexConnect no pudo verificar la API key en este momento; intente de nuevo.')
        if rnc_emisor and rnc_emisor != rnc_tenant:
            raise error(f'El RNC del emisor de la clave ({rnc_emisor}) no coincide con el RNC '
                        f'de la empresa ({rnc_tenant}).')

    def _validar_produccion_con_key_de_prueba(self, attrs):
        """Resultado efectivo del PATCH: producción + NexConnect + key de prueba → 400."""
        from apps.core.crypto import SecretDecryptionError
        from .services.ecf_provider import tenant_provider_key
        from .services.nexconnect.credentials import NexConnectCredentialsError, credentials_for_tenant

        tenant = self.instance
        provider = attrs.get('ecf_provider') or tenant_provider_key(tenant)
        environment = attrs.get('dgii_environment') or tenant.dgii_environment or 'testecf'
        if provider != 'nexconnect' or environment != 'ecf' or attrs.get('clear_api_key'):
            return
        if attrs.get('api_key'):
            is_test = attrs['api_key'].startswith('nxc_test_')
        else:
            try:
                is_test = credentials_for_tenant(tenant).is_test_key
            except (NexConnectCredentialsError, SecretDecryptionError):
                return
        if is_test:
            raise serializers.ValidationError({'api_key': 'En producción hace falta una key nxc_live_.'})

    def validate_api_key(self, value):
        if value and not value.startswith('nxc_'):
            raise serializers.ValidationError('La API key de NexConnect empieza por nxc_')
        return value

    def update(self, tenant, validated_data):
        from .services.nexconnect.credentials import set_tenant_api_key

        update_fields = []
        for field in ('ecf_provider', 'dgii_environment'):
            if field in validated_data:
                setattr(tenant, field, validated_data[field])
                update_fields.append(field)
        for field in ('ecf_modo_emision', 'ecf_hora_cierre'):
            if field in validated_data:
                setattr(tenant, field, validated_data[field])
                update_fields.append(field)
        if 'ecf_auto_emision' in validated_data:
            activar = validated_data['ecf_auto_emision']
            if activar and not tenant.ecf_auto_emision:
                tenant.ecf_auto_desde = timezone.now()
                update_fields.append('ecf_auto_desde')
            tenant.ecf_auto_emision = activar
            update_fields.append('ecf_auto_emision')
        if validated_data.get('api_key'):
            set_tenant_api_key(tenant, validated_data['api_key'], save=False)
            update_fields.append('ecf_provider_api_key')
        elif validated_data.get('clear_api_key'):
            tenant.ecf_provider_api_key = None
            update_fields.append('ecf_provider_api_key')
        if update_fields:
            tenant.save(update_fields=update_fields)
        return tenant

    def to_representation(self, tenant):
        from apps.tenants.models import Tenant
        from apps.core.crypto import SecretDecryptionError
        from .services.ecf_provider import tenant_provider_key
        from .services.nexconnect.credentials import (
            NexConnectCredentialsError, credentials_for_tenant,
        )

        try:
            is_test_key = credentials_for_tenant(tenant).is_test_key
        except (NexConnectCredentialsError, SecretDecryptionError):
            is_test_key = None  # sin key, formato no nxc_ o no descifrable

        def choices(field):
            return [{'value': v, 'label': l} for v, l in Tenant._meta.get_field(field).choices]

        try:
            key = credentials_for_tenant(tenant).api_key
            # Prefijo (nxc_live_/nxc_test_) + últimos 4; nunca la key completa.
            prefix = 'nxc_test_' if key.startswith('nxc_test_') else 'nxc_live_' \
                if key.startswith('nxc_live_') else key[:4]
            api_key_hint = f'{prefix}••••{key[-4:]}'
        except (NexConnectCredentialsError, SecretDecryptionError):
            api_key_hint = None

        return {
            'ecf_provider': tenant_provider_key(tenant),
            'dgii_environment': tenant.dgii_environment or 'testecf',
            'has_api_key': bool(tenant.ecf_provider_api_key),
            'api_key_hint': api_key_hint,
            'is_test_key': is_test_key,
            'ecf_auto_emision': tenant.ecf_auto_emision,
            'ecf_modo_emision': tenant.ecf_modo_emision,
            'ecf_hora_cierre': tenant.ecf_hora_cierre.strftime('%H:%M:%S'),
            'ecf_auto_desde': tenant.ecf_auto_desde.isoformat() if tenant.ecf_auto_desde else None,
            'webhook_registered': bool(getattr(tenant, 'nexconnect_webhook_id', '')),
            'ecf_provider_choices': [
                {'value': v, 'label': l} for v, l in self.OFFERED_PROVIDERS
            ],
            'dgii_environment_choices': choices('dgii_environment'),
        }


# --- Pendientes de e-CF por cobro (API de la vista de pendientes) -------------------------------------

def pendiente_de_factura(invoice) -> dict:
    """Fila de la vista de pendientes: un comprobante en cola, con problemas o rechazado."""
    payment, loan, customer = invoice.payment, invoice.loan, invoice.customer
    return {
        'id': str(invoice.id),
        'encf_number': invoice.encf_number,
        'ecf_type': invoice.ecf_type,
        'origin': invoice.origin,
        'status': invoice.status,
        'total': str(invoice.total.amount),
        'total_currency': invoice.total.currency.code,
        'emit_attempts': invoice.emit_attempts,
        'next_attempt_at': invoice.next_attempt_at,
        'last_error': invoice.last_error,
        'payment': {'id': str(payment.id), 'payment_number': payment.payment_number} if payment else None,
        'loan': {'id': str(loan.id), 'numero': loan.loan_number} if loan else None,
        'customer': {'id': str(customer.id), 'nombre': customer.get_full_name()} if customer else None,
    }


def pendiente_de_cobro(payment) -> dict:
    """Fila de la vista de pendientes: un cobro completado que debería tener comprobante y no lo tiene."""
    from .services.cobro_ecf import MONEDA_FACTURABLE, montos_facturables

    from .services.conciliacion import SIN_EMITIR, comprobantes_vivos_del_cobro

    moneda = payment.amount.currency.code
    # Factura a mano enlazada que aún no salió: no cubre el cobro, pero tampoco se puede crear otra.
    borrador = (comprobantes_vivos_del_cobro(payment).exclude(origin='cobro')
                .filter(status__in=SIN_EMITIR).order_by('-created_at').values_list('id', flat=True).first())
    return {
        'id': str(payment.id),
        'payment_number': payment.payment_number,
        'payment_date': payment.payment_date,
        'facturable': str(sum(montos_facturables(payment).values())),
        'moneda': moneda,
        'motivo': 'otra_moneda' if moneda != MONEDA_FACTURABLE else 'sin_comprobante',
        'borrador': str(borrador) if borrador else None,
    }
