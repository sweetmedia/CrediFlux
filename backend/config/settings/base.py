"""
Base settings for CrediFlux project.
"""
import os
from pathlib import Path
import dj_database_url
from decouple import config, Csv
from datetime import timedelta
from corsheaders.defaults import default_headers
from django.templatetags.static import static
# Navigation is loaded dynamically via lambda in UNFOLD config (see SIDEBAR section)

# Build paths inside the project
BASE_DIR = Path(__file__).resolve().parent.parent.parent

# Security
SECRET_KEY = config('DJANGO_SECRET_KEY')
DEBUG = config('DJANGO_DEBUG', default=False, cast=bool)
ALLOWED_HOSTS = config('DJANGO_ALLOWED_HOSTS', default='localhost', cast=Csv())

# Application definition
SHARED_APPS = [
    'django_tenants',  # Must be first
    'unfold',  # Django Unfold admin - must be before django.contrib.admin
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'django.contrib.sites',

    # Third party apps
    'rest_framework',
    'rest_framework.authtoken',
    'rest_framework_simplejwt',
    'rest_framework_simplejwt.token_blacklist',
    'drf_yasg',
    'corsheaders',
    'django_filters',
    'allauth',
    'allauth.account',
    'allauth.socialaccount',
    'dj_rest_auth',
    'dj_rest_auth.registration',
    'unfold.contrib.constance',
    'constance',
    'djmoney',
    'phonenumber_field',
    'django_celery_beat',

    # Core apps (shared across all tenants)
    'apps.core',
    'apps.tenants',
    'apps.users',  # User model must be shared for allauth
    'apps.audit',  # Audit trail system

    # Tenant apps also in shared so they exist in public schema
    # (needed for single-tenant dev and public API access)
    'apps.loans',
    'apps.communications',
    'apps.billing',
    'apps.cashbox',
    'apps.constructora',

    # AI SDK
    'djangosdk',
    'apps.ai',
]

TENANT_APPS = [
    # Tenant-specific apps
    'apps.loans',
    'apps.communications',
    'apps.billing',
    'apps.cashbox',
    'apps.constructora',
    'djangosdk',
    'apps.ai',
]

INSTALLED_APPS = list(SHARED_APPS) + [
    app for app in TENANT_APPS if app not in SHARED_APPS
]

MIDDLEWARE = [
    'django_tenants.middleware.main.TenantMainMiddleware',
    'apps.tenants.middleware.PendingTenantMiddleware',  # registro pendiente: sin schema, 404
    'apps.tenants.middleware.TenantTimezoneMiddleware',  # "hoy" = fecha del tenant
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'allauth.account.middleware.AccountMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
    # Tenant Access Control - Must be after AuthenticationMiddleware
    'apps.tenants.middleware.TenantAccessControlMiddleware',
    # Audit Trail - Captures request context for logging
    'apps.audit.middleware.AuditMiddleware',
]

ROOT_URLCONF = 'config.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [BASE_DIR / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
                'constance.context_processors.config',
            ],
        },
    },
]

WSGI_APPLICATION = 'config.wsgi.application'

# Database
# DATABASE_URL tiene prioridad; si no existe, se usan las variables DB_*.
# La contraseña no tiene default: production.py falla si queda vacía.
DATABASE_URL = config('DATABASE_URL', default='')
if DATABASE_URL:
    DATABASES = {
        'default': dj_database_url.parse(
            DATABASE_URL, engine='django_tenants.postgresql_backend'
        ),
    }
else:
    DATABASES = {
        'default': {
            'ENGINE': 'django_tenants.postgresql_backend',
            'NAME': config('DB_NAME', default='crediflux_db'),
            'USER': config('DB_USER', default='crediflux_user'),
            'PASSWORD': config('DB_PASSWORD', default=''),
            'HOST': config('DB_HOST', default='db'),
            'PORT': config('DB_PORT', default='5432'),
        }
    }

DATABASE_ROUTERS = (
    'django_tenants.routers.TenantSyncRouter',
)

