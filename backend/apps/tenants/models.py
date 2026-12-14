"""
Tenant models for multi-tenant architecture
"""
from contextlib import contextmanager
from contextvars import ContextVar

from django.db import models
from django.db.models.signals import pre_delete
from django.dispatch import receiver
from django_tenants.models import TenantMixin, DomainMixin
from django_tenants.utils import get_public_schema_name
from djmoney.models.fields import MoneyField
from decimal import Decimal
from zoneinfo import available_timezones

from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator

from apps.core.storage import tenant_upload_to

DEFAULT_TENANT_TIMEZONE = 'America/New_York'


def validate_timezone(value):
    """Zona horaria IANA válida (p. ej. America/Santo_Domingo)."""
    if value not in available_timezones():
        raise ValidationError(f'Zona horaria desconocida: {value}')


# pks de los tenants que se están borrando en este contexto (hilo/request); None = ningún
# borrado en curso. Sólo existe dentro de `tenant_deletion()`, que lo descarta al salir aunque
# el borrado falle: una marca colgada haría que la auditoría de un tenant vivo saliera sin tenant.
_tenants_being_deleted = ContextVar('tenants_being_deleted', default=None)


@contextmanager
def tenant_deletion(pks=()):
    """Ámbito de un borrado de tenants (`Tenant.delete()` y `Tenant.objects....delete()`).

    Los pks se anotan al abrir el ámbito, antes de que el Collector envíe los pre_delete de la
    cascada (que van antes que el del propio Tenant). Mientras dura, la auditoría escribe las
    filas de esos tenants (el propio Tenant y su cascada) como filas de plataforma
    (`tenant=None`): una fila nueva apuntando al tenant borrado rompería la FK diferida en el
    COMMIT y desharía todo el borrado. Anidado, añade los pks al ámbito exterior.
    """
    current = _tenants_being_deleted.get()
    if current is not None:
        current.update(pks)
        yield
        return
    marked = set(pks)
    token = _tenants_being_deleted.set(marked)
    try:
        yield
    finally:
        # Vaciar el conjunto: un contexto copiado dentro del ámbito (tarea asyncio,
        # copy_context().run) comparte esta referencia y no debe seguir viendo los pks.
        marked.clear()
        _tenants_being_deleted.reset(token)


def is_tenant_being_deleted(tenant_id):
    """True si `tenant_id` se está borrando dentro del `tenant_deletion()` en curso."""
    pks = _tenants_being_deleted.get()
    return bool(pks) and tenant_id in pks


def default_modules():
    return ['loans']


class TenantQuerySet(models.QuerySet):
    def delete(self):
        """Borrado masivo (admin, comandos) dentro del ámbito de borrado de tenants."""
        # pks evaluados una vez, antes del Collector (que vuelve a leer la consulta)
        with tenant_deletion(self.values_list('pk', flat=True)):
            return super().delete()

    # Como QuerySet.delete: no se copia al manager (`Tenant.objects.delete()` no existe)
    delete.alters_data = True
    delete.queryset_only = True

    def provisioned(self):
        """Tenants con schema propio: sin el público ni los registros pendientes.

        Un tenant pendiente no tiene schema: `schema_context` con su nombre dejaría el
        search_path en el schema público y las lecturas/escrituras caerían en sus tablas.
        Todo bucle sobre tenants que entra en su schema debe partir de aquí.
        """
        return self.filter(provisioning_pending=False).exclude(schema_name=get_public_schema_name())


