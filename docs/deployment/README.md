# Deployment Guide - CrediFlux

## Índice

- [Pre-requisitos](#pre-requisitos)
- [Deployment con Docker](#deployment-con-docker)
- [Configuración de Producción](#configuración-de-producción)
- [Nginx y SSL](#nginx-y-ssl)
- [Variables de Entorno](#variables-de-entorno)
- [Monitoreo](#monitoreo)
- [Backups](#backups)
- [Actualización de Código](#actualización-de-código)
- [Rollback](#rollback)
- [Supuestos de red que el código asume](#supuestos-de-red-que-el-código-asume)
- [Checklist de despliegue de la remediación de seguridad](#checklist-de-despliegue-de-la-remediación-de-seguridad)
- [Troubleshooting en Producción](#troubleshooting-en-producción)

---

## Pre-requisitos

### Servidor

**Recomendado**:
- **CPU**: 4+ cores
- **RAM**: 8GB+ (mínimo 4GB)
- **Disco**: 50GB+ SSD
- **OS**: Ubuntu 22.04 LTS o superior

### Software

- Docker 24+
- Docker Compose 2+
- Nginx 1.18+
- PostgreSQL 15+ (puede estar en Docker)
- Redis 7+ (puede estar en Docker)
- Git

### Dominios

- Dominio principal: `crediflux.com`
- Wildcard subdomain: `*.crediflux.com` (para tenants)
- Certificados SSL (Let's Encrypt recomendado)

---

## Deployment con Docker

### 1. Configurar Servidor

```bash
# Actualizar sistema
sudo apt update && sudo apt upgrade -y

# Instalar Docker
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh

# Instalar Docker Compose
sudo curl -L "https://github.com/docker/compose/releases/latest/download/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose
sudo chmod +x /usr/local/bin/docker-compose

# Verificar instalación
docker --version
docker-compose --version
```

### 2. Clonar Repositorio

```bash
# Crear directorio para la app
sudo mkdir -p /opt/crediflux
sudo chown $USER:$USER /opt/crediflux
cd /opt/crediflux

# Clonar
git clone https://github.com/sweetmedia/CrediFlux.git .

# Checkout a tag de producción (recomendado)
git checkout tags/v1.0.0
```

### 3. Configurar Variables de Entorno

```bash
# Copiar template
cp .env.example .env.production

# Editar con valores de producción
nano .env.production
```

**Contenido de `.env.production`**:

```env
# Django
DJANGO_SECRET_KEY=your-super-secret-key-here-min-50-chars
DJANGO_DEBUG=False
DJANGO_ALLOWED_HOSTS=crediflux.com,*.crediflux.com
DJANGO_SETTINGS_MODULE=config.settings.production

# Database
POSTGRES_DB=crediflux_prod
POSTGRES_USER=crediflux_prod_user
POSTGRES_PASSWORD=super-secure-password-here
POSTGRES_HOST=db
POSTGRES_PORT=5432

# Redis
REDIS_URL=redis://redis:6379/0

# Security
SECURE_SSL_REDIRECT=True
SESSION_COOKIE_SECURE=True
CSRF_COOKIE_SECURE=True

# CORS (si frontend está en otro dominio)
CORS_ALLOWED_ORIGINS=https://app.crediflux.com

# Email (SMTP)
EMAIL_BACKEND=django.core.mail.backends.smtp.EmailBackend
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_USE_TLS=True
EMAIL_HOST_USER=noreply@crediflux.com
EMAIL_HOST_PASSWORD=app-specific-password-here

# JWT
JWT_SECRET_KEY=another-super-secret-key-for-jwt

# AWS S3 (opcional para media files)
USE_S3=True
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
AWS_STORAGE_BUCKET_NAME=crediflux-media
AWS_S3_REGION_NAME=us-east-1

# Monitoring
SENTRY_DSN=https://your-sentry-dsn-here
```

### 4. Crear docker-compose.prod.yml

```yaml
version: '3.8'

services:
  db:
    image: postgres:15
    volumes:
      - postgres_data:/var/lib/postgresql/data
    env_file:
      - .env.production
    restart: always
    networks:
      - crediflux-network

  redis:
    image: redis:7-alpine
    restart: always
    networks:
      - crediflux-network

  backend:
    build:
      context: ./backend
      dockerfile: Dockerfile.prod
    command: gunicorn config.wsgi:application --bind 0.0.0.0:8000 --workers 4
    volumes:
      - static_volume:/app/staticfiles
      - media_volume:/app/media
    env_file:
      - .env.production
    depends_on:
      - db
      - redis
    restart: always
    networks:
      - crediflux-network

  celery-worker:
    build:
      context: ./backend
      dockerfile: Dockerfile.prod
    command: celery -A config worker -l info --concurrency=4
    env_file:
      - .env.production
    depends_on:
      - db
      - redis
    restart: always
    networks:
      - crediflux-network

  celery-beat:
    build:
      context: ./backend
      dockerfile: Dockerfile.prod
    command: celery -A config beat -l info
    env_file:
      - .env.production
    depends_on:
      - db
      - redis
    restart: always
    networks:
      - crediflux-network

  frontend:
    build:
      context: ./frontend
      dockerfile: Dockerfile.prod
    env_file:
      - .env.production
    restart: always
    networks:
      - crediflux-network

  nginx:
    image: nginx:alpine
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./docker/nginx/nginx.conf:/etc/nginx/nginx.conf:ro
      - ./docker/nginx/conf.d:/etc/nginx/conf.d:ro
      - static_volume:/var/www/static
      - media_volume:/var/www/media
      - /etc/letsencrypt:/etc/letsencrypt:ro
    depends_on:
      - backend
      - frontend
    restart: always
    networks:
      - crediflux-network

volumes:
  postgres_data:
  static_volume:
  media_volume:

networks:
  crediflux-network:
    driver: bridge
```

### 5. Crear Dockerfile.prod

**backend/Dockerfile.prod**:

```dockerfile
FROM python:3.11-slim

# Variables de entorno
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

# Instalar dependencias del sistema
RUN apt-get update && apt-get install -y \
    postgresql-client \
    libpq-dev \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Crear directorio de trabajo
WORKDIR /app

# Instalar dependencias Python con uv (sin el grupo dev)
COPY --from=ghcr.io/astral-sh/uv:0.11.7 /uv /usr/local/bin/uv
ENV UV_PROJECT_ENVIRONMENT=/opt/venv PATH="/opt/venv/bin:$PATH"
COPY pyproject.toml uv.lock .python-version /app/
RUN uv sync --frozen --no-install-project --no-dev

# Copiar código
COPY . /app/

# Crear usuario no-root
RUN useradd -m -u 1000 appuser && \
    chown -R appuser:appuser /app

USER appuser

# Colectar archivos estáticos
RUN python manage.py collectstatic --noinput

EXPOSE 8000

CMD ["gunicorn", "config.wsgi:application", "--bind", "0.0.0.0:8000", "--workers", "4"]
```

**frontend/Dockerfile.prod**:

```dockerfile
FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci --only=production

COPY . .
RUN npm run build

FROM node:20-alpine

WORKDIR /app

COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules

EXPOSE 3000

CMD ["npm", "start"]
```

### 6. Build y Deploy

```bash
# Build images
docker-compose -f docker-compose.prod.yml build

# Iniciar servicios
docker-compose -f docker-compose.prod.yml up -d

# Ver logs
docker-compose -f docker-compose.prod.yml logs -f

# Verificar servicios corriendo
docker-compose -f docker-compose.prod.yml ps
```

### 7. Inicializar Base de Datos

```bash
# Aplicar migraciones compartidas
docker-compose -f docker-compose.prod.yml exec backend python manage.py migrate_schemas --shared

# Crear superusuario
docker-compose -f docker-compose.prod.yml exec backend python manage.py createsuperuser

# Crear tenant inicial
docker-compose -f docker-compose.prod.yml exec backend python manage.py shell
```

```python
from apps.tenants.models import Tenant, Domain

tenant = Tenant.objects.create(
    schema_name='demo',
    name='Demo Company',
    email='admin@demo.crediflux.com',
    subscription_plan='professional'
)

Domain.objects.create(
    domain='demo.crediflux.com',
    tenant=tenant,
    is_primary=True
)
```

---

## Configuración de Producción

### Settings de Django

**config/settings/production.py**:

```python
from .base import *

DEBUG = False

ALLOWED_HOSTS = env.list('DJANGO_ALLOWED_HOSTS')

# Security
SECURE_SSL_REDIRECT = True
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
SECURE_BROWSER_XSS_FILTER = True
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = 'DENY'

# HSTS
SECURE_HSTS_SECONDS = 31536000
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
SECURE_HSTS_PRELOAD = True

# Database
DATABASES = {
    'default': {
        'ENGINE': 'django_tenants.postgresql_backend',
        'NAME': env('POSTGRES_DB'),
        'USER': env('POSTGRES_USER'),
        'PASSWORD': env('POSTGRES_PASSWORD'),
        'HOST': env('POSTGRES_HOST'),
        'PORT': env('POSTGRES_PORT'),
        'CONN_MAX_AGE': 600,
        'OPTIONS': {
            'connect_timeout': 10,
        }
    }
}

# Static files
STATIC_ROOT = '/app/staticfiles'
STATIC_URL = '/static/'

# Media files (usar S3 en producción)
if env.bool('USE_S3', default=False):
    DEFAULT_FILE_STORAGE = 'storages.backends.s3boto3.S3Boto3Storage'
    AWS_ACCESS_KEY_ID = env('AWS_ACCESS_KEY_ID')
    AWS_SECRET_ACCESS_KEY = env('AWS_SECRET_ACCESS_KEY')
    AWS_STORAGE_BUCKET_NAME = env('AWS_STORAGE_BUCKET_NAME')
    AWS_S3_REGION_NAME = env('AWS_S3_REGION_NAME')
else:
    MEDIA_ROOT = '/app/media'
    MEDIA_URL = '/media/'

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
        'file': {
            'level': 'INFO',
            'class': 'logging.handlers.RotatingFileHandler',
            'filename': '/var/log/crediflux/django.log',
            'maxBytes': 1024 * 1024 * 15,  # 15MB
            'backupCount': 10,
            'formatter': 'verbose',
        },
        'console': {
            'class': 'logging.StreamHandler',
            'formatter': 'verbose',
        },
    },
    'root': {
        'handlers': ['console', 'file'],
        'level': 'INFO',
    },
    'loggers': {
        'django': {
            'handlers': ['console', 'file'],
            'level': 'INFO',
            'propagate': False,
        },
    },
}

# Sentry (error tracking)
if env('SENTRY_DSN', default=None):
    import sentry_sdk
    from sentry_sdk.integrations.django import DjangoIntegration

    sentry_sdk.init(
        dsn=env('SENTRY_DSN'),
        integrations=[DjangoIntegration()],
        traces_sample_rate=0.1,
        send_default_pii=True,
        environment='production',
    )
```

---

## Nginx y SSL

### 1. Instalar Certbot

```bash
# Instalar Certbot
sudo apt install certbot python3-certbot-nginx

# Obtener certificado para dominio principal
sudo certbot --nginx -d crediflux.com -d www.crediflux.com

# Certificado wildcard (requiere DNS challenge)
sudo certbot certonly --manual --preferred-challenges=dns \
  -d crediflux.com -d *.crediflux.com
```

### 2. Configurar Nginx

**docker/nginx/conf.d/crediflux.conf**:

```nginx
# Redirect HTTP to HTTPS
server {
    listen 80;
    server_name crediflux.com *.crediflux.com;
    return 301 https://$host$request_uri;
}

# Main app
server {
    listen 443 ssl http2;
    server_name crediflux.com www.crediflux.com;

    ssl_certificate /etc/letsencrypt/live/crediflux.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/crediflux.com/privkey.pem;

    # SSL configuration
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers on;
    ssl_ciphers ECDHE-RSA-AES256-GCM-SHA512:DHE-RSA-AES256-GCM-SHA512;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 10m;

    # Security headers
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Frame-Options "DENY" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-XSS-Protection "1; mode=block" always;

    # Frontend
    location / {
        proxy_pass http://frontend:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Backend API
    location /api {
        proxy_pass http://backend:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Admin
    location /admin {
        proxy_pass http://backend:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    # Static files
    location /static/ {
        alias /var/www/static/;
        expires 30d;
        add_header Cache-Control "public, immutable";
    }

    # Media files
    location /media/ {
        alias /var/www/media/;
        expires 7d;
    }

    # Max upload size
    client_max_body_size 20M;
}

# Tenant subdomains
server {
    listen 443 ssl http2;
    server_name ~^(?<tenant>.+)\.crediflux\.com$;

    ssl_certificate /etc/letsencrypt/live/crediflux.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/crediflux.com/privkey.pem;

    # Same SSL config as above...

    location / {
        proxy_pass http://frontend:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    location /api {
        proxy_pass http://backend:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

### 3. Renovar SSL Automáticamente

```bash
# Agregar a crontab
sudo crontab -e

# Agregar línea:
0 12 * * * /usr/bin/certbot renew --quiet && docker-compose -f /opt/crediflux/docker-compose.prod.yml restart nginx
```

---

## Monitoreo

### 1. Health Checks

```bash
# Crear script de health check
cat > /opt/crediflux/healthcheck.sh << 'EOF'
#!/bin/bash

# Check backend
curl -f http://localhost/api/health/ || exit 1

# Check DB
docker-compose -f docker-compose.prod.yml exec -T db pg_isready || exit 1

# Check Redis
docker-compose -f docker-compose.prod.yml exec -T redis redis-cli ping || exit 1

echo "All services healthy"
EOF

chmod +x /opt/crediflux/healthcheck.sh
```

### 2. Monitoring con Prometheus (opcional)

**docker-compose.prod.yml** (agregar):

```yaml
  prometheus:
    image: prom/prometheus
    volumes:
      - ./docker/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml
      - prometheus_data:/prometheus
    ports:
      - "9090:9090"
    restart: always

  grafana:
    image: grafana/grafana
    ports:
      - "3001:3000"
    volumes:
      - grafana_data:/var/lib/grafana
    restart: always
```

### 3. Alertas por Email

```python
# config/settings/production.py
ADMINS = [
    ('Admin Name', 'admin@crediflux.com'),
]

SERVER_EMAIL = 'server@crediflux.com'
```

---

## Backups

### 1. Backup Automático de PostgreSQL

```bash
# Crear script de backup
cat > /opt/crediflux/backup.sh << 'EOF'
#!/bin/bash

BACKUP_DIR="/opt/crediflux/backups"
DATE=$(date +%Y%m%d_%H%M%S)

mkdir -p $BACKUP_DIR

# Backup completo
docker-compose -f /opt/crediflux/docker-compose.prod.yml exec -T db \
  pg_dump -U crediflux_prod_user crediflux_prod | \
  gzip > $BACKUP_DIR/crediflux_$DATE.sql.gz

# Mantener solo últimos 30 días
find $BACKUP_DIR -name "*.sql.gz" -mtime +30 -delete

# Subir a S3 (opcional)
aws s3 cp $BACKUP_DIR/crediflux_$DATE.sql.gz \
  s3://crediflux-backups/database/

echo "Backup completed: crediflux_$DATE.sql.gz"
EOF

chmod +x /opt/crediflux/backup.sh
```

### 2. Cron para Backups Diarios

```bash
# Agregar a crontab
sudo crontab -e

# Backup diario a las 2 AM
0 2 * * * /opt/crediflux/backup.sh >> /var/log/crediflux/backup.log 2>&1
```

### 3. Restore desde Backup

```bash
# Descargar backup
aws s3 cp s3://crediflux-backups/database/crediflux_20251030_020000.sql.gz .

# Descomprimir
gunzip crediflux_20251030_020000.sql.gz

# Restore
docker-compose -f docker-compose.prod.yml exec -T db \
  psql -U crediflux_prod_user crediflux_prod < crediflux_20251030_020000.sql
```

---

## Actualización de Código

### Deploy de Nueva Versión

Antes de subir, en la Mac: `scripts/release/publicar.sh` publica las entradas de `changelog.d/`
(CHANGELOG, `/novedades`, commit `release: vX.Y.Z` y tag) y luego se empujan rama y tag. Detalle
en [`VPS.md` §8](VPS.md#8-actualizar) y [`changelog.d/README.md`](../../changelog.d/README.md).

```bash
cd /opt/crediflux

# 1. Backup
./backup.sh

# 2. Pull código
git pull origin master
# O checkout a tag específico
git checkout tags/v1.1.0

# 3. Rebuild images
docker-compose -f docker-compose.prod.yml build

# 4. Aplicar migraciones
docker-compose -f docker-compose.prod.yml exec backend python manage.py migrate_schemas

# 5. Colectar estáticos
docker-compose -f docker-compose.prod.yml exec backend python manage.py collectstatic --noinput

# 6. Restart servicios
docker-compose -f docker-compose.prod.yml restart

# 7. Verificar
curl -f https://crediflux.com/api/health/
```

### Zero-Downtime Deploy

```bash
# 1. Build nuevas images con tag
docker-compose -f docker-compose.prod.yml build --parallel

# 2. Scale up con nuevas images
docker-compose -f docker-compose.prod.yml up -d --scale backend=2

# 3. Wait for health checks
sleep 10

# 4. Remove old containers
docker-compose -f docker-compose.prod.yml up -d --remove-orphans
```

---

## Rollback

```bash
# 1. Checkout a versión anterior
git checkout tags/v1.0.0

# 2. Restore DB si es necesario
# (ver sección de Backups)

# 3. Rebuild y restart
docker-compose -f docker-compose.prod.yml build
docker-compose -f docker-compose.prod.yml up -d
```

---

## Supuestos de red que el código asume

Varios controles de seguridad dependen de cómo está montada la red. El código no puede comprobarlo; lo garantiza quien despliega.

### a) Proxies de confianza y `X-Forwarded-For`

- `DRF_NUM_PROXIES` (setting `REST_FRAMEWORK['NUM_PROXIES']`, default `1`, en `config/settings/base.py`) debe ser **exactamente** el número de reverse proxies de confianza delante de Django (p. ej. nginx = 1; Cloudflare + nginx = 2).
- Sin proxy delante (Django expuesto directo) debe ser `0`.
- El proxy de borde debe **sobrescribir** `X-Forwarded-For` con la IP del cliente, no añadir a lo que trae la petición. El ejemplo de nginx de esta guía usa `$proxy_add_x_forwarded_for`, que **añade**; en el proxy de borde usar:

  ```nginx
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Real-IP $remote_addr;
  ```

  (los proxies internos posteriores sí pueden usar `$proxy_add_x_forwarded_for`).
- Si esto no se cumple, los throttles de DRF se agrupan por una IP que elige el atacante (puede evadir los límites o agotar los de otro), y la IP del audit log (`apps/audit/middleware.py`) queda falsificable.
- El bloqueo de login por IP (`apps/users/lockout.py`, 20 fallos / 5 min), el rate limit por IP del login del admin, el throttle de registro de tenants (por IP también para usuarios autenticados) y la IP del audit log usan `apps/core/net.py:client_ip`, que respeta `DRF_NUM_PROXIES` igual que los throttles de DRF: con `N > 0` toma la N-ésima entrada de `X-Forwarded-For` desde la derecha; con `0`, `REMOTE_ADDR`. Por eso `DRF_NUM_PROXIES` debe igualar los proxies reales: con un valor menor, todos los clientes comparten la IP del proxy (20 fallos de cualquiera bloquean el login por IP a todos); con uno mayor, el cliente elige su IP. El límite por cuenta (5 fallos) no depende de la IP.
- El throttle de registro de tenants (`DRF_THROTTLE_TENANT_REGISTRATION`) identifica al cliente con `apps/core/net.py:client_network_key`: la dirección IPv4 tal cual o la red IPv6 **/56** completa. `MAX_TENANTS_PER_IP_PER_DAY` (y el tope de pendientes por red) usa `client_registration_key`, que agrupa más: la IPv4 tal cual o la red IPv6 **/48** (todas las direcciones de esa red comparten un único presupuesto; en ambos casos una IPv4 mapeada `::ffff:a.b.c.d` cuenta como esa IPv4).
  - Clientes IPv4 que llegan por NAT64 (`64:ff9b::/96`, o el prefijo NAT64 propio del operador) caen todos en una misma /56 (y /48) y comparten un único presupuesto de registro. Falla del lado seguro (se rechaza antes, no se regala capacidad); si muchos prospectos legítimos llegan así, subir `MAX_TENANTS_PER_IP_PER_DAY`.

### b) Puerto de Postgres

- Nunca publicar el puerto de Postgres fuera de `127.0.0.1` en ningún compose. El `docker-compose.yml` de desarrollo usa `"127.0.0.1:5433:5432"`.
- En producción lo correcto es no publicarlo (el backend llega por la red interna `db:5432`).
- Pendiente: `docker-compose.sweetmediabox.yml` aún publica `"5434:5432"` en todas las interfaces (también Redis `6381`, Mailhog `1625/8625`). Cambiarlo a `127.0.0.1:` o quitar el `ports:`.

### c) WhatsApp: una Meta App / número por tenant

- Cada tenant tiene su propia Meta App y su propio `phone_number_id`. No compartir un número entre tenants.
- `Tenant.whatsapp_phone_id` es único en BD (migración `tenants 0015`).
- El webhook resuelve el tenant por el `phone_number_id` del payload, verifica la firma con el `whatsapp_app_secret` **de ese tenant** (sin secreto configurado, rechaza) y descarta cualquier `change` cuyo `metadata.phone_number_id` no coincida con el del tenant (`apps/communications/webhooks/`).

---

## Checklist de despliegue de la remediación de seguridad

Pasos de operador que exige la rama `claude/security-remediation`. Hacerlos en el despliegue que la incluya.

### Antes de desplegar

- **Base de datos**: definir `DATABASE_URL` o `DB_PASSWORD`. `config/settings/production.py` lanza `ImproperlyConfigured` si no hay contraseña (ya no hay default). En `DATABASE_URL`, codificar en porcentaje `@ : / #` de la contraseña (`@` → `%40`, `:` → `%3A`, `/` → `%2F`, `#` → `%23`).
- **Proxies**: `DRF_NUM_PROXIES` según la sección anterior.
- **Límites** (opcionales; defaults en `config/settings/base.py` y `apps/core/media_views.py`):

  | Variable / setting | Default | Qué limita |
  |---|---|---|
  | `DRF_THROTTLE_TENANT_REGISTRATION` | `3/hour` | registro de tenants por cliente (IPv4 o red IPv6 /56) |
  | `DRF_THROTTLE_VALIDATE_RNC` | `10/minute` | consultas a `validate-rnc` |
  | `DRF_THROTTLE_CEDULA_LOOKUP` | `30/minute` | consultas al Padrón JCE (`validate-cedula`) por usuario |
  | `DRF_THROTTLE_CEDULA_LOOKUP_DAY` | `300/day` | tope diario de consultas al Padrón JCE por usuario |
  | `DRF_THROTTLE_CEDULA_LOOKUP_TENANT_DAY` | `2000/day` | tope diario de consultas al Padrón JCE por financiera (todas sus cuentas) |
  | `DRF_THROTTLE_VERIFY_EMAIL_SEND` | `5/hour` | peticiones de enlace de verificación (`verify-email/send`) por cliente (IPv4 o red IPv6 /56) |
  | `VERIFY_EMAIL_SEND_COOLDOWN` | `600` (s) | correos de verificación al mismo usuario (enfriamiento silencioso: la respuesta no cambia) |
  | `DRF_THROTTLE_PASSWORD_RESET_REQUEST` | `5/hour` | peticiones de enlace de reset de contraseña (`password-reset/request`) por cliente (IPv4 o red IPv6 /56) |
  | `PASSWORD_RESET_REQUEST_COOLDOWN` | `600` (s) | correos de reset de contraseña al mismo usuario (enfriamiento silencioso: la respuesta no cambia) |
  | `MAX_TENANTS_PER_DAY` | `20` | intentos de aprovisionamiento de tenants por día (global; cuentan también los que se revierten) |
  | `MAX_TENANTS_PER_IP_PER_DAY` | `2` | intentos de aprovisionamiento por cliente (dirección IPv4 o red IPv6 /48) y día (se cobra antes que el global) |
  | `MEDIA_SIGNED_URL_MAX_AGE` | `3600` (s) | vida de las URLs firmadas de media |

  `MEDIA_SIGNED_URL_MAX_AGE` es un setting de Django (se lee con `getattr`), no una variable de entorno: para cambiarlo hay que añadirlo al settings.
- **Política de préstamos por tenant**: ahora se aplica en el backend. Defaults del modelo (`apps/tenants/models.py`): `require_id_document=True`, `require_disbursement_approval=True`, `max_interest_rate=36.00` (tasa **anual**). Se compara contra la tasa **mensual** del préstamo × 12, así que con el default se rechaza un préstamo al 5 % mensual (60 % anual). La migración `tenants 0017` pone a **todos los tenants existentes** una política permisiva (montos 0–100,000,000, tasa anual 0–600 %, plazo 1–600 meses, 99 préstamos activos por cliente, sin requisitos de cédula, garante, garantía, score ni aprobación de desembolso): los tenants existentes conservan su comportamiento previo; revisar y endurecer la política por tenant en Configuración. Los defaults estrictos sólo aplican a tenants nuevos.
- **Frontend**: desplegar a la vez los cambios de frontend de la Task 22 (la regeneración de códigos de respaldo envía `code`; logout al recibir `401 token_revoked`; las URLs firmadas de media caducan a la hora). El frontend anterior no funciona bien con este backend.
- **`VITE_APP_URL`** (se incrusta en el build del frontend): debe tener el mismo host que `FRONTEND_URL` del backend. Ahí aterrizan las redirecciones genéricas (p. ej. una confirmación de correo inválida), y el frontend usa ese host para decir "pídelo desde la dirección de tu empresa" en `/login?verified=invalid` y `/verify-email/resend`. El default de `frontend/Dockerfile` y `docker-compose.frontend.yml` es una IP de desarrollo: sobrescribirlo en el build de producción.
- **Sentry**: con `SENTRY_DSN`, revisar que ningún `logger.exception` de rutas que arman enlaces con token publique variables locales; los envíos de reset y verificación sólo registran el tipo de la excepción.

### Durante el despliegue

- Migraciones nuevas en esta rama: `billing 0005`, `loans 0021`, `tenants 0015`, `0016` y `0017`, `users 0007` y `0008`.

  ```bash
  docker compose -f docker-compose.prod.yml exec backend python manage.py migrate_schemas
  ```

- `tenants 0015` pone `NULL` en `whatsapp_phone_id` duplicados (se queda con el tenant de id más alto) y deja un `warning` con los schemas afectados. Revisar el log del migrate y reconfigurar esos tenants.

### Después de desplegar

- **Sesiones**: los JWT quedan ligados a `password_changed_at` (claim `pwd_ts`). Los tokens emitidos antes no lo llevan, así que **todos los usuarios tendrán que volver a iniciar sesión una vez**. Avisar.
- **Enlaces de verificación de correo**: desde la ronda 32 la verificación usa su propio generador de tokens. Los enlaces de verificación enviados antes del despliegue dejan de verificar, pero siguen sirviendo como token de reseteo de contraseña hasta `PASSWORD_RESET_TIMEOUT` (3 días por defecto). El hallazgo queda cerrado del todo pasado ese plazo; para cerrarlo antes, bajar `PASSWORD_RESET_TIMEOUT` temporalmente (también acorta los enlaces de reseteo legítimos).
- **Enlaces de reseteo de contraseña**: desde la ronda 33, `password-reset/request` sólo envía el enlace si se pide desde el host del tenant del usuario (un usuario sin tenant, desde el host público), igual que `verify-email/send`. Pedirlo desde otro host responde lo mismo pero no envía nada. La pantalla `/forgot-password` del frontend ya corre en el host del tenant.
- **Caché de RNC**: cambió el formato de la caché (una clave por RNC). Hasta recargarla, `validate-rnc` responde `503`. Recargar ya:

  ```bash
  docker compose -f docker-compose.prod.yml exec backend python manage.py update_rnc_database --force
  ```

  o esperar a la tarea periódica de Celery (`apps.core.tasks.update_rnc_database`, programada con `setup_periodic_tasks`).
- **S3** (si `USE_S3=True`): los objetos nuevos de media se suben privados (`AWS_DEFAULT_ACL = 'private'`) y los estáticos con `PublicStaticS3Storage` (`public-read`). Los objetos de media que ya estaban en el bucket conservan su ACL antigua: pasarlos a privado una vez, p. ej.:

  ```bash
  aws s3 cp s3://$AWS_STORAGE_BUCKET_NAME/<prefijo-media>/ s3://$AWS_STORAGE_BUCKET_NAME/<prefijo-media>/ \
    --recursive --acl private --metadata-directive COPY
  ```

  Ojo: con la configuración actual media y estáticos comparten `AWS_LOCATION = 'static'`, así que no hay un prefijo que separe solo media; no aplicar `--acl private` a ciegas sobre `static/` o se rompen los estáticos (si pasa, volver a ponerlos en `public-read`). Revisar también *Object Ownership* / *Block Public Access* del bucket: con `BucketOwnerEnforced` las ACL se ignoran y la privacidad depende de la bucket policy.
- **Superusuario inicial**: `admin@crediflux.com`, creado por el `setup_initial_tenant.py` antiguo, conserva la contraseña antigua (conocida). **Rotarla.** El script nuevo lee `INITIAL_SUPERUSER_PASSWORD` o, si no está, genera una y la imprime una sola vez.

### Pendiente (follow-up)

- **Alta de tenants (#38)**: el aprovisionamiento (CREATE SCHEMA + migraciones) sigue siendo síncrono dentro de la petición de registro; sólo lo acotan el throttle por IP y `MAX_TENANTS_PER_DAY`.
- Falta limpiar los tenants abandonados (no verificados) y pasar el aprovisionamiento a una tarea asíncrona; queda como follow-up.

---

## Troubleshooting en Producción

### Ver Logs

```bash
# Todos los servicios
docker-compose -f docker-compose.prod.yml logs --tail=100 -f

# Servicio específico
docker-compose -f docker-compose.prod.yml logs -f backend

# Logs de Django
tail -f /var/log/crediflux/django.log

# Logs de Nginx
docker-compose -f docker-compose.prod.yml logs -f nginx
```

### Verificar Recursos

```bash
# Uso de Docker
docker stats

# Espacio en disco
df -h

# Memoria
free -h

# Conexiones de DB
docker-compose -f docker-compose.prod.yml exec db \
  psql -U crediflux_prod_user -c "SELECT count(*) FROM pg_stat_activity;"
```

---

**Última actualización**: 2025-10-30