# Multi-Tenant Configuration
TENANT_MODEL = "tenants.Tenant"
TENANT_DOMAIN_MODEL = "tenants.Domain"
PUBLIC_SCHEMA_NAME = 'public'
PUBLIC_SCHEMA_URLCONF = 'config.urls_public'  # URLs accessible without tenant
# migrate_schemas salta los tenants sin schema (registros pendientes de aprovisionar).
GET_EXECUTOR_FUNCTION = 'apps.tenants.migration_executors.get_executor'
TENANT_BASE_DOMAIN = config('TENANT_BASE_DOMAIN', default='localhost')

# Password validation
AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
        'OPTIONS': {
            'min_length': 8,
        }
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]

# Teléfonos RD sin +1 (809-555-1234 se interpreta como +1 809...)
PHONENUMBER_DEFAULT_REGION = 'DO'

# Internationalization
LANGUAGE_CODE = 'es-es'
TIME_ZONE = 'America/New_York'  # zona por defecto; cada tenant elige la suya (Tenant.timezone)
USE_I18N = True
USE_TZ = True

# Static files (CSS, JavaScript, Images)
STATIC_URL = '/static/'
STATIC_ROOT = BASE_DIR / 'staticfiles'
STATICFILES_DIRS = [BASE_DIR / 'static']

# Media files
MEDIA_URL = '/media/'
MEDIA_ROOT = BASE_DIR / 'media'

# Default primary key field type
DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# Custom User Model
AUTH_USER_MODEL = 'users.User'

# Sites framework
SITE_ID = 1

# REST Framework
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': [
        'apps.users.authentication.CrediFluxJWTAuthentication',
        # Sin SessionAuthentication: la SPA usa Bearer JWT y una sesión del admin de Django
        # no debe autenticar la API (el 2FA sólo se exige en la puerta JWT y en el login del admin).
    ],
    'DEFAULT_PERMISSION_CLASSES': [
        'rest_framework.permissions.IsAuthenticated',
        'apps.core.permissions.TenantMatches',
    ],
    'DEFAULT_FILTER_BACKENDS': [
        'django_filters.rest_framework.DjangoFilterBackend',
        'rest_framework.filters.SearchFilter',
        'rest_framework.filters.OrderingFilter',
    ],
    'DEFAULT_PAGINATION_CLASS': 'apps.core.pagination.StandardPagination',
    'PAGE_SIZE': 20,
    'DEFAULT_RENDERER_CLASSES': [
        'rest_framework.renderers.JSONRenderer',
    ] if not DEBUG else [
        'rest_framework.renderers.JSONRenderer',
        'rest_framework.renderers.BrowsableAPIRenderer',
    ],
    'EXCEPTION_HANDLER': 'apps.core.exceptions.custom_exception_handler',
    'DATETIME_FORMAT': '%Y-%m-%d %H:%M:%S',
    'DATE_FORMAT': '%Y-%m-%d',
    # Proxies inversos de confianza delante de Django: DRF toma la IP del
    # cliente de X-Forwarded-For sólo hasta esa profundidad (throttling por IP).
    'NUM_PROXIES': config('DRF_NUM_PROXIES', default=1, cast=int),
}

# JWT Settings
JWT_SIGNING_KEY = config('JWT_SIGNING_KEY', default=SECRET_KEY)
SIMPLE_JWT = {
    'ACCESS_TOKEN_LIFETIME': timedelta(minutes=config('JWT_ACCESS_TOKEN_LIFETIME', default=60, cast=int)),
    'REFRESH_TOKEN_LIFETIME': timedelta(minutes=config('JWT_REFRESH_TOKEN_LIFETIME', default=1440, cast=int)),
    'ROTATE_REFRESH_TOKENS': True,
    'BLACKLIST_AFTER_ROTATION': True,
    'UPDATE_LAST_LOGIN': True,
    'ALGORITHM': 'HS256',
    'SIGNING_KEY': JWT_SIGNING_KEY,
    'AUTH_HEADER_TYPES': ('Bearer',),
    'AUTH_HEADER_NAME': 'HTTP_AUTHORIZATION',
    'USER_ID_FIELD': 'id',
    'USER_ID_CLAIM': 'user_id',
    'AUTH_TOKEN_CLASSES': ('rest_framework_simplejwt.tokens.AccessToken',),
    'TOKEN_TYPE_CLAIM': 'token_type',
}