class Tenant(TenantMixin):
    """
    Tenant model representing a company/organization using the platform.
    Each tenant has its own isolated database schema.
    """
    MODULE_CODES = ('loans', 'constructora')

    name = models.CharField(max_length=100, unique=True)
    created_on = models.DateTimeField(auto_now_add=True)
    updated_on = models.DateTimeField(auto_now=True)

    # Business information
    business_name = models.CharField(max_length=255)
    tax_id = models.CharField(max_length=50, blank=True, null=True)
    email = models.EmailField()
    phone = models.CharField(max_length=20, blank=True, null=True)

    # Address
    address = models.TextField(blank=True, null=True)
    city = models.CharField(max_length=100, blank=True, null=True)
    state = models.CharField(max_length=100, blank=True, null=True)
    country = models.CharField(max_length=100, blank=True, null=True)
    postal_code = models.CharField(max_length=20, blank=True, null=True)

    # Settings
    is_active = models.BooleanField(default=True)
    require_2fa = models.BooleanField(
        default=True,
        help_text='Dueño y administradores deben activar la 2FA. Sólo el admin de la plataforma '
                  'lo apaga (p. ej. la financiera demo); sin 2FA nadie puede autorizar un reverso.',
    )
    modules = models.JSONField(
        default=default_modules,
        blank=True,
        help_text='Módulos activos de la financiera (loans, constructora). Sólo los cambia el '
                  'admin de la plataforma.',
    )
    provisioning_pending = models.BooleanField(
        default=False,
        help_text='Registro de autoservicio recibido por encima del tope diario: sin schema '
                  'hasta que un superusuario lo aprovisione',
    )
    pending_since = models.DateTimeField(
        null=True,
        blank=True,
        help_text='Momento en que el registro quedó pendiente de aprovisionamiento',
    )
    registration_network = models.CharField(
        max_length=64,
        blank=True,
        default='',
        help_text='Red del registro de autoservicio (IPv4 o IPv6 /48): presupuesto diario de '
                  'altas y pendientes por red',
    )
    max_users = models.IntegerField(default=10)
    subscription_plan = models.CharField(
        max_length=50,
        choices=[
            ('basic', 'Basic'),
            ('professional', 'Professional'),
            ('enterprise', 'Enterprise'),
        ],
        default='basic'
    )

    # Logo and branding
    logo = models.ImageField(upload_to=tenant_upload_to('tenant_logos', schema='public'), max_length=255, blank=True, null=True)
    primary_color = models.CharField(max_length=7, default='#163300')

    # Zona horaria de la financiera: define "hoy" (fechas por defecto, días de
    # atraso, recordatorios) y la hora local a la que corren las tareas diarias.
    timezone = models.CharField(
        max_length=64,
        default=DEFAULT_TENANT_TIMEZONE,
        validators=[validate_timezone],
        help_text='Zona horaria IANA (ej: America/New_York, America/Santo_Domingo)'
    )

    # ============================================================
    # LATE FEE CONFIGURATION (Configuración de Mora)
    # ============================================================
    late_fee_type = models.CharField(
        max_length=20,
        choices=[
            ('percentage', 'Porcentaje del Saldo'),
            ('fixed', 'Monto Fijo'),
            ('none', 'Sin Mora'),
        ],
        default='percentage',
        help_text='Tipo de cargo por mora'
    )

    late_fee_percentage = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('5.00'),
        help_text='Porcentaje de mora (ej: 5.00 = 5% del saldo vencido)'
    )

    late_fee_fixed_amount = MoneyField(
        max_digits=10,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('0.00'),
        help_text='Monto fijo de mora'
    )

    late_fee_frequency = models.CharField(
        max_length=20,
        choices=[
            ('daily', 'Por Día'),
            ('monthly', 'Por Mes'),
            ('one_time', 'Único al Vencer'),
        ],
        default='monthly',
        help_text='Frecuencia de aplicación de mora'
    )

    grace_period_days = models.IntegerField(
        default=0,
        help_text='Días de gracia antes de aplicar mora (ej: 3 días)'
    )

    # ============================================================
    # NOTIFICATION CONFIGURATION (Configuración de Notificaciones)
    # ============================================================
    enable_email_reminders = models.BooleanField(
        default=True,
        help_text='Enviar recordatorios por email'
    )

    enable_sms_reminders = models.BooleanField(
        default=False,
        help_text='Enviar recordatorios por SMS (requiere configuración de API)'
    )

    enable_whatsapp_reminders = models.BooleanField(
        default=True,
        help_text='Enviar recordatorios por WhatsApp (requiere configuración de API)'
    )

    reminder_days_before = models.IntegerField(
        default=3,
        help_text='Días antes del vencimiento para enviar recordatorio'
    )

    # ============================================================
    # e-CF / DGII CONFIGURATION (Facturación Electrónica)
    # ============================================================
    ecf_provider = models.CharField(
        max_length=20,
        choices=[
            ('nexconnect', 'NexConnect (PSFE)'),
            ('none', 'Sin facturación electrónica'),
            ('direct', 'DGII Directo (certificado propio)'),
            ('dgmax', 'DGMax.do (PSFE)'),
            ('ef2', 'EF2.do (PSFE)'),
        ],
        default='nexconnect',
        help_text='Proveedor de facturación electrónica'
    )
    dgii_environment = models.CharField(
        max_length=20,
        choices=[
            ('testecf', 'Pre-Certificación (Pruebas)'),
            ('certecf', 'Certificación'),
            ('ecf', 'Producción'),
        ],
        default='testecf',
        help_text='Ambiente DGII para e-CF'
    )
    ecf_provider_api_key = models.CharField(
        max_length=255, blank=True, null=True,
        help_text='API Key del proveedor PSFE. NexConnect: key de emisor nxc_…, guardada cifrada'
    )
    ecf_provider_api_secret = models.CharField(
        max_length=255, blank=True, null=True,
        help_text='API Secret del proveedor PSFE (DGMax/EF2)'
    )
    nexconnect_webhook_id = models.CharField(
        max_length=64, blank=True, default='',
        help_text='Id del webhook registrado en NexConnect (POST /v1/webhooks/)'
    )
    nexconnect_webhook_secret = models.CharField(
        max_length=255, blank=True, default='',
        help_text='Secret HMAC del webhook de NexConnect, guardado cifrado'
    )

    # Email configuration
    notification_email_from = models.EmailField(
        blank=True,
        null=True,
        help_text='Email desde donde se envían notificaciones (opcional)'
    )

    # ============================================================
    # AI ASSISTANT CONFIGURATION (Asistente de Inteligencia Artificial)
    # ============================================================
    enable_ai_assistant = models.BooleanField(
        default=True,
        help_text='Habilitar el asistente AI para este tenant'
    )
    ai_provider = models.CharField(
        max_length=30,
        choices=[
            ('global', 'Usar configuración global de la plataforma'),
            ('groq', 'Groq (LLaMA)'),
            ('gemini', 'Google Gemini'),
            ('openai', 'OpenAI (GPT)'),
            ('anthropic', 'Anthropic (Claude)'),
            ('custom', 'Proveedor personalizado'),
        ],
        default='global',
        help_text='Proveedor de AI. "Global" usa la API key de la plataforma.'
    )
    ai_model = models.CharField(
        max_length=100,
        blank=True,
        null=True,
        help_text='Modelo AI específico (ej: groq/llama-3.3-70b-versatile). Vacío = usa el default del proveedor.'
    )
    ai_api_key = models.CharField(
        max_length=500,
        blank=True,
        null=True,
        help_text='API Key propia del tenant para AI. Si vacío, usa la key global.'
    )

    # ============================================================
    # WHATSAPP API CONFIGURATION (Configuración de WhatsApp Cloud API)
    # ============================================================
    whatsapp_phone_id = models.CharField(
        max_length=100,
        blank=True,
        null=True,
        unique=True,
        help_text='WhatsApp Phone Number ID from Meta Business (único entre tenants; vacío se guarda como NULL)'
    )

    whatsapp_token = models.CharField(
        max_length=500,
        blank=True,
        null=True,
        help_text='WhatsApp Access Token from Meta Business (encriptado)'
    )

    whatsapp_business_account_id = models.CharField(
        max_length=100,
        blank=True,
        null=True,
        help_text='WhatsApp Business Account ID'
    )

    whatsapp_verify_token = models.CharField(
        max_length=100,
        blank=True,
        null=True,
        help_text='Webhook Verify Token (para validar webhooks)'
    )

    whatsapp_app_secret = models.CharField(
        max_length=100,
        blank=True,
        null=True,
        help_text='App Secret de Meta para validar firmas de webhook (HMAC-SHA256)'
    )

    # ============================================================
    # SMTP/IMAP EMAIL CONFIGURATION (Configuración de Email)
    # ============================================================
    smtp_host = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Servidor SMTP para envío de correos (ej: smtp.gmail.com)'
    )

    smtp_port = models.IntegerField(
        default=587,
        blank=True,
        null=True,
        help_text='Puerto SMTP (587 para TLS, 465 para SSL)'
    )

    smtp_username = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Usuario para autenticación SMTP'
    )

    smtp_password = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Contraseña SMTP (se almacena encriptada)'
    )

    smtp_use_tls = models.BooleanField(
        default=True,
        help_text='Usar TLS para conexión SMTP'
    )

    smtp_use_ssl = models.BooleanField(
        default=False,
        help_text='Usar SSL para conexión SMTP (alternativa a TLS)'
    )

    imap_host = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Servidor IMAP para recepción de correos (ej: imap.gmail.com)'
    )

    imap_port = models.IntegerField(
        default=993,
        blank=True,
        null=True,
        help_text='Puerto IMAP (993 para SSL, 143 para no SSL)'
    )

    imap_username = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Usuario para autenticación IMAP (puede ser el mismo que SMTP)'
    )

    imap_password = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Contraseña IMAP (se almacena encriptada)'
    )

    imap_use_ssl = models.BooleanField(
        default=True,
        help_text='Usar SSL para conexión IMAP'
    )

    # ============================================================
    # PAYMENT GATEWAY CONFIGURATION (Pasarelas de Pago)
    # ============================================================
    enable_stripe = models.BooleanField(
        default=False,
        help_text='Habilitar pagos con Stripe (principalmente USA)'
    )

    stripe_public_key = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Stripe Publishable Key'
    )

    stripe_secret_key = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='Stripe Secret Key (encriptada)'
    )

    enable_paypal = models.BooleanField(
        default=False,
        help_text='Habilitar pagos con PayPal (principalmente USA)'
    )

    paypal_client_id = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='PayPal Client ID'
    )

    paypal_client_secret = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        help_text='PayPal Client Secret (encriptada)'
    )

    paypal_mode = models.CharField(
        max_length=20,
        choices=[
            ('sandbox', 'Sandbox (Pruebas)'),
            ('live', 'Live (Producción)'),
        ],
        default='sandbox',
        help_text='Modo de operación de PayPal'
    )

    # ============================================================
    # AUTOMATED REPORTS (Reportes Automáticos)
    # ============================================================
    enable_automated_reports = models.BooleanField(
        default=False,
        help_text='Enviar reportes automáticos por email'
    )

    report_recipients = models.TextField(
        blank=True,
        null=True,
        help_text='Emails para recibir reportes (separados por coma)'
    )

    report_frequency = models.CharField(
        max_length=20,
        choices=[
            ('daily', 'Diario'),
            ('weekly', 'Semanal'),
            ('monthly', 'Mensual'),
        ],
        default='weekly',
        help_text='Frecuencia de envío de reportes'
    )

    # ============================================================
    # LOAN CONFIGURATION (Configuración de Préstamos)
    # ============================================================

    # Interest Rates (Tasas de Interés)
    default_interest_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('5.00'),
        help_text='Tasa de interés predeterminada, % mensual (ej: 5.00 = 5% mensual)'
    )

    min_interest_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=None,
        null=True,
        blank=True,
        help_text='Tasa mínima permitida, % mensual. Vacío = sin mínimo'
    )

    max_interest_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=None,
        null=True,
        blank=True,
        help_text='Tasa máxima permitida, % mensual. Vacío = sin tope'
    )

    # Loan Amounts (Montos de Préstamo)
    min_loan_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('100.00'),
        help_text='Monto mínimo de préstamo'
    )

    max_loan_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=None,
        null=True,
        blank=True,
        help_text='Monto máximo de préstamo. Vacío = sin tope'
    )

    # Loan Terms (Plazos de Préstamo)
    default_loan_term_months = models.IntegerField(
        default=12,
        help_text='Plazo predeterminado del préstamo en meses'
    )

    min_loan_term_months = models.IntegerField(
        default=1,
        help_text='Plazo mínimo del préstamo en meses'
    )

    max_loan_term_months = models.IntegerField(
        default=60,
        help_text='Plazo máximo del préstamo en meses (5 años)'
    )

    # Payment Frequency (Frecuencia de Pago)
    default_payment_frequency = models.CharField(
        max_length=20,
        choices=[
            ('daily', 'Diario'),
            ('weekly', 'Semanal'),
            ('biweekly', 'Quincenal'),
            ('monthly', 'Mensual'),
        ],
        default='monthly',
        help_text='Frecuencia de pago predeterminada'
    )

    # Loan Type (Tipo de Préstamo)
    default_loan_type = models.CharField(
        max_length=20,
        choices=[
            ('personal', 'Personal'),
            ('business', 'Empresarial'),
            ('mortgage', 'Hipotecario'),
            ('auto', 'Vehicular'),
            ('student', 'Estudiantil'),
        ],
        default='personal',
        help_text='Tipo de préstamo predeterminado'
    )

    # Collateral Requirements (Requisitos de Garantía)
    require_collateral_default = models.BooleanField(
        default=False,
        help_text='Requerir colateral/garantía por defecto'
    )

    collateral_required_above = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('10000.00'),
        null=True,
        blank=True,
        help_text='Requerir colateral para préstamos mayores a este monto'
    )

    # Auto-Approval (Auto-aprobación)
    enable_auto_approval = models.BooleanField(
        default=False,
        help_text='Permitir auto-aprobación de préstamos bajo cierto monto'
    )

    auto_approval_max_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('1000.00'),
        null=True,
        blank=True,
        help_text='Monto máximo para auto-aprobación automática'
    )

    # Default Grace Period (Período de Gracia Predeterminado)
    default_grace_period_days = models.IntegerField(
        default=0,
        help_text='Días de gracia predeterminados antes del primer pago'
    )

    # Política de reparto de pagos (Configuración › Préstamos)
    CONCEPT_ORDER_CHOICES = [
        ('late_fee,interest,principal', 'Mora, interés, capital'),
        ('late_fee,principal,interest', 'Mora, capital, interés'),
        ('interest,late_fee,principal', 'Interés, mora, capital'),
        ('interest,principal,late_fee', 'Interés, capital, mora'),
        ('principal,late_fee,interest', 'Capital, mora, interés'),
        ('principal,interest,late_fee', 'Capital, interés, mora'),
    ]
    ALLOCATION_MODE_CHOICES = [
        ('por_cuota', 'Cuota por cuota'),
        ('por_concepto', 'Por concepto'),
    ]
    EXCESS_MODE_CHOICES = [
        ('abono_ultimas', 'Abono a capital: reduce las últimas cuotas'),
        ('adelantar_cuotas', 'Adelantar las cuotas siguientes'),
    ]
    payment_concept_order = models.CharField(
        max_length=40, choices=CONCEPT_ORDER_CHOICES,
        default='late_fee,interest,principal',
        help_text='Orden en que un pago cubre mora, interés y capital',
    )
    payment_allocation_mode = models.CharField(
        max_length=20, choices=ALLOCATION_MODE_CHOICES, default='por_cuota',
        help_text='Completar cada cuota antes de la siguiente, o un concepto a la vez',
    )
    payment_excess_mode = models.CharField(
        max_length=20, choices=EXCESS_MODE_CHOICES, default='abono_ultimas',
        help_text='Qué hacer con lo que sobra después de cubrir las cuotas a cubrir',
    )
    # Cláusula SEXTO del pagaré: indemnización mínima al saldar antes del plazo.
    early_payoff_min_installments = models.PositiveSmallIntegerField(
        'Cuotas mínimas al saldar antes del plazo',
        default=6,
        validators=[MaxValueValidator(60)],
        help_text=(
            'Al saldar antes del plazo, las primeras N cuotas pendientes se cobran completas, '
            'con su interés (0 = sólo el capital de las restantes).'
        ),
    )

    # Disbursement Settings (Configuración de Desembolso)
    require_disbursement_approval = models.BooleanField(
        default=True,
        help_text='Requiere aprobación adicional para desembolsar fondos'
    )

    allow_partial_disbursement = models.BooleanField(
        default=False,
        help_text='Permitir desembolsos parciales del préstamo'
    )

    # ============================================================
    # ENABLED LOAN TYPES (Tipos de Préstamo Habilitados)
    # ============================================================
    enabled_loan_types = models.JSONField(
        default=list,
        blank=True,
        help_text='Lista de tipos de préstamo habilitados (ej: ["personal", "business", "auto"])'
    )

    # ============================================================
    # ACCEPTED PAYMENT METHODS (Métodos de Pago Aceptados)
    # ============================================================
    accepted_payment_methods = models.JSONField(
        default=list,
        blank=True,
        help_text='Lista de métodos de pago aceptados (ej: ["cash", "bank_transfer", "card"])'
    )

    enable_cash_payments = models.BooleanField(
        default=True,
        help_text='Aceptar pagos en efectivo'
    )

    enable_check_payments = models.BooleanField(
        default=True,
        help_text='Aceptar pagos con cheque'
    )

    enable_bank_transfer_payments = models.BooleanField(
        default=True,
        help_text='Aceptar transferencias bancarias'
    )

    enable_card_payments = models.BooleanField(
        default=False,
        help_text='Aceptar pagos con tarjeta de crédito/débito'
    )

    enable_mobile_payments = models.BooleanField(
        default=False,
        help_text='Aceptar pagos móviles (ej: Yappy, ACH móvil)'
    )

    # ============================================================
    # CREDIT SCORE REQUIREMENTS (Requisitos de Score Crediticio)
    # ============================================================
    require_credit_score = models.BooleanField(
        default=False,
        help_text='Requerir score crediticio para aprobación'
    )

    minimum_credit_score = models.IntegerField(
        default=300,
        help_text='Score crediticio mínimo requerido (300-850)'
    )

    credit_score_for_auto_approval = models.IntegerField(
        default=700,
        null=True,
        blank=True,
        help_text='Score crediticio mínimo para auto-aprobación'
    )

    # ============================================================
    # CURRENCY SETTINGS (Configuración de Moneda)
    # ============================================================
    default_currency = models.CharField(
        max_length=3,
        default='DOP',
        choices=[
            ('USD', 'US Dollar ($)'),
            ('DOP', 'Dominican Peso (RD$)'),
            ('EUR', 'Euro (€)'),
            ('GBP', 'British Pound (£)'),
        ],
        help_text='Moneda predeterminada para préstamos'
    )

    currency_symbol = models.CharField(
        max_length=10,
        default='RD$',
        help_text='Símbolo de la moneda (ej: $, RD$, €, £)'
    )

    allow_multiple_currencies = models.BooleanField(
        default=False,
        help_text='Permitir préstamos en múltiples monedas'
    )

    supported_currencies = models.JSONField(
        default=list,
        blank=True,
        help_text='Lista de monedas soportadas (ej: ["USD", "DOP", "EUR"])'
    )

    # Montos de la política en las otras monedas admitidas (apps/tenants/currency.py):
    # {"USD": {"min_loan_amount": "500.00" | null, …}}. La moneda por defecto usa sus columnas.
    currency_limits = models.JSONField(
        default=dict,
        blank=True,
        help_text='Montos de la política por moneda (sin la moneda por defecto)'
    )

    # ============================================================
    # DOCUMENT REQUIREMENTS (Requisitos de Documentos)
    # ============================================================
    require_id_document = models.BooleanField(
        default=True,
        help_text='Requerir documento de identificación'
    )

    require_proof_of_income = models.BooleanField(
        default=True,
        help_text='Requerir comprobante de ingresos'
    )

    require_proof_of_address = models.BooleanField(
        default=False,
        help_text='Requerir comprobante de domicilio'
    )

    require_bank_statement = models.BooleanField(
        default=False,
        help_text='Requerir estado de cuenta bancario'
    )

    require_employment_letter = models.BooleanField(
        default=False,
        help_text='Requerir carta de empleo'
    )

    # Document requirements by loan amount
    enhanced_verification_amount = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('5000.00'),
        null=True,
        blank=True,
        help_text='Monto a partir del cual se requiere verificación adicional de documentos'
    )

    enhanced_verification_documents = models.JSONField(
        default=list,
        blank=True,
        help_text='Documentos adicionales requeridos para montos altos (ej: ["bank_statement", "tax_return"])'
    )

    # ============================================================
    # ADDITIONAL LOAN SETTINGS (Configuraciones Adicionales)
    # ============================================================
    allow_early_repayment = models.BooleanField(
        default=True,
        help_text='Permitir pago anticipado del préstamo'
    )

    early_repayment_penalty = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal('0.00'),
        help_text='Penalidad por pago anticipado (porcentaje del saldo restante)'
    )

    require_guarantor = models.BooleanField(
        default=False,
        help_text='Requerir garante/fiador para préstamos'
    )

    guarantor_required_above = MoneyField(
        max_digits=14,
        decimal_places=2,
        default_currency='DOP',
        default=Decimal('10000.00'),
        null=True,
        blank=True,
        help_text='Requerir garante para préstamos mayores a este monto'
    )

    max_active_loans_per_customer = models.IntegerField(
        default=3,
        help_text='Número máximo de préstamos activos por cliente'
    )

    objects = TenantQuerySet.as_manager()

    # Automatically create schema on save
    auto_create_schema = True
    auto_drop_schema = False

    class Meta:
        db_table = 'tenants'
        ordering = ['-created_on']
        indexes = [
            # Cuenta por red en la ventana de 24 h del registro (altas y pendientes).
            models.Index(fields=['registration_network', 'created_on'], name='tenants_regnet_created_idx'),
        ]

    def __str__(self):
        return self.name

    def has_module(self, code: str) -> bool:
        return code in (self.modules or [])

    def clean(self):
        super().clean()
        modules = self.modules
        if not isinstance(modules, list) or not all(isinstance(m, str) for m in modules):
            raise ValidationError({'modules': 'Los módulos deben ser una lista de códigos.'})
        desconocidos = sorted(set(modules) - set(self.MODULE_CODES))
        if desconocidos:
            raise ValidationError(
                {'modules': f'Módulos desconocidos: {", ".join(desconocidos)}.'}
            )

    def delete(self, *args, **kwargs):
        with tenant_deletion([self.pk]):
            return super().delete(*args, **kwargs)


@receiver(pre_delete, sender=Tenant)
def mark_tenant_deletion(sender, instance, **kwargs):
    """Respaldo: anota el tenant si el ámbito en curso no lo traía ya (los caminos normales
    lo anotan al abrir el ámbito, antes de los pre_delete de la cascada)."""
    pks = _tenants_being_deleted.get()
    if pks is not None:
        pks.add(instance.pk)


class Domain(DomainMixin):
    """
    Domain model linking domains/subdomains to tenants.
    Example: company1.crediflux.com -> Company1 tenant
    """
    pass

    class Meta:
        db_table = 'tenant_domains'

    def __str__(self):
        return self.domain
