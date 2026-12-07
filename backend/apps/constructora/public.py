"""API pública del módulo Constructora: la web de la constructora consulta la disponibilidad y
envía solicitudes de información (prospectos).

Sin usuario: la autoriza la clave pública del tenant (`X-CrediFlux-Key`) y el navegador sólo la
puede llamar desde los orígenes que el tenant configuró (CORS, `cors_allows_public_api`). Nunca
devuelve compradores, ventas ni montos cobrados, ni distingue `bloqueada` de `vendida`.
"""
import hmac
from urllib.parse import urlparse

from django.conf import settings
from django.db import connection
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status
from rest_framework.exceptions import AuthenticationFailed, NotAuthenticated
from rest_framework.parsers import JSONParser
from rest_framework.permissions import BasePermission
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView

from apps.core.media import signed_media_url
from apps.core.net import client_network_key
from apps.core.permissions import ModuleEnabled

from .leads import create_inquiry
from .models import ConstructoraSettings, Project, Unit
from .serializers import PublicInquirySerializer

PUBLIC_PREFIX = '/api/public/v1/'
KEY_HEADER = 'X-CrediFlux-Key'
INVALID_KEY = 'Clave pública inválida.'
MODULE = 'constructora'


def _public_settings(request):
    """`(public_key, allowed_origins)` del schema activo, leídos una vez por petición y sin crear la fila.

    Se guarda en el `HttpRequest` de Django: el receptor de CORS y el permiso lo comparten.
    """
    django_request = getattr(request, '_request', request)
    cached = getattr(django_request, '_constructora_public_settings', None)
    if cached is None:
        row = ConstructoraSettings.objects.filter(singleton=1).values('public_key', 'allowed_origins').first()
        row = row or {'public_key': '', 'allowed_origins': []}
        cached = (row['public_key'] or '', list(row['allowed_origins'] or []))
        django_request._constructora_public_settings = cached
    return cached


# ---------------------------------------------------------------------------
# Autorización, throttles y CORS
# ---------------------------------------------------------------------------


class HasPublicKey(BasePermission):
    """La cabecera `X-CrediFlux-Key` es la clave pública vigente del tenant del host; si no, 401.

    Sin clave generada (cadena vacía) nada pasa, tampoco una cabecera vacía.
    """

    def has_permission(self, request, view):
        provided = request.headers.get(KEY_HEADER)
        if not provided:
            raise NotAuthenticated(INVALID_KEY)
        expected, _ = _public_settings(request)
        if not expected or not hmac.compare_digest(
            expected.encode('utf-8'), provided.encode('utf-8', 'surrogatepass'),
        ):
            raise AuthenticationFailed(INVALID_KEY)
        return True


class _RateFromSettings(SimpleRateThrottle):
    default_rate = None

    def get_rate(self):
        # Se lee en cada petición (no al importar) para respetar override_settings.
        return api_settings.DEFAULT_THROTTLE_RATES.get(self.scope, self.default_rate)


class PublicKeyThrottle(_RateFromSettings):
    """Tope por clave: todo el tráfico del tenant (todas las IP) cuenta junto."""

    scope = 'public_api_key'
    default_rate = '600/minute'

    def get_cache_key(self, request, view):
        return self.cache_format % {'scope': self.scope, 'ident': connection.schema_name}


class PublicIPThrottle(_RateFromSettings):
    """Tope por cliente (IPv4 o red IPv6 /56, respetando NUM_PROXIES) dentro de cada tenant.

    El schema va en la identidad: un visitante de dos constructoras no comparte el tope.
    """

    scope = 'public_api_ip'
    default_rate = '60/minute'

    def get_cache_key(self, request, view):
        ident = f'{connection.schema_name}:{client_network_key(request)}'
        return self.cache_format % {'scope': self.scope, 'ident': ident}


class PublicInquiryThrottle(PublicIPThrottle):
    """Tope por cliente para enviar solicitudes desde la web."""

    scope = 'public_inquiry_ip'
    default_rate = '5/hour'


class PublicInquiryTenantThrottle(_RateFromSettings):
    """Techo de solicitudes por tenant y día: todas las IP cuentan juntas (identidad = schema)."""

    scope = 'public_inquiry_tenant'
    default_rate = '1000/day'

    def get_cache_key(self, request, view):
        return self.cache_format % {'scope': self.scope, 'ident': connection.schema_name}