# Django Allauth
AUTHENTICATION_BACKENDS = [
    'django.contrib.auth.backends.ModelBackend',
    'allauth.account.auth_backends.AuthenticationBackend',
]

ACCOUNT_EMAIL_REQUIRED = True
ACCOUNT_USERNAME_REQUIRED = False
ACCOUNT_AUTHENTICATION_METHOD = 'email'
ACCOUNT_EMAIL_VERIFICATION = 'mandatory'
ACCOUNT_CONFIRM_EMAIL_ON_GET = True
ACCOUNT_EMAIL_CONFIRMATION_ANONYMOUS_REDIRECT_URL = config('FRONTEND_URL', default='http://localhost:3000') + '/login?verified=true'
ACCOUNT_EMAIL_CONFIRMATION_AUTHENTICATED_REDIRECT_URL = config('FRONTEND_URL', default='http://localhost:3000') + '/dashboard?verified=true'

# Backend URL for email links (used by django.contrib.sites)
BACKEND_URL = config('BACKEND_URL', default='http://localhost:8000')

# divisa.do: tasa de cambio de referencia (Banco Central). La clave sólo vive en el entorno.
DIVISA_API_KEY = config('DIVISA_API_KEY', default='')
DIVISA_BASE_URL = config('DIVISA_BASE_URL', default='https://api.divisa.do')
# Extract protocol from BACKEND_URL
ACCOUNT_DEFAULT_HTTP_PROTOCOL = 'https' if BACKEND_URL.startswith('https') else 'http'

# Use custom adapter to ensure email confirmation URLs use Site domain
ACCOUNT_ADAPTER = 'apps.users.adapters.CustomAccountAdapter'

REST_FRAMEWORK['DEFAULT_THROTTLE_CLASSES'] = [
    'rest_framework.throttling.AnonRateThrottle',
    'rest_framework.throttling.UserRateThrottle',
]
REST_FRAMEWORK['DEFAULT_THROTTLE_RATES'] = {
    'anon': config('DRF_THROTTLE_ANON', default='60/minute'),
    'user': config('DRF_THROTTLE_USER', default='300/minute'),
    'public_contracts': config('DRF_THROTTLE_PUBLIC_CONTRACTS', default='20/hour'),
    'tenant_registration': config('DRF_THROTTLE_TENANT_REGISTRATION', default='3/hour'),
    'validate_rnc': config('DRF_THROTTLE_VALIDATE_RNC', default='10/minute'),
    'cedula_lookup': config('DRF_THROTTLE_CEDULA_LOOKUP', default='30/minute'),
    # Padrón JCE (run-8 M1): topes diarios por usuario y por financiera contra la extracción
    # masiva, además del límite por minuto.
    'cedula_lookup_day': config('DRF_THROTTLE_CEDULA_LOOKUP_DAY', default='300/day'),
    'cedula_lookup_tenant_day': config('DRF_THROTTLE_CEDULA_LOOKUP_TENANT_DAY', default='2000/day'),
    'verify_email_send': config('DRF_THROTTLE_VERIFY_EMAIL_SEND', default='5/hour'),
    'password_reset_request': config('DRF_THROTTLE_PASSWORD_RESET_REQUEST', default='5/hour'),
    # API pública de Constructora (`/api/public/v1/`): por clave (tenant), por IP, solicitudes por IP
    # y techo de solicitudes por tenant y día (aunque cambie la IP).
    'public_api_key': config('DRF_THROTTLE_PUBLIC_API_KEY', default='600/minute'),
    'public_api_ip': config('DRF_THROTTLE_PUBLIC_API_IP', default='60/minute'),
    'public_inquiry_ip': config('DRF_THROTTLE_PUBLIC_INQUIRY_IP', default='5/hour'),
    'public_inquiry_tenant': config('DRF_THROTTLE_PUBLIC_INQUIRY_TENANT', default='1000/day'),
}

# Constructora: avisos al equipo por prospectos nuevos, por tenant y día. Pasado el tope el
# prospecto se crea igual pero no se avisa (y sale un único correo de «tope alcanzado» ese día).
CONSTRUCTORA_LEAD_NOTICES_PER_DAY = config('CONSTRUCTORA_LEAD_NOTICES_PER_DAY', default=200, cast=int)

# Segundos entre dos correos de verificación al mismo usuario (enfriamiento silencioso:
# la respuesta de verify-email/send no cambia).
VERIFY_EMAIL_SEND_COOLDOWN = config('VERIFY_EMAIL_SEND_COOLDOWN', default=600, cast=int)
# Lo mismo para los correos de reset de contraseña (password-reset/request).
PASSWORD_RESET_REQUEST_COOLDOWN = config('PASSWORD_RESET_REQUEST_COOLDOWN', default=600, cast=int)

# Tope global de tenants creados por autoservicio en las últimas 24 h
# (cada alta crea un schema y corre todas las migraciones).
MAX_TENANTS_PER_DAY = config('MAX_TENANTS_PER_DAY', default=20, cast=int)
# Y por red de registro (IPv4 o IPv6 /48, según NUM_PROXIES) y día, altas y pendientes
# juntas, contado en la base: uno solo no puede agotar el tope de todos.
MAX_TENANTS_PER_IP_PER_DAY = config('MAX_TENANTS_PER_IP_PER_DAY', default=2, cast=int)
# Por encima de MAX_TENANTS_PER_DAY el registro no se rechaza: queda pendiente (sin schema)
# hasta que un superusuario lo aprovisione. Pendientes por red de registro en 24 h. Con los
# defaults nunca salta: MAX_TENANTS_PER_IP_PER_DAY (2, misma red, altas y pendientes) rechaza
# antes; sólo cuenta si el operador sube MAX_TENANTS_PER_IP_PER_DAY por encima de este valor.
MAX_PENDING_PER_NETWORK_PER_DAY = config('MAX_PENDING_PER_NETWORK_PER_DAY', default=2, cast=int)
# Pendientes en 24 h por encima de los cuales se avisa al operador (logger.error). No rechaza:
# un rechazo global lo llenaba un solo solicitante con ~110 identidades y dejaba fuera a todos.
MAX_PENDING_REGISTRATIONS_PER_DAY = config('MAX_PENDING_REGISTRATIONS_PER_DAY', default=200, cast=int)
# Techo de cordura que protege la base (filas pendientes en 24 h); no es un cupo: con los
# límites por red alcanzarlo exige ~1000 IPv4 o /48 distintas.
MAX_PENDING_REGISTRATIONS_HARD_CEILING = config('MAX_PENDING_REGISTRATIONS_HARD_CEILING', default=2000, cast=int)

# dj-rest-auth configuration (v6.0+)
REST_AUTH = {
    'USE_JWT': True,
    'JWT_AUTH_COOKIE': None,  # Don't use cookies for JWT (use Authorization header)
    'JWT_AUTH_REFRESH_COOKIE': None,
    'JWT_AUTH_HTTPONLY': False,
    # Las rutas de dj-rest-auth no están montadas; esto es defensa si alguien las vuelve a montar.
    'LOGIN_SERIALIZER': 'apps.users.serializers.TenantAwareLoginSerializer',
    'REGISTER_PERMISSION_CLASSES': ('rest_framework.permissions.IsAdminUser',),
}

# CORS Settings
CORS_ALLOWED_ORIGINS = config('CORS_ALLOWED_ORIGINS', default='http://localhost:3000', cast=Csv())
CORS_ALLOW_CREDENTIALS = True
# La web de la constructora manda la clave pública en `X-CrediFlux-Key` (preflight incluido).
CORS_ALLOW_HEADERS = (*default_headers, 'x-crediflux-key')