def _own_origins(request, tenant) -> set:
    """Orígenes de la propia app del tenant: cada uno de sus dominios, en `http` y `https`, y con el
    puerto de `FRONTEND_URL` si lo trae (desarrollo: `http://tenant.localhost:3000`).

    Se calcula una vez por petición (se guarda en el `HttpRequest`, como `_public_settings`).
    """
    django_request = getattr(request, '_request', request)
    cached = getattr(django_request, '_constructora_own_origins', None)
    if cached is None:
        port = urlparse(getattr(settings, 'FRONTEND_URL', '') or '').port
        cached = set()
        for domain in tenant.domains.values_list('domain', flat=True):
            for scheme in ('http', 'https'):
                cached.add(f'{scheme}://{domain}')
                if port:
                    cached.add(f'{scheme}://{domain}:{port}')
        django_request._constructora_own_origins = cached
    return cached


def cors_allows_public_api(sender, request, **kwargs) -> bool:
    """Receptor de `corsheaders.signals.check_request_enabled`.

    Abre CORS sólo en `/api/public/v1/`, si el tenant del host tiene el módulo y el `Origin` está
    en sus `allowed_origins` (normalizados como los manda el navegador) o es la propia app del
    tenant (`_own_origins`, sin configurar nada). La clave se sigue exigiendo. El preflight no lleva clave.
    """
    if not request.path_info.startswith(PUBLIC_PREFIX):
        return False
    tenant = getattr(request, 'tenant', None)
    if tenant is None or not tenant.has_module(MODULE):
        return False
    origin = request.headers.get('origin')
    if not origin:
        return False
    _, allowed = _public_settings(request)
    return origin in allowed or origin in _own_origins(request, tenant)


class PublicBaseView(APIView):
    """Base de las vistas públicas: sin usuario, clave pública, throttles propios y `no-store`.

    Orden: módulo (404) → tope por IP → clave (401) → tope por clave y los de la vista. DRF
    revisa los permisos antes que los throttles; el tope por IP va antes de la clave para que
    una ráfaga sin clave o con una clave mala también termine en 429. Cada petición cuenta una
    sola vez: `ip_throttle_classes` no está en `throttle_classes`.
    """

    authentication_classes = []
    permission_classes = [ModuleEnabled.de(MODULE), HasPublicKey]
    ip_throttle_classes = [PublicIPThrottle]
    throttle_classes = [PublicKeyThrottle]

    def check_permissions(self, request):
        for permission in self.get_permissions():
            if isinstance(permission, HasPublicKey):
                self._check_ip_throttles(request)
            if not permission.has_permission(request, self):
                self.permission_denied(
                    request,
                    message=getattr(permission, 'message', None),
                    code=getattr(permission, 'code', None),
                )

    def _check_ip_throttles(self, request):
        self._check_throttle_group(request, self.ip_throttle_classes)

    def _check_throttle_group(self, request, classes):
        waits = []
        for throttle in (cls() for cls in classes):
            if not throttle.allow_request(request, self):
                waits.append(throttle.wait())
        if waits:
            self.throttled(request, max((w for w in waits if w is not None), default=None))

    def get_authenticate_header(self, request):
        # Con un esquema declarado, DRF responde 401 (no 403) a NotAuthenticated/AuthenticationFailed.
        return 'CrediFlux-Key'

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'no-store'
        return response


# ---------------------------------------------------------------------------
# Serializers (campos listados uno por uno)
# ---------------------------------------------------------------------------


def _file_url(field_file, context):
    name = getattr(field_file, 'name', None)
    if not field_file or not name:
        return None
    return context['request'].build_absolute_uri(signed_media_url(name, connection.schema_name))


class PublicProjectSerializer(serializers.Serializer):
    code = serializers.CharField()
    name = serializers.CharField()
    location = serializers.CharField()
    currency = serializers.CharField()
    delivery_date = serializers.DateField()
    photo_url = serializers.SerializerMethodField()
    photos = serializers.SerializerMethodField()
    units_total = serializers.IntegerField()
    units_available = serializers.IntegerField()

    def get_photo_url(self, project):
        return _file_url(project.photo, self.context)

    def get_photos(self, project):
        # Galería en orden; `_projects_on_sale` la precarga (sin consulta por proyecto).
        return [_file_url(photo.image, self.context) for photo in project.photos.all()]


class PublicUnitSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    building = serializers.CharField(source='building.name')
    floor = serializers.IntegerField()
    number = serializers.CharField()
    type = serializers.CharField(source='unit_type.name')
    area_m2 = serializers.DecimalField(max_digits=8, decimal_places=2)
    bedrooms = serializers.IntegerField(source='unit_type.bedrooms')
    bathrooms = serializers.DecimalField(source='unit_type.bathrooms', max_digits=3, decimal_places=1)
    status = serializers.SerializerMethodField()
    price = serializers.SerializerMethodField()
    currency = serializers.SerializerMethodField()
    thumbnail_url = serializers.SerializerMethodField()
    floor_plan_url = serializers.SerializerMethodField()

    def get_status(self, unit):
        # Bloqueada y vendida salen igual: la web no debe saber cuál es cuál.
        return 'disponible' if unit.status == Unit.Status.DISPONIBLE else 'no_disponible'

    def get_price(self, unit):
        if not self.context['project'].publish_price:
            return None
        return f'{unit.list_price.amount:.2f}'

    def get_currency(self, unit):
        return self.context['project'].currency

    def get_thumbnail_url(self, unit):
        return _file_url(unit.photo or unit.unit_type.thumbnail, self.context)

    def get_floor_plan_url(self, unit):
        return _file_url(unit.effective_floor_plan, self.context)


# ---------------------------------------------------------------------------
# Vistas
# ---------------------------------------------------------------------------


def _projects_on_sale():
    return Project.objects.filter(status=Project.Status.EN_VENTA).prefetch_related('photos').annotate(
        units_total=Count('buildings__units'),
        units_available=Count('buildings__units', filter=Q(buildings__units__status=Unit.Status.DISPONIBLE)),
    )


class PublicProjectListView(PublicBaseView):
    """Proyectos en venta con el total de unidades y las disponibles."""

    def get(self, request):
        serializer = PublicProjectSerializer(_projects_on_sale(), many=True, context={'request': request})
        return Response(serializer.data)


class PublicProjectUnitsView(PublicBaseView):
    """Unidades de un proyecto en venta (el código no distingue mayúsculas)."""

    def get(self, request, code):
        project = get_object_or_404(_projects_on_sale(), code=code.strip().upper())
        units = (
            Unit.objects.filter(building__project=project)
            .select_related('building', 'unit_type')
            .order_by('building__name', 'floor', 'number')
        )
        context = {'request': request, 'project': project}
        return Response({
            'project': PublicProjectSerializer(project, context=context).data,
            'units': PublicUnitSerializer(units, many=True, context=context).data,
        })


HONEYPOT_FIELD = 'website'
INQUIRY_RECEIVED = {'detail': 'Solicitud recibida.'}


class PublicInquiryView(PublicBaseView):
    """Solicitud de información de la web: crea un prospecto y avisa al equipo.

    Siempre responde lo mismo (201 `Solicitud recibida.`), sin el id del prospecto: también si
    se llenó el campo trampa `website` (no crea nada) o si repite otra reciente (Q6, Q7).
    """

    parser_classes = [JSONParser]  # multipart/form → 415
    throttle_classes = [PublicKeyThrottle, PublicInquiryThrottle]
    # El techo por tenant se mira al final y sólo si los demás topes dejaron pasar: lo que ya
    # rechazó el tope por IP no gasta el techo de todos.
    tenant_throttle_classes = [PublicInquiryTenantThrottle]

    def check_throttles(self, request):
        super().check_throttles(request)
        self._check_throttle_group(request, self.tenant_throttle_classes)

    def post(self, request, code):
        project = get_object_or_404(Project.objects.filter(status=Project.Status.EN_VENTA), code=code.strip().upper())
        if not hasattr(request.data, 'get'):
            return Response(
                {'detail': 'El cuerpo de la petición debe ser un objeto JSON.'}, status=status.HTTP_400_BAD_REQUEST,
            )
        if str(request.data.get(HONEYPOT_FIELD) or '').strip():
            return Response(INQUIRY_RECEIVED, status=status.HTTP_201_CREATED)
        serializer = PublicInquirySerializer(data=request.data, context={'project': project})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        create_inquiry(
            project=project, unit=data['unit'], name=data['name'], phone=data['phone'], email=data['email'],
            message=data['message'], origin=request.headers.get('Origin', ''),
        )
        return Response(INQUIRY_RECEIVED, status=status.HTTP_201_CREATED)