# Session Configuration for Multi-Tenant
# Share session cookies across all localhost subdomains
# Cookie domain: use env var for production, fallback to .localhost for dev
_COOKIE_DOMAIN = config('COOKIE_DOMAIN', default='.localhost')
SESSION_COOKIE_DOMAIN = _COOKIE_DOMAIN
SESSION_COOKIE_NAME = 'crediflux_sessionid'
SESSION_COOKIE_SECURE = config('COOKIE_SECURE', default=False, cast=bool)
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = 'Lax'
SESSION_COOKIE_AGE = 86400  # 24 hours

# Use Redis for sessions (more robust for multi-tenant)
SESSION_ENGINE = 'django.contrib.sessions.backends.cache'
SESSION_CACHE_ALIAS = 'default'

# CSRF Configuration for Multi-Tenant
CSRF_COOKIE_DOMAIN = _COOKIE_DOMAIN
CSRF_COOKIE_SECURE = config('COOKIE_SECURE', default=False, cast=bool)
CSRF_COOKIE_SAMESITE = 'Lax'

# Trust X-Forwarded-Proto from nginx/Cloudflare so Django knows it's HTTPS
SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')
USE_X_FORWARDED_HOST = True
USE_X_FORWARDED_PORT = True
CSRF_TRUSTED_ORIGINS = [
    'http://localhost:8000',
    'http://localhost:3000',
    'http://*.localhost:8000',
    'http://public.localhost:8000',
    'http://caproinsa.localhost:8000',
    'http://amsfin.localhost:8000',
    'http://democompany.localhost:8000',
    'http://testcompany.localhost:8000',
    # Production — crediflux.com.do
    'https://crediflux.com.do',
    'https://*.crediflux.com.do',
    'http://crediflux.com.do',
    'http://*.crediflux.com.do',
    # VPN3 direct access
    'http://23.95.73.125:8600',
    'http://23.95.73.125:3600',
]

# Celery Configuration
CELERY_BROKER_URL = config('CELERY_BROKER_URL', default='redis://redis:6379/0')
CELERY_RESULT_BACKEND = config('CELERY_RESULT_BACKEND', default='redis://redis:6379/0')
CELERY_ACCEPT_CONTENT = ['application/json']
CELERY_TASK_SERIALIZER = 'json'
CELERY_RESULT_SERIALIZER = 'json'
CELERY_TIMEZONE = TIME_ZONE
CELERY_TASK_TRACK_STARTED = True
CELERY_TASK_TIME_LIMIT = 30 * 60

# Celery Beat - Use Database Scheduler (django-celery-beat)
# This allows managing periodic tasks from the Django Admin
CELERY_BEAT_SCHEDULER = 'django_celery_beat.schedulers:DatabaseScheduler'

# Redis Cache
CACHES = {
    'default': {
        'BACKEND': 'django_redis.cache.RedisCache',
        'LOCATION': config('REDIS_URL', default='redis://redis:6379/0'),
        'OPTIONS': {
            'CLIENT_CLASS': 'django_redis.client.DefaultClient',
        }
    }
}

# Cifrado de secretos guardados en DB (API keys de proveedores por tenant).
# Si no se define, se deriva de SECRET_KEY: rotar SECRET_KEY invalida esos secretos.
FIELD_ENCRYPTION_KEY = config('FIELD_ENCRYPTION_KEY', default='')

# NexConnect (PSFE) — API e-CF. El ambiente DGII lo decide el emisor, no la URL.
NEXCONNECT_BASE_URL = config('NEXCONNECT_BASE_URL', default='https://api.nexconnect.do')
NEXCONNECT_TIMEOUT = config('NEXCONNECT_TIMEOUT', default=30, cast=int)
# Máxima diferencia (s) entre el timestamp firmado de un webhook y el reloj local.
NEXCONNECT_WEBHOOK_TOLERANCE = config('NEXCONNECT_WEBHOOK_TOLERANCE', default=300, cast=int)

# Constance - Dynamic Settings
CONSTANCE_BACKEND = 'constance.backends.database.DatabaseBackend'

CONSTANCE_CONFIG = {
    # Información de la Empresa
    'COMPANY_NAME': (
        config('COMPANY_NAME', default='CrediFlux'),
        'Nombre de la empresa',
        str
    ),
    'COMPANY_EMAIL': (
        'info@crediflux.com',
        'Email principal de la empresa',
        str
    ),
    'COMPANY_PHONE': (
        '+1-809-000-0000',
        'Teléfono principal',
        str
    ),
    'COMPANY_ADDRESS': (
        'Santo Domingo, República Dominicana',
        'Dirección física',
        str
    ),

    # Moneda
    'DEFAULT_CURRENCY': (
        config('DEFAULT_CURRENCY', default='DOP'),
        'Código de moneda (ISO 4217)',
        str
    ),
    'CURRENCY_SYMBOL': (
        'RD$',
        'Símbolo de moneda',
        str
    ),
    'DECIMAL_PLACES': (
        2,
        'Decimales para montos',
        int
    ),

    # Préstamos
    'LOAN_INTEREST_RATE': (
        10.0,
        'Tasa de interés mensual por defecto (%)',
        float
    ),
    'MIN_LOAN_AMOUNT': (
        1000.0,
        'Monto mínimo de préstamo (DOP)',
        float
    ),
    'MAX_LOAN_AMOUNT': (
        5000000.0,
        'Monto máximo de préstamo (DOP)',
        float
    ),
    'MIN_LOAN_TERM': (
        1,
        'Plazo mínimo en meses',
        int
    ),
    'MAX_LOAN_TERM': (
        60,
        'Plazo máximo en meses',
        int
    ),

    # Pagos y Cargos
    'LATE_PAYMENT_FEE': (
        500.0,
        'Cargo por mora (DOP). Respaldo: sólo si el tenant no tiene mora fija configurada (ver apps/loans/late_fees.py)',
        float
    ),
    'LATE_PAYMENT_GRACE_DAYS': (
        5,
        'Días de gracia antes de mora. Respaldo: sólo sin tenant (ver apps/loans/late_fees.py)',
        int
    ),
    'PAYMENT_REMINDER_DAYS': (
        3,
        'Días antes del vencimiento para recordatorio',
        int
    ),
    'EARLY_PAYMENT_DISCOUNT': (
        0.0,
        'Descuento por pago anticipado (%)',
        float
    ),

    # Notificaciones
    'ENABLE_EMAIL_NOTIFICATIONS': (
        True,
        'Activar notificaciones por email',
        bool
    ),
    'ENABLE_SMS_NOTIFICATIONS': (
        False,
        'Activar notificaciones SMS',
        bool
    ),
    'ADMIN_EMAIL': (
        'admin@crediflux.com',
        'Email para notificaciones del sistema',
        str
    ),

    # Sistema
    'MAINTENANCE_MODE': (
        False,
        'Modo mantenimiento (solo admins)',
        bool
    ),
    'MAX_UPLOAD_SIZE_MB': (
        5,
        'Tamaño máximo de archivo (MB)',
        int
    ),
    'SESSION_TIMEOUT_MINUTES': (
        30,
        'Timeout de sesión (minutos)',
        int
    ),

    # Tema UI
    'UI_THEME': (
        'v1',
        'Tema: v1 (Azul/Púrpura) o v2 (Verde)',
        str
    ),

    # DGII/RNC
    'DGII_RNC_DATABASE_URL': (
        'https://dgii.gov.do/app/WebApps/Consultas/RNC/RNC_CONTRIBUYENTES.zip',
        'URL de la base de datos RNC de DGII',
        str
    ),
    'DGII_RNC_CACHE_TIMEOUT_DAYS': (
        7,
        'Días para refrescar el caché RNC',
        int
    ),
    'DGII_RNC_AUTO_UPDATE': (
        True,
        'Actualizar RNC automáticamente',
        bool
    ),
    'DGII_RNC_UPDATE_HOUR': (
        2,
        'Hora de actualización (0-23)',
        int
    ),
    'DGII_RNC_ENABLED': (
        True,
        'Activar validación RNC/DGII',
        bool
    ),
}

# Constance Fieldsets - Organize settings into groups
CONSTANCE_CONFIG_FIELDSETS = {
    '🏢 Empresa': (
        'COMPANY_NAME',
        'COMPANY_EMAIL',
        'COMPANY_PHONE',
        'COMPANY_ADDRESS',
    ),
    '💰 Moneda': (
        'DEFAULT_CURRENCY',
        'CURRENCY_SYMBOL',
        'DECIMAL_PLACES',
    ),
    '📋 Préstamos': (
        'LOAN_INTEREST_RATE',
        'MIN_LOAN_AMOUNT',
        'MAX_LOAN_AMOUNT',
        'MIN_LOAN_TERM',
        'MAX_LOAN_TERM',
    ),
    '💳 Pagos y Cargos': (
        'LATE_PAYMENT_FEE',
        'LATE_PAYMENT_GRACE_DAYS',
        'PAYMENT_REMINDER_DAYS',
        'EARLY_PAYMENT_DISCOUNT',
    ),
    '🔔 Notificaciones': (
        'ENABLE_EMAIL_NOTIFICATIONS',
        'ENABLE_SMS_NOTIFICATIONS',
        'ADMIN_EMAIL',
    ),
    '⚙️ Sistema': (
        'MAINTENANCE_MODE',
        'MAX_UPLOAD_SIZE_MB',
        'SESSION_TIMEOUT_MINUTES',
        'UI_THEME',
    ),
    '🏛️ DGII / RNC': (
        'DGII_RNC_ENABLED',
        'DGII_RNC_DATABASE_URL',
        'DGII_RNC_CACHE_TIMEOUT_DAYS',
        'DGII_RNC_AUTO_UPDATE',
        'DGII_RNC_UPDATE_HOUR',
    ),
}

# Email Configuration
EMAIL_BACKEND = config('EMAIL_BACKEND', default='django.core.mail.backends.console.EmailBackend')
DEFAULT_FROM_EMAIL = config('DEFAULT_FROM_EMAIL', default='noreply@crediflux.com.do')
SERVER_EMAIL = DEFAULT_FROM_EMAIL
EMAIL_HOST = config('EMAIL_HOST', default='smtp.gmail.com')
EMAIL_PORT = config('EMAIL_PORT', default=587, cast=int)
EMAIL_USE_TLS = config('EMAIL_USE_TLS', default=True, cast=bool)
EMAIL_HOST_USER = config('EMAIL_HOST_USER', default='')
EMAIL_HOST_PASSWORD = config('EMAIL_HOST_PASSWORD', default='')
# Segundos de espera del SMTP: un servidor colgado no bloquea para siempre al worker ni al request.
EMAIL_TIMEOUT = config('EMAIL_TIMEOUT', default=20, cast=int)

# Logging
LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'formatters': {
        'verbose': {
            'format': '{levelname} {asctime} {module} {message}',
            'style': '{',
        },
    },
    'handlers': {
        'console': {
            'class': 'logging.StreamHandler',
            'formatter': 'verbose',
        },
        'file': {
            'class': 'logging.FileHandler',
            'filename': BASE_DIR / 'logs' / 'debug.log',
            'formatter': 'verbose',
        },
    },
    'root': {
        'handlers': ['console'],
        'level': 'INFO',
    },
    'loggers': {
        'django': {
            'handlers': ['console'],
            'level': 'INFO',
            'propagate': False,
        },
        # WeasyPrint registra «Step 1…6» en INFO por cada PDF; sólo avisos y errores.
        'weasyprint': {'level': 'WARNING'},
        'fontTools': {'level': 'WARNING'},
    },
}

# Django Unfold Admin Configuration
UNFOLD = {
    # Site Information
    "SITE_TITLE": "CrediFlux Admin",
    "SITE_HEADER": "CrediFlux",
    "SITE_URL": "/",
    "SITE_ICON": {
        "light": lambda request: static("admin/img/crediflux-icon.svg"),  # Light theme icon
        "dark": lambda request: static("admin/img/crediflux-icon.svg"),   # Dark theme icon
    },
    "SITE_LOGO": {
        "light": lambda request: static("admin/img/crediflux-logo.svg"),  # Light theme logo
        "dark": lambda request: static("admin/img/crediflux-logo-dark.svg"),   # Dark theme logo
    },
    "SITE_SYMBOL": "account_balance",

    # UI Features
    "SHOW_HISTORY": True,
    "SHOW_VIEW_ON_SITE": True,

    # Environment Badge
    "ENVIRONMENT": "config.settings.utils.environment_callback",

    # Tenant Switcher Dropdown - Dynamic configuration
    # This function generates dropdown items for all tenants
    "SITE_DROPDOWN": lambda request: __import__('config.settings.utils', fromlist=['get_tenant_dropdown']).get_tenant_dropdown(request),

    # Dashboard Callback for dynamic content
    "DASHBOARD_CALLBACK": "config.settings.utils.dashboard_callback",

    # Sidebar Navigation — dynamic per-request callback
    # Uses get_sidebar_navigation_callback() which returns different items
    # for public vs tenant schemas
    "SIDEBAR": {
        "show_search": True,
        "show_all_applications": True,
        "navigation": lambda request: __import__(
            'config.settings.utils', fromlist=['get_sidebar_navigation_callback']
        ).get_sidebar_navigation_callback(request),
    },

    # Tabs Configuration for Models
    "TABS": [
        {
            "models": [
                "loans.loan",
            ],
            "items": [
                {
                    "title": "General",
                    "link": "general",
                },
                {
                    "title": "Schedule",
                    "link": "schedule",
                },
                {
                    "title": "Payments",
                    "link": "payments",
                },
                {
                    "title": "Collateral",
                    "link": "collateral",
                },
            ],
        },
        {
            "models": [
                "loans.customer",
            ],
            "items": [
                {
                    "title": "Personal Info",
                    "link": "personal",
                },
                {
                    "title": "Contact & Address",
                    "link": "contact",
                },
                {
                    "title": "Financial",
                    "link": "financial",
                },
                {
                    "title": "Loans",
                    "link": "loans",
                },
            ],
        },
    ],

    # Custom CSS for admin
    "STYLES": [
        lambda request: static("admin/css/custom.css"),
    ],
}

# Money/Currency settings
# RD$ salvo que la financiera elija otra moneda.
CURRENCIES = ('DOP', 'USD', 'EUR')
DEFAULT_CURRENCY = config('DEFAULT_CURRENCY', default='DOP')

# Frontend URL (for email verification and password reset links)
FRONTEND_URL = config('FRONTEND_URL', default='http://localhost:3000')

# ============================================================
# djangosdk — AI SDK Configuration
# ============================================================
# Global AI kill switch — set AI_ENABLED=False in .env to disable for ALL tenants
AI_ENABLED = config('AI_ENABLED', default=True, cast=bool)

AI_SDK = {
    'DEFAULT_PROVIDER': config('AI_DEFAULT_PROVIDER', default='groq'),
    'DEFAULT_MODEL': config('AI_DEFAULT_MODEL', default='groq/llama-3.3-70b-versatile'),
    'PROVIDERS': {
        'gemini': {
            'api_key': config('GEMINI_API_KEY', default=''),
        },
        'groq': {
            'api_key': config('GROQ_API_KEY', default=''),
        },
        'anthropic': {
            'api_key': config('ANTHROPIC_API_KEY', default=''),
        },
        'openai': {
            'api_key': config('OPENAI_API_KEY', default=''),
        },
    },
    'CONVERSATION': {
        'PERSIST': True,
        'MAX_HISTORY': 50,
        'AUTO_SUMMARIZE': False,
    },
    'CACHE': {
        'ENABLED': True,
        'PROVIDERS': ['anthropic'],
    },
    'RATE_LIMITING': {
        'ENABLED': True,
        'BACKEND': 'django_cache',
        'PER_USER_TOKENS_PER_MINUTE': 30000,
        'PER_USER_TOKENS_PER_DAY': 300000,
    },
}
