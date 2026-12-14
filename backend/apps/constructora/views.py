"""Vistas del módulo Constructora: inventario, ventas e impresos."""
import json
import mimetypes
import os
from datetime import date as date_cls
from datetime import timedelta
from decimal import Decimal

from django.db import IntegrityError, connection, transaction
from django.utils import timezone
from django.contrib.auth import get_user_model
from django.core.exceptions import ObjectDoesNotExist
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.files.base import ContentFile
from django.db.models import Count, DecimalField, F, Max, Min, Prefetch, Q, Sum, Value
from django.utils.dateparse import parse_date
from django.db.models.functions import Coalesce
from django.http import FileResponse, Http404, HttpResponse
from django.shortcuts import get_object_or_404
from djmoney.money import Money
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.renderers import BaseRenderer, JSONRenderer
from rest_framework.response import Response
from rest_framework.views import APIView

import django_filters
from apps.audit.models import AuditLog
from apps.cashbox.services import find_open_session
from apps.core.media import signed_media_url
from apps.core.permissions import ModuleEnabled
from apps.users.authz import MENSAJE_DENEGADO, ViewPermissionRequired, has_perm
from apps.users.totp_authorization import authorize_with_totp

from . import exports, printouts
from .commissions import (
    CommissionError,
    cancel_commission,
    check_pay,
    check_pay_batch,
    mark_earned,
    pay_commission,
    pay_commissions_batch,
    set_amount,
)
from .models import (
    Building,
    Commission,
    ConstructoraSettings,
    ExchangeRate,
    Lead,
    PaymentAllocation,
    PlanItem,
    Project,
    ProjectPhoto,
    Sale,
    SaleNotification,
    SalePayment,
    SellerProfile,
    Unit,
    UnitType,
)
from .drafts import DraftError, create_draft, drafts_for
from .holds import configured_hold_days, expired_sales, releasable_count
from .inventory import BulkUnitsError, bulk_create_units
from .notifications import (
    BALANCE_CLOSED,
    BALANCE_COOLDOWN,
    balance_channels,
    claim_balance_cooldown,
    send_balance,
)
from .payments import VENTA_ENTREGADA, PaymentError, clear_voucher, register_payment, set_voucher, void_payment
from .payments import confirm_deposit as confirm_payment_deposit
from .plan import PlanLine
from .rates import PAIR, credit_visible, rate_for
from .replan import ReplanError, ReplanWarnings, Tramo, apply_replan, preview_replan
from .sales import (
    ARREARS_STATUSES,
    MIN_DATE,
    MIN_DATE_MESSAGE,
    ONGOING_STATUSES,
    SOLD_STATUSES,
    SaleError,
    _tenant,
    cancel_sale,
    check_cancelable,
    create_sale,
    initial_for,
    mark_delivered,
    set_co_buyer,
    set_promise_signed,
)
from .serializers import (
    PROJECT_SETTINGS_FIELDS,
    ConstructoraSettingsSerializer,
    PromisePreviewSerializer,
    ExchangeRateSerializer,
    BuildingSerializer,
    BulkUnitsSerializer,
    CommissionAmountSerializer,
    CommissionBatchPaySerializer,
    CommissionPaySerializer,
    CommissionReasonSerializer,
    CoBuyerSerializer,
    CommissionSerializer,
    LeadSerializer,
    NotifyBuyerSerializer,
    PlanParamsSerializer,
    PlanPreviewLineSerializer,
    PlanRevisionSerializer,
    ProjectPhotoUploadSerializer,
    ProjectSerializer,
    ProjectPhotoSerializer,
    PromiseSignedSerializer,
    ReplanSerializer,
    SaleCancelSerializer,
    SaleCreateSerializer,
    SaleDetailSerializer,
    SaleDraftSerializer,
    SaleNotificationSerializer,
    SalePaymentCreateSerializer,
    SalePaymentSerializer,
    SaleSerializer,
    SellerProfileSerializer,
    SendBalanceSerializer,
    UnitSerializer,
    UnitTypeSerializer,
)
from .settings_api import get_settings, locked_settings, rotate_public_key

PERMISSION_CLASSES = [IsAuthenticated, ModuleEnabled.de('constructora'), ViewPermissionRequired]
SALES_VIEW = 'constructora.sales.view'
SALES_CREATE = 'constructora.sales.create'
SALES_CANCEL = 'constructora.sales.cancel'
SALES_EDIT_PLAN = 'constructora.sales.edit_plan'
PAYMENTS_CREATE = 'constructora.payments.create'
PAYMENTS_CONFIRM_DEPOSIT = 'constructora.payments.confirm_deposit'
PAYMENTS_VOID = 'constructora.payments.void'
SETTINGS = 'constructora.settings'
LEADS_VIEW = 'constructora.leads.view'
LEADS_MANAGE = 'constructora.leads.manage'
COMMISSIONS_VIEW = 'constructora.commissions.view'
COMMISSIONS_MANAGE = 'constructora.commissions.manage'

VIEW = 'constructora.projects.view'
MANAGE = 'constructora.projects.manage'

CRUD_CODES = {
    'list': VIEW,
    'retrieve': VIEW,
    'create': MANAGE,
    'update': MANAGE,
    'partial_update': MANAGE,
    'destroy': MANAGE,
}


class InventoryViewSet(viewsets.ModelViewSet):
    """Base: auditoría de autor y permisos del inventario."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = CRUD_CODES

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user, updated_by=self.request.user)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


def _audit_value(value):
    """Decimal → texto para el JSON del AuditLog; lo demás tal cual."""
    return str(value) if isinstance(value, Decimal) else value


def _overdue_q(item, sale):
    """Ítems cobrables vencidos y con pendiente de una venta `separada` o `activa`.

    `item` y `sale` son los prefijos de la ruta hasta el ítem (`'items__'`) y hasta la venta (`'sale__'`).
    """
    return Q(**{
        f'{sale}status__in': ARREARS_STATUSES,
        f'{item}due_date__lt': timezone.localdate(),
        f'{item}amount__gt': F(f'{item}paid_amount'),
    }) & ~Q(**{f'{item}kind': PlanItem.Kind.ENTREGA})


MAX_PROJECT_PHOTOS = 12
PHOTO_ID_URL = (
    r'photos/(?P<photo_id>[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
)
TOO_MANY_PHOTOS = f'Un proyecto admite como máximo {MAX_PROJECT_PHOTOS} fotos en la galería.'


def _open_holds():
    """Separación viva de cada unidad (0 o 1 venta), en una sola consulta: ver `UnitSerializer._hold_sale`."""
    return Prefetch('sales', queryset=Sale.objects.filter(status=Sale.Status.SEPARADA), to_attr='open_holds')


class ProjectViewSet(InventoryViewSet):
    queryset = Project.objects.all()
    serializer_class = ProjectSerializer
    permission_codes = {
        **CRUD_CODES, 'units': VIEW, 'summary': VIEW,
        'photos': {'GET': VIEW, 'POST': MANAGE}, 'photo_detail': MANAGE, 'photos_reorder': MANAGE,
    }

    def get_queryset(self):
        qs = super().get_queryset()
        # La galería va en la respuesta de la lista y el detalle; el mapa de unidades y el resto no la usan.
        if self.action in ('list', 'retrieve', 'create', 'update', 'partial_update'):
            qs = qs.prefetch_related('photos')
        return qs

    def _check_settings_fields(self, request):
        """Publicación, avisos y comisión sólo los cambia quien tiene `constructora.settings`.
        Basta con mandar el campo (aunque traiga el valor que ya tiene) para exigirlo."""
        if not _body_is_object(request):
            return
        if any(campo in request.data for campo in PROJECT_SETTINGS_FIELDS) and not has_perm(request.user, SETTINGS):
            raise PermissionDenied({'detail': MENSAJE_DENEGADO, 'required_permission': SETTINGS})

    def create(self, request, *args, **kwargs):
        self._check_settings_fields(request)
        return super().create(request, *args, **kwargs)

    def update(self, request, *args, **kwargs):
        self._check_settings_fields(request)
        return super().update(request, *args, **kwargs)

    def perform_update(self, serializer):
        """Guarda y, si cambió algún campo de configuración, lo audita en la misma transacción."""
        with transaction.atomic():
            locked = Project.objects.select_for_update().get(pk=serializer.instance.pk)
            old = {campo: getattr(locked, campo) for campo in PROJECT_SETTINGS_FIELDS}
            project = serializer.save(updated_by=self.request.user)
            changes = {
                campo: {'old': _audit_value(old[campo]), 'new': _audit_value(getattr(project, campo))}
                for campo in PROJECT_SETTINGS_FIELDS
                if old[campo] != getattr(project, campo)
            }
            if changes:
                AuditLog.log(
                    tenant=_tenant(),
                    user=self.request.user,
                    action='config_change',
                    model_name='Project',
                    object_id=project.pk,
                    object_repr=str(project),
                    changes=changes,
                )

    def perform_destroy(self, instance):
        if Unit.objects.filter(building__project=instance).exists():
            raise ValidationError({'detail': 'El proyecto tiene unidades; no se puede eliminar.'})
        instance.delete()

    @action(detail=True, methods=['get'], pagination_class=None)
    def units(self, request, pk=None):
        """Mapa del proyecto: todas las unidades con edificio, piso, tipo y estado."""
        project = self.get_object()
        unidades = (
            Unit.objects.filter(building__project=project)
            .select_related('building__project', 'unit_type').prefetch_related(_open_holds())
        )
        return Response(UnitSerializer(unidades, many=True, context={'request': request}).data)

    # --- Galería de fotos ------------------------------------------------------------------

    def _photo_context(self):
        return self.get_serializer_context()

    @action(detail=True, methods=['get', 'post'], pagination_class=None)
    def photos(self, request, pk=None):
        """GET: la galería en orden. POST (multipart `image` + `caption`): agrega una foto al final.

        Máximo 12 por proyecto (400 `demasiadas_fotos`). Si el proyecto no tiene portada, la primera
        foto se copia como `Project.photo`; con portada, no se toca.
        """
        project = self.get_object()
        if request.method == 'GET':
            return Response(ProjectPhotoSerializer(project.photos.all(), many=True, context=self._photo_context()).data)
        serializer = ProjectPhotoUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        with transaction.atomic():
            locked = Project.objects.select_for_update().get(pk=project.pk)
            current = locked.photos.aggregate(n=Count('pk'), last=Max('order'))
            if current['n'] >= MAX_PROJECT_PHOTOS:
                return Response({'detail': TOO_MANY_PHOTOS, 'code': 'demasiadas_fotos'}, status=status.HTTP_400_BAD_REQUEST)
            upload = data['image']
            cover = None
            if not locked.photo:
                cover = ContentFile(upload.read(), name=upload.name)
                upload.seek(0)
            photo = ProjectPhoto.objects.create(
                project=locked, image=upload, caption=data.get('caption', ''),
                order=0 if current['last'] is None else current['last'] + 1,
                created_by=request.user, updated_by=request.user,
            )
            if cover is not None:
                # Copia propia: borrar la foto de la galería no deja la portada sin archivo.
                locked.photo.save(upload.name, cover, save=False)
                locked.updated_by = request.user
                locked.save(update_fields=['photo', 'updated_by', 'updated_at'])
        return Response(
            ProjectPhotoSerializer(photo, context=self._photo_context()).data, status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['post'], url_path='photos/reorder', pagination_class=None)
    def photos_reorder(self, request, pk=None):
        """`{ids: [...]}`: nuevo orden de la galería; debe traer exactamente las fotos del proyecto."""
        project = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        ids = request.data.get('ids')
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
            raise ValidationError({'detail': 'Indique `ids`: la lista de fotos en el nuevo orden.', 'code': 'orden_invalido'})
        with transaction.atomic():
            Project.objects.select_for_update().get(pk=project.pk)
            photos = {str(p.pk): p for p in project.photos.select_for_update()}
            if len(ids) != len(set(ids)) or set(ids) != set(photos):
                raise ValidationError({
                    'detail': 'La lista debe traer exactamente las fotos del proyecto, sin repetir.',
                    'code': 'orden_invalido',
                })
            for position, photo_id in enumerate(ids):
                photo = photos[photo_id]
                if photo.order != position:
                    photo.order = position
                    photo.updated_by = request.user
                    photo.save(update_fields=['order', 'updated_by', 'updated_at'])
        ordered = ProjectPhoto.objects.filter(project=project)
        return Response(ProjectPhotoSerializer(ordered, many=True, context=self._photo_context()).data)

    @action(detail=True, methods=['patch', 'delete'], url_path=PHOTO_ID_URL, pagination_class=None)
    def photo_detail(self, request, pk=None, photo_id=None):
        """PATCH: cambia el pie de la foto. DELETE: la quita (su archivo se borra al confirmar).

        Borrar la foto que sirvió de portada no cambia `Project.photo`: la portada es un archivo aparte.
        """
        project = self.get_object()
        photo = get_object_or_404(ProjectPhoto, pk=photo_id, project=project)
        if request.method == 'DELETE':
            photo.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        if not _body_is_object(request):
            return _not_an_object()
        serializer = ProjectPhotoSerializer(photo, data=request.data, partial=True, context=self._photo_context())
        serializer.is_valid(raise_exception=True)
        serializer.save(updated_by=request.user)
        return Response(serializer.data)

    @action(detail=False, methods=['get'], pagination_class=None)
    def summary(self, request):
        """Una fila por proyecto: unidades por estado y, con `sales.view`, lo vendido, lo por cobrar y el atraso.

        Todo con agregados (cuatro consultas sin importar cuántos proyectos haya). Las ventas
        canceladas y los borradores no cuentan; el atraso es de ventas `separada` o `activa`.
        """
        proyectos = list(Project.objects.order_by('name').values('pk', 'currency'))
        disponible = Q(status=Unit.Status.DISPONIBLE)
        unidades = {
            row['building__project_id']: row
            for row in Unit.objects.order_by().values('building__project_id').annotate(
                total=Count('pk'),
                disponible=Count('pk', filter=disponible),
                bloqueada=Count('pk', filter=Q(status=Unit.Status.BLOQUEADA)),
                vendida=Count('pk', filter=Q(status=Unit.Status.VENDIDA)),
                min_price=Min('list_price', filter=disponible),
            )
        }
        con_ventas = has_perm(request.user, SALES_VIEW)
        ventas = items = {}
        if con_ventas:
            ventas = {
                row['unit__building__project_id']: row
                for row in Sale.objects.filter(status__in=SOLD_STATUSES).order_by()
                .values('unit__building__project_id').annotate(
                    sold=Sum('agreed_price'), active=Count('pk', filter=Q(status__in=ONGOING_STATUSES)),
                )
            }
            vencido = _overdue_q('', 'sale__')
            items = {
                row['sale__unit__building__project_id']: row
                for row in PlanItem.objects.filter(sale__status__in=SOLD_STATUSES)
                .exclude(kind=PlanItem.Kind.ENTREGA).order_by().values('sale__unit__building__project_id')
                .annotate(
                    total=Sum('amount'), paid=Sum('paid_amount'),
                    late_total=Sum('amount', filter=vencido), late_paid=Sum('paid_amount', filter=vencido),
                    late_count=Count('pk', filter=vencido),
                )
            }
        zero = Decimal('0')
        data = []
        for project in proyectos:
            row = unidades.get(project['pk'], {})
            min_price = row.get('min_price')
            fila = {
                'project': str(project['pk']),
                'currency': project['currency'],
                'units': {k: row.get(k, 0) for k in ('total', 'disponible', 'bloqueada', 'vendida')},
                'min_available_price': None if min_price is None else f'{Decimal(min_price):.2f}',
                'sold_amount': None, 'active_sales': None, 'receivable': None,
                'overdue_amount': None, 'overdue_count': None,
            }
            if con_ventas:
                venta, item = ventas.get(project['pk'], {}), items.get(project['pk'], {})
                fila.update(
                    sold_amount=f"{Decimal(venta.get('sold') or zero):.2f}",
                    active_sales=venta.get('active', 0),
                    receivable=f"{Decimal(item.get('total') or zero) - Decimal(item.get('paid') or zero):.2f}",
                    overdue_amount=(
                        f"{Decimal(item.get('late_total') or zero) - Decimal(item.get('late_paid') or zero):.2f}"
                    ),
                    overdue_count=item.get('late_count', 0),
                )
            data.append(fila)
        return Response(data)


class BuildingViewSet(InventoryViewSet):
    queryset = Building.objects.select_related('project')
    serializer_class = BuildingSerializer
    filterset_fields = ['project']
    permission_codes = {**CRUD_CODES, 'units_bulk': MANAGE}

    @action(detail=True, methods=['post'], url_path='units/bulk')
    def units_bulk(self, request, pk=None):
        """Crea `piso × posiciones` unidades con el precio por piso del proyecto; salta las que ya existen."""
        building = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        serializer = BulkUnitsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            result = bulk_create_units(
                building,
                [(p['suffix'], p['unit_type']) for p in data['positions']],
                floors=data.get('floors'),
                user=request.user,
            )
        except BulkUnitsError as exc:
            raise ValidationError({'detail': str(exc)}) from exc
        return Response(result, status=status.HTTP_201_CREATED)

    def perform_destroy(self, instance):
        if instance.units.exists():
            raise ValidationError({'detail': 'El edificio tiene unidades; no se puede eliminar.'})
        instance.delete()


class UnitTypeViewSet(InventoryViewSet):
    queryset = UnitType.objects.select_related('project')
    serializer_class = UnitTypeSerializer
    filterset_fields = ['project']

    def perform_destroy(self, instance):
        if instance.units.exists():
            raise ValidationError({'detail': 'El tipo tiene unidades; no se puede eliminar.'})
        instance.delete()


class UnitViewSet(InventoryViewSet):
    queryset = Unit.objects.select_related('building__project', 'unit_type').prefetch_related(_open_holds())
    serializer_class = UnitSerializer
    filterset_fields = ['building', 'building__project', 'unit_type', 'status', 'floor']

    def perform_destroy(self, instance):
        # La venta protege la unidad (PROTECT); se avisa antes en español en vez de un 500.
        with transaction.atomic():
            unit = Unit.objects.select_for_update(of=('self',)).get(pk=instance.pk)
            if unit.sales.exists():
                raise ValidationError({'detail': 'La unidad tiene ventas registradas; no se puede eliminar.'})
            if unit.status != Unit.Status.DISPONIBLE:
                raise ValidationError({'detail': 'Sólo se puede eliminar una unidad disponible.'})
            unit.delete()


NOT_AN_OBJECT = 'El cuerpo de la petición debe ser un objeto JSON.'


def _body_is_object(request):
    """`request.data` de un JSON que no es objeto (`[]`, `3`) no tiene `.get`: 400, no 500."""
    return hasattr(request.data, 'get')


def _not_an_object():
    return Response({'detail': NOT_AN_OBJECT}, status=status.HTTP_400_BAD_REQUEST)


def _sale_error(exc):
    return ValidationError({'detail': str(exc)})


def _payment_error(exc):
    code = status.HTTP_403_FORBIDDEN if exc.code == 'tasa_sin_permiso' else status.HTTP_400_BAD_REQUEST
    return Response({'detail': str(exc), 'code': exc.code}, status=code)


def _payments_prefetch():
    """Pagos con sus asignaciones e ítems en dos consultas, sin importar cuántos haya."""
    return Prefetch(
        'payments',
        queryset=SalePayment.objects.prefetch_related(
            Prefetch('allocations', queryset=PaymentAllocation.objects.select_related('item')),
        ),
    )


class PlanPreviewView(APIView):
    """Calcula el plan de una venta sin guardar nada (asistente «Nueva venta»)."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'POST': SALES_CREATE}

    def post(self, request):
        serializer = PlanParamsSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        initial = initial_for(data['agreed_price'], data['initial_pct'])
        return Response({
            'unit': str(data['unit'].pk),
            'currency': data['currency'],
            'agreed_price': f"{data['agreed_price']:.2f}",
            'initial_pct': f"{data['initial_pct']:.2f}",
            'initial_amount': f'{initial:.2f}',
            'delivery_balance': f"{data['agreed_price'] - initial:.2f}",
            'lines': PlanPreviewLineSerializer(data['plan_lines'], many=True).data,
        })


def _csv_response(headers, rows, name):
    """`text/csv` con BOM y nombre `<name>-AAAA-MM-DD.csv`; sin pasar por la negociación de DRF."""
    response = HttpResponse(exports.to_csv(headers, rows), content_type='text/csv; charset=utf-8')
    response['Content-Disposition'] = f'attachment; filename="{name}-{timezone.localdate().isoformat()}.csv"'
    return response


class TooManyRows(APIException):
    status_code = status.HTTP_400_BAD_REQUEST

    def __init__(self):
        super().__init__({
            'detail': f'Hay más de {exports.MAX_ROWS:,} filas: filtra para exportar.',
            'code': 'demasiadas_filas',
        })


def _export_rows(viewset):
    """Filas de la lista (mismos filtros, búsqueda y orden), sin paginar y con tope: `[:MAX_ROWS + 1]`
    detecta el exceso con una sola consulta antes de armar nada."""
    rows = list(viewset.filter_queryset(viewset.get_queryset())[:exports.MAX_ROWS + 1])
    if len(rows) > exports.MAX_ROWS:
        raise TooManyRows()
    return rows


class SaleViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.CreateModelMixin,
    viewsets.GenericViewSet,
):
    """Ventas: listar, ver (con plan), crear, reacomodar el plan, cancelar y entregar. No hay PATCH ni DELETE."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {
        'list': SALES_VIEW,
        'export': SALES_VIEW,
        'retrieve': SALES_VIEW,
        'create': SALES_CREATE,
        'cancel': SALES_CANCEL,
        'deliver': SALES_CREATE,
        'payments': {'GET': SALES_VIEW, 'POST': PAYMENTS_CREATE},
        'plan_preview': SALES_EDIT_PLAN,
        'plan': SALES_EDIT_PLAN,
        'plan_revisions': SALES_VIEW,
        'notifications': SALES_VIEW,
        'send_balance': PAYMENTS_CREATE,
        'notify_buyer': SALES_CREATE,
        'co_buyer': SALES_CREATE,
        'promise_signed': SALES_CREATE,
    }
    filterset_fields = ['status', 'unit', 'unit__building__project', 'customer', 'seller']
    search_fields = [
        'number', 'customer__first_name', 'customer__last_name', 'customer__customer_id',
        'co_buyer__first_name', 'co_buyer__last_name', 'co_buyer__customer_id',
    ]
    ordering_fields = ['reservation_date', 'number']

    def get_queryset(self):
        qs = Sale.objects.select_related(
            'customer', 'co_buyer', 'seller__user', 'unit__building__project',
        )
        if self.action in ('list', 'export'):
            qs = self._filter_hold(qs)
            # Con agregados Django ignora Meta.ordering: el orden va explícito.
            qs = qs.order_by('-reservation_date', '-number')
            cobrable = ~Q(items__kind=PlanItem.Kind.ENTREGA)
            cero = Value(Decimal('0'), output_field=DecimalField(max_digits=14, decimal_places=2))
            qs = qs.annotate(
                paid_total_annotated=Coalesce(Sum('items__paid_amount', filter=cobrable), cero),
                amount_total=Coalesce(Sum('items__amount', filter=cobrable), cero),
            ).annotate(pending_total_annotated=F('amount_total') - F('paid_total_annotated'))
            # Atraso: misma definición que `sales.arrears_from_plan` y que el resumen de proyectos.
            vencido = _overdue_q('items__', '')
            pendiente = Q(status__in=ARREARS_STATUSES, items__amount__gt=F('items__paid_amount')) & cobrable
            qs = qs.annotate(
                overdue_gross=Coalesce(Sum('items__amount', filter=vencido), cero),
                overdue_paid=Coalesce(Sum('items__paid_amount', filter=vencido), cero),
                overdue_count_annotated=Count('items', filter=vencido),
                next_due_date_annotated=Min('items__due_date', filter=pendiente),
            ).annotate(overdue_amount_annotated=F('overdue_gross') - F('overdue_paid'))
        else:
            qs = qs.select_related('commission').prefetch_related('items', _payments_prefetch())
        return qs

    @action(detail=False, methods=['get'], url_path='export', pagination_class=None)
    def export(self, request):
        """Las ventas de la lista (mismos filtros) en CSV."""
        return _csv_response(exports.SALE_HEADERS, exports.sale_rows(_export_rows(self)), 'ventas')

    def _filter_hold(self, qs):
        """`?hold=expired|active`: de las ventas `separada`, las vencidas o las vigentes (R7)."""
        value = self.request.query_params.get('hold')
        if not value:
            return qs
        if value not in ('expired', 'active'):
            raise ValidationError({'hold': 'Use `expired` o `active`.'})
        vencidas = expired_sales(configured_hold_days())
        if value == 'expired':
            return qs.filter(pk__in=vencidas.values('pk'))
        return qs.filter(status=Sale.Status.SEPARADA).exclude(pk__in=vencidas.values('pk'))

    def get_serializer_class(self):
        if self.action == 'list':
            return SaleSerializer
        if self.action == 'create':
            return SaleCreateSerializer
        return SaleDetailSerializer

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            sale = create_sale(
                customer=data['customer'],
                unit=data['unit'],
                seller=data.get('seller') or SellerProfile.for_user(request.user, by=request.user),
                agreed_price=data['agreed_price'],
                initial_pct=data['initial_pct'],
                lines=data['plan_lines'],
                reservation_date=data['reservation_date'],
                user=request.user,
                lead=data.get('lead'),
                co_buyer=data.get('co_buyer'),
                draft=data.get('draft'),
            )
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response(self._detail(sale), status=status.HTTP_201_CREATED)

    def _detail(self, sale):
        sale = Sale.objects.select_related(
            'customer', 'co_buyer', 'seller__user', 'unit__building__project', 'commission',
        ).prefetch_related('items', _payments_prefetch()).get(pk=sale.pk)
        return SaleDetailSerializer(sale, context=self.get_serializer_context()).data

    @action(detail=True, methods=['get', 'post'], pagination_class=None)
    def payments(self, request, pk=None):
        """GET: pagos de la venta con su reparto. POST: registra un pago (caja o banco)."""
        sale = self.get_object()
        if request.method == 'GET':
            return Response(SalePaymentSerializer(sale.payments.all(), many=True).data)
        serializer = SalePaymentCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            payment = register_payment(
                sale=sale,
                amount=Money(data['amount'], data['currency']),
                date=data.get('date') or timezone.localdate(),
                method=data['method'],
                destination=data['destination'],
                bank_account=data.get('bank_account'),
                reference=data.get('reference', ''),
                rate=data.get('rate'),
                item_ids=data.get('item_ids'),
                user=request.user,
                voucher=data.get('voucher'),
            )
        except PaymentError as exc:
            return _payment_error(exc)
        payment = SalePayment.objects.prefetch_related(
            Prefetch('allocations', queryset=PaymentAllocation.objects.select_related('item')),
        ).get(pk=payment.pk)
        return Response(SalePaymentSerializer(payment).data, status=status.HTTP_201_CREATED)

    @staticmethod
    def _replan_input(data):
        tramos = lines = None
        if 'tramos' in data:
            tramos = [Tramo(t['count'], t['amount']) for t in data['tramos']]
        else:
            lines = [
                PlanLine(line['kind'], n, line['due_date'], line['amount'])
                for n, line in enumerate(data['lines'], start=1)
            ]
        return {'tramos': tramos, 'lines': lines}

    @action(detail=True, methods=['post'], url_path='plan/preview')
    def plan_preview(self, request, pk=None):
        """Líneas nuevas y avisos del reacomodo, sin guardar."""
        sale = self.get_object()
        serializer = ReplanSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = preview_replan(sale, **self._replan_input(serializer.validated_data))
        except ReplanError as exc:
            return Response({'detail': str(exc), 'code': exc.code}, status=status.HTTP_400_BAD_REQUEST)
        return Response({
            'pending_total': f"{result['pending_total']:.2f}",
            'warnings': result['warnings'],
            'lines': PlanPreviewLineSerializer(result['lines'], many=True).data,
        })

    @action(detail=True, methods=['post'], url_path='plan')
    def plan(self, request, pk=None):
        """Reacomoda el plan (exige `reason`; con avisos sin `confirm_warnings` da 409)."""
        sale = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        reason = str(request.data.get('reason') or '').strip()
        require_reason = get_settings().replan_requires_reason
        if not reason and require_reason:
            return Response({'reason': ['Indica el motivo del reacomodo.']}, status=status.HTTP_400_BAD_REQUEST)
        serializer = ReplanSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            revision = apply_replan(
                sale, **self._replan_input(data), reason=reason,
                confirm_warnings=data['confirm_warnings'], user=request.user, require_reason=require_reason,
            )
        except ReplanWarnings as exc:
            return Response({'warnings': exc.warnings}, status=status.HTTP_409_CONFLICT)
        except ReplanError as exc:
            return Response({'detail': str(exc), 'code': exc.code}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            {'revision': PlanRevisionSerializer(revision).data, 'sale': self._detail(sale)},
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['get'], url_path='plan/revisions', pagination_class=None)
    def plan_revisions(self, request, pk=None):
        """Versiones anteriores del plan, de la más vieja a la más nueva."""
        sale = self.get_object()
        revisions = sale.plan_revisions.select_related('created_by').order_by('version')
        return Response(PlanRevisionSerializer(revisions, many=True).data)

    def _log_cancel_auth_failed(self, request, sale, authorizer, attempts):
        """Traza de un código de autorización fallido al cancelar (nunca el código)."""
        from apps.audit.middleware import get_client_ip, get_user_agent

        AuditLog.log(
            tenant=_tenant() or getattr(request, 'tenant', None),
            user=request.user,
            action='update',
            model_name='Sale',
            object_id=sale.pk,
            object_repr=str(sale),
            ip_address=get_client_ip(request),
            user_agent=get_user_agent(request),
            extra_data={
                'event': 'sale_cancel_auth_failed',
                'authorizer_id': authorizer.id,
                'authorizer_name': authorizer.get_full_name(),
                'attempts': attempts,
                'number': sale.number,
            },
        )

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        """Cancela la venta con motivo. Con `cancel_requires_totp` exige además `authorizer_id` + `code`
        (TOTP de un dueño o administrador): motivo y estado se validan antes de gastar el código."""
        sale = self.get_object()
        serializer = SaleCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        reason = serializer.validated_data['reason']
        authorizer = None
        if get_settings().cancel_requires_totp:
            try:
                reason = check_cancelable(sale, reason)
            except SaleError as exc:
                raise _sale_error(exc) from exc
            authorizer, error = authorize_with_totp(
                request, lambda authorizer, attempts: self._log_cancel_auth_failed(request, sale, authorizer, attempts),
            )
            if error is not None:
                return error
        try:
            collected = cancel_sale(sale, reason=reason, user=request.user, authorizer=authorizer)
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response({'sale': self._detail(sale), 'monto_cobrado': f'{collected:.2f}'})

    @action(detail=True, methods=['patch'], url_path='co-buyer')
    def co_buyer(self, request, pk=None):
        """Pone o quita el co-comprador (`{co_buyer: <uuid>|null}`) mientras la venta no esté cerrada."""
        sale = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        serializer = CoBuyerSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            set_co_buyer(sale, serializer.validated_data['co_buyer'], user=request.user)
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response(self._detail(sale))

    @action(detail=True, methods=['post'], url_path='promise-signed')
    def promise_signed(self, request, pk=None):
        """Registra la fecha de firma de la promesa (`{date}`); `{date: null}` la borra."""
        sale = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        serializer = PromiseSignedSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            set_promise_signed(sale, serializer.validated_data['date'], user=request.user)
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response(self._detail(sale))

    @action(detail=True, methods=['post'])
    def deliver(self, request, pk=None):
        sale = self.get_object()
        try:
            mark_delivered(sale, request.user)
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response(self._detail(sale))


    @action(detail=True, methods=['get'], pagination_class=None)
    def notifications(self, request, pk=None):
        """Avisos al comprador de la venta, los más recientes primero."""
        sale = self.get_object()
        records = (
            SaleNotification.objects.filter(sale=sale).select_related('payment').order_by('-created_at')
        )
        context = {}
        if any(r.item_id for r in records):
            context['item_labels'] = printouts.plan_labels(sale)
        return Response(SaleNotificationSerializer(records, many=True, context=context).data)

    @action(detail=True, methods=['post'], url_path='send-balance')
    def send_balance(self, request, pk=None):
        """Envía el balance de cuotas al comprador (`channels` vacío = los del proyecto), aunque el
        aviso automático esté apagado. Responde los avisos creados, también los omitidos o fallidos."""
        sale = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        serializer = SendBalanceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if sale.status in BALANCE_CLOSED:
            return Response(
                {'detail': f'La venta {sale.number} está {sale.get_status_display().lower()}: no se envía el balance.',
                 'code': 'venta_cerrada'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            channels = balance_channels(sale, serializer.validated_data.get('channels'))
        except ValueError as exc:
            return Response({'channels': [str(exc)]}, status=status.HTTP_400_BAD_REQUEST)
        if not claim_balance_cooldown(sale, channels):
            response = Response(
                {'detail': 'El balance de esta venta se acaba de enviar por ese canal; espere un par de minutos.',
                 'code': 'muy_pronto'},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
            response['Retry-After'] = str(BALANCE_COOLDOWN)
            return response
        records = send_balance(sale, channels=channels, user=request.user, tenant=getattr(request, 'tenant', None))
        return Response(SaleNotificationSerializer(records, many=True).data)

    @action(detail=True, methods=['post'], url_path='notify-buyer')
    def notify_buyer(self, request, pk=None):
        """Enciende o apaga el aviso automático de pagos de esta venta (`enabled`); queda auditado."""
        sale = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        serializer = NotifyBuyerSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        enabled = serializer.validated_data['enabled']
        with transaction.atomic():
            locked = Sale.objects.select_for_update(of=('self',)).get(pk=sale.pk)
            if locked.notify_buyer != enabled:
                old = locked.notify_buyer
                locked.notify_buyer = enabled
                locked.updated_by = request.user
                locked.save(update_fields=['notify_buyer', 'updated_by', 'updated_at'])
                AuditLog.log(
                    tenant=_tenant() or getattr(request, 'tenant', None),
                    user=request.user,
                    action='update',
                    model_name='Sale',
                    object_id=locked.pk,
                    object_repr=str(locked),
                    changes={'notify_buyer': {'old': old, 'new': enabled}},
                )
        return Response(self._detail(sale))


class SaleDraftViewSet(viewsets.ModelViewSet):
    """Borradores del asistente «Nueva venta»: cada usuario ve y toca sólo los suyos (los ajenos dan 404)."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {
        'list': SALES_CREATE,
        'retrieve': SALES_CREATE,
        'create': SALES_CREATE,
        'partial_update': SALES_CREATE,
        'destroy': SALES_CREATE,
    }
    http_method_names = ['get', 'post', 'patch', 'delete', 'head', 'options']
    serializer_class = SaleDraftSerializer
    pagination_class = None

    def get_queryset(self):
        return drafts_for(self.request.user)

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            draft = create_draft(
                owner=request.user, label=data.get('label', ''), data=data['data'], lead=data.get('lead'),
            )
        except DraftError as exc:
            return Response({'detail': str(exc), 'code': exc.code}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(draft).data, status=status.HTTP_201_CREATED)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)


class SalePaymentViewSet(viewsets.GenericViewSet):
    """Acciones sobre un pago de venta. El listado vive en `sales/{id}/payments/`."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {
        'confirm_deposit': PAYMENTS_CONFIRM_DEPOSIT,
        'void': PAYMENTS_VOID,
        'voucher': {'GET': SALES_VIEW, 'POST': PAYMENTS_CREATE, 'DELETE': PAYMENTS_CREATE},
    }
    queryset = SalePayment.objects.select_related('sale')
    serializer_class = SalePaymentSerializer

    @action(
        detail=True, methods=['get', 'post', 'delete'], url_path='voucher',
        parser_classes=[MultiPartParser, FormParser, JSONParser],
    )
    def voucher(self, request, pk=None):
        """GET: el comprobante (inline, sólo con sesión y permiso). POST: pone o reemplaza (multipart,
        campo `voucher`). DELETE: lo quita."""
        payment = self.get_object()
        if request.method == 'GET':
            if not payment.voucher:
                return Response(
                    {'detail': 'El pago no tiene comprobante.', 'code': 'sin_comprobante'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            name = os.path.basename(payment.voucher.name)
            try:
                handle = payment.voucher.open('rb')
            except (FileNotFoundError, OSError):
                return Response(
                    {'detail': 'El archivo del comprobante no está disponible.', 'code': 'sin_comprobante'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            response = FileResponse(
                handle, content_type=mimetypes.guess_type(name)[0] or 'application/octet-stream',
            )
            response['Content-Disposition'] = f'inline; filename="{name}"'
            response['Cache-Control'] = 'private, no-store'  # comprobante del comprador
            response['X-Content-Type-Options'] = 'nosniff'
            return response
        try:
            if request.method == 'POST':
                file = request.FILES.get('voucher')
                if file is None:
                    raise PaymentError('comprobante_invalido', 'Adjunta el archivo del comprobante.')
                payment = set_voucher(payment, file, user=request.user)
            else:
                payment = clear_voucher(payment, user=request.user)
        except PaymentError as exc:
            return _payment_error(exc)
        payment = SalePayment.objects.prefetch_related(
            Prefetch('allocations', queryset=PaymentAllocation.objects.select_related('item')),
        ).get(pk=payment.pk)
        return Response(SalePaymentSerializer(payment).data)

    @action(detail=True, methods=['post'], url_path='confirm-deposit')
    def confirm_deposit(self, request, pk=None):
        payment = self.get_object()
        try:
            confirm_payment_deposit(payment, request.user)
        except PaymentError as exc:
            return _payment_error(exc)
        payment = SalePayment.objects.prefetch_related(
            Prefetch('allocations', queryset=PaymentAllocation.objects.select_related('item')),
        ).get(pk=payment.pk)
        return Response(SalePaymentSerializer(payment).data)

    def _log_void_auth_failed(self, request, payment, authorizer, attempts):
        """Traza de un código de autorización fallido (nunca el código)."""
        from apps.audit.middleware import get_client_ip, get_user_agent

        AuditLog.log(
            tenant=request.tenant,
            user=request.user,
            action='payment_void_auth_failed',
            model_name='SalePayment',
            object_id=payment.pk,
            object_repr=str(payment),
            ip_address=get_client_ip(request),
            user_agent=get_user_agent(request),
            extra_data={
                'authorizer_id': authorizer.id,
                'authorizer_name': authorizer.get_full_name(),
                'attempts': attempts,
                'payment_number': payment.number,
            },
        )

    @action(detail=True, methods=['post'])
    def void(self, request, pk=None):
        """Anula el pago. Exige `payments.void`, `reason` y la autorización de un dueño o
        administrador con 2FA (`authorizer_id` + `code`, su TOTP), aunque quien anula sea admin.

        Orden: permiso → el pago existe → motivo → no está anulado ni la venta entregada → turno abierto
        si fue efectivo → TOTP → anulación. Un TOTP fallido no cambia nada del pago; lo que se rechaza
        antes del TOTP ni cuenta intento ni gasta el código.
        """
        payment = self.get_object()
        if not _body_is_object(request):
            return _not_an_object()
        reason = str(request.data.get('reason') or '').strip()
        if not reason:
            return Response({'reason': ['Indica el motivo de la anulación.']}, status=status.HTTP_400_BAD_REQUEST)
        if payment.status == SalePayment.Status.ANULADO:
            return _payment_error(PaymentError('ya_anulado', 'El pago ya está anulado.'))
        if payment.sale.status == Sale.Status.ENTREGADA:
            return _payment_error(PaymentError('venta_entregada', VENTA_ENTREGADA))
        if payment.destination == SalePayment.Destination.CAJA:
            # `void_payment` lo vuelve a exigir con candado; aquí sólo se evita gastar el TOTP.
            with transaction.atomic():
                session = find_open_session(request.user)
            if session is None:
                return _payment_error(
                    PaymentError('sin_turno', 'No hay un turno de caja abierto para devolver el efectivo.')
                )

        authorizer, error = authorize_with_totp(
            request,
            lambda authorizer, attempts: self._log_void_auth_failed(request, payment, authorizer, attempts),
        )
        if error is not None:
            return error
        try:
            void_payment(payment, reason=reason, authorizer=authorizer, user=request.user)
        except PaymentError as exc:
            return _payment_error(exc)
        payment = SalePayment.objects.prefetch_related(
            Prefetch('allocations', queryset=PaymentAllocation.objects.select_related('item')),
        ).get(pk=payment.pk)
        return Response(SalePaymentSerializer(payment).data)


class ExchangeRateTodayView(APIView):
    """Tasa vigente hoy (manual del tenant o de referencia); `rate` es null si no hay ninguna."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SALES_VIEW}

    def get(self, request):
        rules = get_settings()
        rate_side = rules.rate_side
        day = timezone.localdate()
        raw = request.query_params.get('date')
        if raw is not None:
            # La tasa que el servidor usaría para un pago con esa fecha (`payments._resolve_rate` llama a
            # la misma `rate_for`), para que la precargada sea siempre la de referencia.
            try:
                requested = date_cls.fromisoformat(raw)
            except ValueError:
                requested = None
            if requested is None or len(raw) != 10:
                return Response({'date': ['Fecha no válida; usa AAAA-MM-DD.']}, status=status.HTTP_400_BAD_REQUEST)
            if requested > day:
                return Response({'date': ['La fecha no puede ser futura.']}, status=status.HTTP_400_BAD_REQUEST)
            if requested < MIN_DATE:
                return Response({'date': [MIN_DATE_MESSAGE]}, status=status.HTTP_400_BAD_REQUEST)
            day = requested
        rate = rate_for(day, manual_only=rate_side == 'manual')
        if rate is None:
            return Response({'rate': None})
        data = {
            'buy': f'{rate.buy:.4f}',
            'sell': f'{rate.sell:.4f}',
            'date': rate.date.isoformat(),
            'source': rate.source,
            'is_fallback': rate.is_fallback,
        }
        if credit_visible(rate.source, False):
            data['credit'] = {'label': 'Tasa: Divisa', 'url': 'https://divisa.do'}
        if rate_side in ('buy', 'sell'):
            # El lado que el tenant fijó: el formulario precarga éste, sea cual sea la moneda del pago.
            data['side'] = rate_side
        elif rate_side == 'manual':
            data['side'] = 'manual'
        return Response({'rate': data})


def _locked_manual_rate(day):
    return ExchangeRate.objects.select_for_update().filter(date=day, pair=PAIR).first()


class ExchangeRateView(APIView):
    """GET: tasas manuales del tenant. POST: pone la manual del día (una por fecha; repetir actualiza)."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SALES_VIEW, 'POST': SETTINGS}

    def get(self, request):
        qs = ExchangeRate.objects.filter(pair=PAIR).order_by('-date')
        return Response(ExchangeRateSerializer(qs, many=True).data)

    def post(self, request):
        serializer = ExchangeRateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        day = data.get('date') or timezone.localdate()
        with transaction.atomic():
            existing = _locked_manual_rate(day)
            if existing is None:
                try:
                    with transaction.atomic():
                        rate = ExchangeRate.objects.create(
                            date=day, pair=PAIR, buy=data['buy'], sell=data['sell'],
                            set_by=request.user, created_by=request.user, updated_by=request.user,
                        )
                except IntegrityError:
                    # Otro POST creó la tasa del día entre la lectura y el INSERT: se actualiza esa.
                    existing = _locked_manual_rate(day)
                    if existing is None:
                        raise
            old = None if existing is None else {'buy': str(existing.buy), 'sell': str(existing.sell)}
            if existing is not None:
                rate = existing
                rate.buy, rate.sell = data['buy'], data['sell']
                rate.set_by = rate.updated_by = request.user
                rate.save()
            AuditLog.log(
                tenant=_tenant(),
                user=request.user,
                action='create' if existing is None else 'update',
                model_name='ExchangeRate',
                object_id=rate.pk,
                object_repr=str(rate),
                changes={
                    'buy': {'old': old and old['buy'], 'new': str(rate.buy)},
                    'sell': {'old': old and old['sell'], 'new': str(rate.sell)},
                },
                extra_data={'date': day.isoformat(), 'pair': PAIR},
            )
        return Response(
            ExchangeRateSerializer(rate).data,
            status=status.HTTP_201_CREATED if existing is None else status.HTTP_200_OK,
        )


class ConstructoraSettingsView(APIView):
    """GET: configuración del módulo (clave pública completa). PATCH: orígenes y destinatarios de avisos."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SETTINGS, 'PATCH': SETTINGS}

    def get(self, request):
        return Response(ConstructoraSettingsSerializer(get_settings()).data)

    def patch(self, request):
        if not _body_is_object(request):
            return _not_an_object()
        serializer = ConstructoraSettingsSerializer(data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        with transaction.atomic():
            settings = locked_settings()
            changes = {}
            for field, value in data.items():
                old = getattr(settings, field)
                if old != value:
                    changes[field] = {'old': old, 'new': value}
                    setattr(settings, field, value)
            if changes:
                settings.updated_by = request.user
                settings.save(update_fields=[*changes, 'updated_by', 'updated_at'])
                AuditLog.log(
                    tenant=_tenant(),
                    user=request.user,
                    action='config_change',
                    model_name='ConstructoraSettings',
                    object_id=settings.pk,
                    object_repr=str(settings),
                    changes=changes,
                )
        return Response(ConstructoraSettingsSerializer(settings).data)


RULE_FIELDS = (
    'accepted_currencies', 'allocate_oldest_first', 'rate_side', 'show_rate_credit', 'cancel_requires_totp',
    'replan_requires_reason', 'commission_pay_requires_totp', 'hold_days', 'reminder_enabled', 'reminder_days',
)


class ConstructoraRulesView(APIView):
    """GET (con `sales.view` o `commissions.view`): las reglas de comportamiento del tenant que las pantallas de ventas necesitan, sin la clave
    pública, los orígenes ni los destinatarios (eso es `settings/`, sólo con `constructora.settings`).
    No crea la fila de configuración: sin ella devuelve los valores por defecto."""

    permission_classes = PERMISSION_CLASSES
    # Sesión y módulo aquí; el código (ventas o comisiones) se revisa en `get`: quien paga comisiones
    # necesita saber si el pago pide código aunque su rol no vea ventas.
    permission_codes = {'GET': None}

    def get(self, request):
        if not (has_perm(request.user, SALES_VIEW) or has_perm(request.user, COMMISSIONS_VIEW)):
            raise PermissionDenied(MENSAJE_DENEGADO)
        row = ConstructoraSettings.objects.filter(singleton=1).first() or ConstructoraSettings()
        return Response({field: getattr(row, field) for field in RULE_FIELDS})


class HoldImpactView(APIView):
    """GET `?days=N` (0–90): cuántas separaciones quedarían vencidas y sin ningún pago completado si los
    días de bloqueo fueran N, es decir, las que la corrida diaria cancelaría sola. No guarda nada."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SETTINGS}

    def get(self, request):
        raw = request.query_params.get('days') or ''
        if not (raw.isascii() and raw.isdigit() and len(raw) <= 2 and int(raw) <= 90):
            return Response(
                {'days': ['Escribe un número entero de días entre 0 y 90.']}, status=status.HTTP_400_BAD_REQUEST,
            )
        # Cuenta con la fecha de mañana, que es cuando corre la tarea: la que cumple hoy el plazo también cae.
        manana = timezone.localdate() + timedelta(days=1)
        return Response({'count': releasable_count(int(raw), today=manana)})


class RotatePublicKeyView(APIView):
    """Genera una clave pública nueva; la anterior deja de valer al instante."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'POST': SETTINGS}

    def post(self, request):
        return Response({'public_key': rotate_public_key(request.user)})


class LeadFilter(django_filters.FilterSet):
    """`status` admite uno o varios estados separados por coma (`?status=nuevo,contactado`): la
    pestaña «Abiertos» de Prospectos los pide juntos, en la lista y en la exportación."""

    class _InFilter(django_filters.BaseInFilter, django_filters.CharFilter):
        pass

    status = _InFilter(field_name='status', lookup_expr='in')

    class Meta:
        model = Lead
        fields = ['status', 'project', 'assigned_to']


class LeadViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    viewsets.GenericViewSet,
):
    """Prospectos: listar, ver, crear a mano (sin aviso) y editar (PATCH). Sin PUT ni DELETE.

    `convertido` sólo lo pone la venta (`POST sales/` con `lead`); cada cambio de estado se audita.
    """

    permission_classes = PERMISSION_CLASSES
    permission_codes = {
        'list': LEADS_VIEW,
        'export': LEADS_VIEW,
        'retrieve': LEADS_VIEW,
        'create': LEADS_MANAGE,
        'partial_update': LEADS_MANAGE,
    }
    http_method_names = ['get', 'post', 'patch', 'head', 'options']
    queryset = Lead.objects.select_related('project', 'unit__building', 'assigned_to', 'sale')
    serializer_class = LeadSerializer
    filterset_class = LeadFilter
    search_fields = ['name', 'phone', 'email']

    @action(detail=False, methods=['get'], url_path='export', pagination_class=None)
    def export(self, request):
        """Los prospectos de la lista (mismos filtros y búsqueda) en CSV."""
        return _csv_response(exports.LEAD_HEADERS, exports.lead_rows(_export_rows(self)), 'prospectos')

    def perform_create(self, serializer):
        with transaction.atomic():
            extra = {}
            if serializer.validated_data.get('status') == Lead.Status.CONTACTADO:
                extra['contacted_at'] = timezone.now()
            lead = serializer.save(
                source=serializer.validated_data.get('source', Lead.Source.OFICINA),
                created_by=self.request.user, updated_by=self.request.user, **extra,
            )
            AuditLog.log(
                tenant=_tenant(), user=self.request.user, action='create', model_name='Lead',
                object_id=lead.pk, object_repr=str(lead),
                changes={'status': {'old': None, 'new': lead.status}},
                extra_data={'source': lead.source, 'project': str(lead.project_id)},
            )

    def perform_update(self, serializer):
        with transaction.atomic():
            locked = Lead.objects.select_for_update().get(pk=serializer.instance.pk)
            if locked.status == Lead.Status.CONVERTIDO:
                # Se convirtió entre la validación y el candado.
                raise ValidationError({'detail': 'Un prospecto convertido no se edita.'})
            old_status = locked.status
            new_status = serializer.validated_data.get('status', old_status)
            extra = {}
            if new_status == Lead.Status.CONTACTADO and old_status != new_status:
                extra['contacted_at'] = timezone.now()
            lead = serializer.save(updated_by=self.request.user, **extra)
            if old_status != lead.status:
                AuditLog.log(
                    tenant=_tenant(), user=self.request.user, action='update', model_name='Lead',
                    object_id=lead.pk, object_repr=str(lead),
                    changes={'status': {'old': old_status, 'new': lead.status}},
                    extra_data={'discard_reason': lead.discard_reason} if lead.status == Lead.Status.DESCARTADO else {},
                )


def _commission_error(exc):
    return Response({'detail': str(exc), 'code': exc.code, **exc.extra}, status=status.HTTP_400_BAD_REQUEST)


def _date_param(request, name):
    raw = request.query_params.get(name)
    if not raw:
        return None
    value = parse_date(raw)
    if value is None:
        raise ValidationError({name: 'Fecha inválida; use AAAA-MM-DD.'})
    return value


def _filtrar_comisiones(request, qs):
    """Filtros `project`, `from` y `to` (sobre la fecha de separación de la venta) y `seller_kind`
    (`externo` u `oficina`)."""
    kind = request.query_params.get('seller_kind')
    if kind:
        if kind not in SellerProfile.Kind.values:
            raise ValidationError({'seller_kind': 'Use `externo` u `oficina`.'})
        qs = qs.filter(seller__kind=kind)
    project = request.query_params.get('project')
    if project:
        try:
            qs = qs.filter(sale__unit__building__project_id=project)
        except DjangoValidationError as exc:
            raise ValidationError({'project': 'Proyecto inválido.'}) from exc
    desde, hasta = _date_param(request, 'from'), _date_param(request, 'to')
    if desde:
        qs = qs.filter(sale__reservation_date__gte=desde)
    if hasta:
        qs = qs.filter(sale__reservation_date__lte=hasta)
    return qs


class CommissionViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """Comisiones de vendedores: ver (gerente y admin), cambiar el monto, marcar ganada, pagar y
    cancelar (sólo `commissions.manage`). Sin alta ni borrado: nacen con la venta."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {
        'list': COMMISSIONS_VIEW,
        'export': COMMISSIONS_VIEW,
        'retrieve': COMMISSIONS_VIEW,
        'summary': COMMISSIONS_VIEW,
        'partial_update': COMMISSIONS_MANAGE,
        'earn': COMMISSIONS_MANAGE,
        'pay': COMMISSIONS_MANAGE,
        'pay_batch': COMMISSIONS_MANAGE,
        'cancel': COMMISSIONS_MANAGE,
    }
    http_method_names = ['get', 'post', 'patch', 'head', 'options']
    serializer_class = CommissionSerializer
    filterset_fields = ['status', 'seller']

    def get_queryset(self):
        qs = Commission.objects.select_related(
            'sale__customer', 'sale__unit__building__project', 'seller__user',
        ).order_by('-sale__reservation_date', '-sale__number')
        if self.action in ('list', 'export'):
            qs = _filtrar_comisiones(self.request, qs)
        return qs

    @action(detail=False, methods=['get'], url_path='export', pagination_class=None)
    def export(self, request):
        """Las comisiones de la lista (mismos filtros) en CSV."""
        return _csv_response(exports.COMMISSION_HEADERS, exports.commission_rows(_export_rows(self)), 'comisiones')

    def _respond(self, commission):
        return Response(CommissionSerializer(self.get_queryset().get(pk=commission.pk)).data)

    def partial_update(self, request, *args, **kwargs):
        """Cambia el monto (`amount` y `reason`)."""
        commission = self.get_object()
        serializer = CommissionAmountSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            set_amount(commission, data['amount'], reason=data['reason'], user=request.user)
        except CommissionError as exc:
            return _commission_error(exc)
        return self._respond(commission)

    @action(detail=True, methods=['post'])
    def earn(self, request, pk=None):
        commission = self.get_object()
        try:
            mark_earned(commission, request.user)
        except CommissionError as exc:
            return _commission_error(exc)
        return self._respond(commission)

    def _log_pay_auth_failed(self, request, commissions, authorizer, attempts):
        """Traza de un código de autorización fallido al pagar (nunca el código)."""
        from apps.audit.middleware import get_client_ip, get_user_agent

        first = commissions[0]
        AuditLog.log(
            tenant=_tenant() or getattr(request, 'tenant', None),
            user=request.user,
            action='update',
            model_name='Commission',
            object_id=first.pk,
            object_repr=f'Comisión de la venta {first.sale.number}',
            ip_address=get_client_ip(request),
            user_agent=get_user_agent(request),
            extra_data={
                'event': 'commission_pay_auth_failed',
                'authorizer_id': authorizer.id,
                'authorizer_name': authorizer.get_full_name(),
                'attempts': attempts,
                'commission_ids': [str(c.pk) for c in commissions],
            },
        )

    def _authorize_payment(self, request, commissions):
        """Con `commission_pay_requires_totp`: (autorizador, None) o (None, respuesta de error)."""
        if not get_settings().commission_pay_requires_totp:
            return None, None
        return authorize_with_totp(
            request, lambda authorizer, attempts: self._log_pay_auth_failed(request, commissions, authorizer, attempts),
        )

    @action(detail=True, methods=['post'])
    def pay(self, request, pk=None):
        commission = self.get_object()
        serializer = CommissionPaySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        pago = {
            'destination': data['destination'],
            'bank_account': data.get('bank_account'),
            'date': data.get('date') or timezone.localdate(),
        }
        try:
            authorizer = None
            if get_settings().commission_pay_requires_totp:
                # Todo lo demás se valida antes de gastar el código.
                check_pay(commission, user=request.user, **pago)
                authorizer, error = self._authorize_payment(request, [commission])
                if error is not None:
                    return error
            pay_commission(
                commission, reference=data.get('reference', ''), user=request.user, authorizer=authorizer, **pago,
            )
        except CommissionError as exc:
            return _commission_error(exc)
        return self._respond(commission)

    @action(detail=False, methods=['post'], url_path='pay-batch')
    def pay_batch(self, request):
        """Paga varias comisiones `ganada` de la misma moneda (`ids`, 1 a 100): todas o ninguna."""
        if not _body_is_object(request):
            return _not_an_object()
        serializer = CommissionBatchPaySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        found = {c.pk: c for c in self.get_queryset().filter(pk__in=data['ids'])}
        missing = [str(pk) for pk in data['ids'] if pk not in found]
        if missing:
            return Response(
                {'detail': 'Hay comisiones que no existen.', 'code': 'no_existe', 'ids': missing},
                status=status.HTTP_400_BAD_REQUEST,
            )
        commissions = [found[pk] for pk in data['ids']]
        pago = {
            'destination': data['destination'],
            'bank_account': data.get('bank_account'),
            'date': data.get('date') or timezone.localdate(),
        }
        try:
            authorizer = None
            if get_settings().commission_pay_requires_totp:
                check_pay_batch(commissions, user=request.user, **pago)
                authorizer, error = self._authorize_payment(request, commissions)
                if error is not None:
                    return error
            paid = pay_commissions_batch(
                commissions, reference=data.get('reference', ''), user=request.user, authorizer=authorizer, **pago,
            )
        except CommissionError as exc:
            return _commission_error(exc)
        rows = self.get_queryset().filter(pk__in=[c.pk for c in paid])
        return Response({
            'paid': len(paid),
            'total': f'{sum(c.amount.amount for c in paid):.2f}',
            'currency': str(paid[0].amount.currency),
            'commissions': CommissionSerializer(rows, many=True).data,
        })

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        commission = self.get_object()
        serializer = CommissionReasonSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            cancel_commission(commission, reason=serializer.validated_data['reason'], user=request.user)
        except CommissionError as exc:
            return _commission_error(exc)
        return self._respond(commission)

    @action(detail=False, methods=['get'], pagination_class=None)
    def summary(self, request):
        """Totales por vendedor y moneda (nunca suma US$ con RD$); las canceladas no cuentan."""
        qs = _filtrar_comisiones(request, Commission.objects.exclude(status=Commission.Status.CANCELADA))
        seller = request.query_params.get('seller')
        if seller:
            try:
                qs = qs.filter(seller_id=seller)
            except (DjangoValidationError, ValueError) as exc:
                raise ValidationError({'seller': 'Vendedor inválido.'}) from exc
        rows = (
            qs.order_by().values('seller_id', 'amount_currency', 'status')
            .annotate(count=Count('pk'), total=Sum('amount'))
        )
        groups = {}
        for row in rows:
            key = (row['seller_id'], row['amount_currency'])
            group = groups.setdefault(key, {
                estado: {'count': 0, 'amount': Decimal('0')}
                for estado in (Commission.Status.PENDIENTE, Commission.Status.GANADA, Commission.Status.PAGADA)
            })
            group[row['status']] = {'count': row['count'], 'amount': row['total']}
        sellers = {
            profile.pk: profile
            for profile in SellerProfile.objects.select_related('user').filter(pk__in={pk for pk, _ in groups})
        }
        data = []
        for (seller_id, currency), group in groups.items():
            data.append({
                'seller': str(seller_id),
                'seller_name': sellers[seller_id].display_name,
                'seller_kind': sellers[seller_id].kind,
                'currency': currency,
                **{estado: {'count': v['count'], 'amount': f"{v['amount']:.2f}"} for estado, v in group.items()},
            })
        data.sort(key=lambda row: (row['seller_name'], row['currency']))
        return Response(data)


SELLER_PRIVATE_FIELDS = (
    'id_type', 'id_number', 'phone', 'address', 'bank_name', 'bank_account_type', 'bank_account_number',
)
SELLER_FIELDS = ('kind', 'notes', 'email', 'name', 'is_active', *SELLER_PRIVATE_FIELDS)


def _seller_photo_url(profile, request):
    if not profile.photo:
        return None
    url = signed_media_url(profile.photo.name, connection.schema_name)
    return request.build_absolute_uri(url) if request is not None else url


def _seller_row(profile, full=False, request=None):
    """Fila de `sellers/`: el vendedor, si tiene usuario, y sus ventas en curso."""
    user = profile.user if profile.user_id is not None else None
    return {
        'id': str(profile.pk),
        'user': profile.user_id,
        'name': profile.display_name,
        'kind': profile.kind,
        'notes': profile.notes,
        'email': profile.email or (user.email if user else ''),
        'photo': _seller_photo_url(profile, request),
        # Documento, contacto y cuenta: sólo para quien administra el módulo (`full`).
        **{field: (getattr(profile, field) if full else '') for field in SELLER_PRIVATE_FIELDS},
        'active_sales': getattr(profile, 'active_sales', 0),
        'has_access': bool(user and user.is_active),
        'is_active': profile.active,
        # Lo que marca la ficha («sigue vendiendo»); `is_active` además mira si su usuario sigue activo.
        'is_selling': profile.is_active,
    }


def _tenant_users(request):
    """Usuarios de la financiera de la petición (ninguno si no hay una)."""
    tenant = getattr(request, 'tenant', None)
    users = get_user_model().objects.all()
    return users.filter(tenant_id=tenant.pk) if tenant is not None else users.none()


def _sellers(request):
    """Vendedores de la financiera de la petición: los que no tienen usuario y los de su equipo."""
    tenant = getattr(request, 'tenant', None)
    if tenant is None:
        return SellerProfile.objects.none()
    return SellerProfile.objects.select_related('user').filter(Q(user__isnull=True) | Q(user__tenant_id=tenant.pk))


def _count_sales(profile):
    profile.active_sales = profile.sales.filter(status__in=ONGOING_STATUSES).count()
    return profile


def _seller_audit(request, profile, action, changes):
    # La cuenta del vendedor no va completa a la auditoría: sólo sus últimos 4.
    if 'bank_account_number' in changes:
        changes['bank_account_number'] = {
            k: (f'…{v[-4:]}' if v else v) for k, v in changes['bank_account_number'].items()
        }
    AuditLog.log(
        tenant=_tenant(), user=request.user, action=action, model_name='SellerProfile', object_id=profile.pk,
        object_repr=f'Vendedor {profile.display_name}', changes=changes,
        extra_data={'seller': str(profile.pk), 'user': profile.user_id},
    )


def _seller_data(request, profile=None):
    """Valida el cuerpo de un vendedor. Devuelve `(datos, usuario)`; `usuario` es el del equipo que
    se le enlaza (alta, o un vendedor sin acceso al que se le da uno ya creado) o `None`."""
    serializer = SellerProfileSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    data = dict(serializer.validated_data)
    user_id = data.pop('user')
    user = profile.user if profile is not None and profile.user_id is not None else None
    if user is not None:
        if user_id not in (None, user.pk):
            raise ValidationError({'user': 'El vendedor ya tiene su usuario; no se cambia por otro.'})
    elif user_id is not None:
        user = _tenant_users(request).filter(pk=user_id, is_active=True).first()
        if user is None:
            raise ValidationError({'user': 'No es un usuario activo del equipo.'})
        if SellerProfile.objects.filter(user=user).exists():
            raise ValidationError({'user': 'Ese usuario ya es vendedor.'})
    if user is None and not data['name']:
        raise ValidationError({'name': 'Escribe el nombre del vendedor.'})
    if user is not None:
        data['name'] = ''  # con usuario manda el nombre del usuario
        if data['email'].lower() == (user.email or '').lower():
            data['email'] = ''  # el mismo de su usuario: no se copia, para que siga al usuario si cambia
    return data, user


class SellerListView(APIView):
    """GET: los vendedores (con o sin usuario), activos o no, con su tipo y sus ventas en curso.
    POST: da de alta uno: con `user` (alguien del equipo) o sólo con `name` (no entra al sistema)."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SALES_VIEW, 'POST': SETTINGS}

    def get(self, request):
        full = has_perm(request.user, SETTINGS)
        profiles = _sellers(request).annotate(
            active_sales=Count('sales', filter=Q(sales__status__in=ONGOING_STATUSES)),
        )
        rows = [_seller_row(profile, full, request) for profile in profiles]
        rows.sort(key=lambda row: (row['name'].lower(), row['id']))
        return Response(rows)

    def post(self, request):
        if not _body_is_object(request):
            return _not_an_object()
        data, user = _seller_data(request)
        try:
            with transaction.atomic():
                profile = SellerProfile.objects.create(
                    **data, user=user, created_by=request.user, updated_by=request.user,
                )
                _seller_audit(request, profile, 'create', {
                    field: {'old': None, 'new': data[field]} for field in SELLER_FIELDS
                })
        except IntegrityError as exc:  # dos altas a la vez del mismo usuario
            raise ValidationError({'user': 'Ese usuario ya es vendedor.'}) from exc
        return Response(_seller_row(profile, full=True, request=request), status=status.HTTP_201_CREATED)


class SellerCandidatesView(APIView):
    """GET: usuarios activos del equipo que todavía no son vendedores (para darlos de alta)."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SETTINGS}

    def get(self, request):
        users = _tenant_users(request).filter(is_active=True, constructora_seller_profile__isnull=True)
        rows = [{'id': user.pk, 'name': user.get_full_name() or user.email, 'email': user.email} for user in users]
        rows.sort(key=lambda row: (row['name'].lower(), row['id']))
        return Response(rows)


class SellerDetailView(APIView):
    """PUT: reemplaza los datos del vendedor (tipo, notas, documento, contacto, cuenta, si sigue
    activo). A uno sin usuario se le puede enlazar uno del equipo con `user`."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'PUT': SETTINGS}

    def put(self, request, pk):
        if not _body_is_object(request):
            return _not_an_object()
        with transaction.atomic():
            profile = get_object_or_404(_sellers(request).select_for_update(of=('self',)), pk=pk)
            had_user = profile.user_id is not None
            data, user = _seller_data(request, profile)
            changes = {
                field: {'old': getattr(profile, field), 'new': data[field]}
                for field in SELLER_FIELDS if getattr(profile, field) != data[field]
            }
            for field in changes:
                setattr(profile, field, data[field])
            fields = list(changes)
            if user is not None and not had_user:
                profile.user = user
                fields.append('user')
                changes['user'] = {'old': None, 'new': user.pk}
            if fields:
                profile.updated_by = request.user
                try:
                    with transaction.atomic():
                        profile.save(update_fields=[*fields, 'updated_by', 'updated_at'])
                except IntegrityError as exc:
                    raise ValidationError({'user': 'Ese usuario ya es vendedor.'}) from exc
                _seller_audit(request, profile, 'update', changes)
        return Response(_seller_row(_count_sales(profile), full=True, request=request))


class SellerPhotoView(APIView):
    """Foto de perfil del vendedor. POST (multipart `image`): la pone o la cambia. DELETE: la quita."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'POST': SETTINGS, 'DELETE': SETTINGS}

    def _replace(self, request, pk, upload):
        with transaction.atomic():
            profile = get_object_or_404(_sellers(request).select_for_update(of=('self',)), pk=pk)
            old = profile.photo.name if profile.photo else ''
            if upload is not None or old:
                profile.photo = upload
                profile.updated_by = request.user
                profile.save(update_fields=['photo', 'updated_by', 'updated_at'])
                if old:
                    storage = profile.photo.storage
                    transaction.on_commit(lambda: storage.delete(old))
                _seller_audit(request, profile, 'update', {'photo': {'old': bool(old), 'new': upload is not None}})
        return Response(_seller_row(_count_sales(profile), full=True, request=request))

    def post(self, request, pk):
        get_object_or_404(_sellers(request), pk=pk)  # 404 antes que el 400 del archivo
        serializer = ProjectPhotoUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return self._replace(request, pk, serializer.validated_data['image'])

    def delete(self, request, pk):
        return self._replace(request, pk, None)


# ---------------------------------------------------------------------------
# Impresos PDF
# ---------------------------------------------------------------------------


class PdfRenderer(BaseRenderer):
    """Deja pasar `Accept: application/pdf`; los errores (403/404) salen como JSON (ver `_PdfView`)."""

    media_type = 'application/pdf'
    format = 'pdf'
    charset = None
    render_style = 'binary'

    def render(self, data, accepted_media_type=None, renderer_context=None):
        if isinstance(data, bytes):
            return data
        return json.dumps(data, ensure_ascii=False).encode('utf-8')


class _PdfView(APIView):
    """Base de los impresos: `sales.view`; `inline` salvo `?download=1` (adjunto); el balance, el recibo y
    el comprobante de comisión admiten `?formato=ticket` (80 mm)."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SALES_VIEW}
    renderer_classes = [JSONRenderer, PdfRenderer]

    def finalize_response(self, request, response, *args, **kwargs):
        # Un error (401/403/404) pedido con `Accept: application/pdf` es JSON: que lo diga su
        # Content-Type. El PDF sale como HttpResponse y no pasa por aquí.
        if isinstance(response, Response) and isinstance(getattr(request, 'accepted_renderer', None), PdfRenderer):
            request.accepted_renderer = JSONRenderer()
            request.accepted_media_type = JSONRenderer.media_type
        return super().finalize_response(request, response, *args, **kwargs)

    @staticmethod
    def _formato(request) -> str:
        """`?formato=carta|ticket` (carta si no viene; otro valor → 400). Sólo lo leen los impresos
        que tienen ticket de 80 mm: balance, recibo y comprobante de comisión."""
        from apps.loans.printing import parse_formato

        return parse_formato(request, 'carta', set(printouts.FORMATOS))

    @staticmethod
    def _pdf(request, content: bytes, filename: str) -> HttpResponse:
        disposition = 'attachment' if request.query_params.get('download') == '1' else 'inline'
        response = HttpResponse(content, content_type='application/pdf')
        response['Content-Disposition'] = f'{disposition}; filename="{filename}"'
        response['Cache-Control'] = 'private, no-store'  # datos del comprador
        return response


class PromisePreviewView(_PdfView):
    """POST: promesa de ejemplo con datos ficticios y las cláusulas que se están editando (o las modelo si
    vienen vacías). No guarda nada ni toca ventas reales."""

    permission_codes = {'POST': SETTINGS}

    def post(self, request):
        serializer = PromisePreviewSerializer(data=request.data if isinstance(request.data, dict) else {})
        serializer.is_valid(raise_exception=True)
        today = timezone.localdate()
        content = printouts.render_promise(
            printouts.sample_sale(today), today=today, user=request.user, tenant=getattr(request, 'tenant', None),
            clauses=serializer.validated_data.get('promise_clauses', ''), example=True,
        )
        return self._pdf(request, content, 'promesa-ejemplo.pdf')


class SaleBalancePdfView(_PdfView):
    def get(self, request, pk):
        sale = get_object_or_404(printouts.sale_queryset(), pk=pk)
        render = printouts.render_balance_ticket if self._formato(request) == 'ticket' else printouts.render_balance
        content = render(
            sale, today=timezone.localdate(), user=request.user, tenant=getattr(request, 'tenant', None),
        )
        return self._pdf(request, content, f'balance-{sale.number}.pdf')


class SaleStatementPdfView(_PdfView):
    def get(self, request, pk):
        sale = get_object_or_404(printouts.sale_queryset(), pk=pk)
        content = printouts.render_statement(
            sale, today=timezone.localdate(), user=request.user, tenant=getattr(request, 'tenant', None),
        )
        return self._pdf(request, content, f'estado-{sale.number}.pdf')


class PaymentReceiptPdfView(_PdfView):
    def get(self, request, pk):
        payment = get_object_or_404(printouts.payment_queryset(), pk=pk)
        render = printouts.render_receipt_ticket if self._formato(request) == 'ticket' else printouts.render_receipt
        content = render(payment, user=request.user, tenant=getattr(request, 'tenant', None))
        return self._pdf(request, content, f'recibo-{payment.number}.pdf')


class CommissionReceiptPdfView(_PdfView):
    """Comprobante del pago de una comisión (`commissions.view`); sólo de una pagada (400 si no)."""

    permission_codes = {'GET': COMMISSIONS_VIEW}

    def get(self, request, pk):
        commission = get_object_or_404(
            Commission.objects.select_related(
                'sale__customer', 'sale__unit__building__project', 'sale__unit__unit_type',
                'seller__user', 'paid_by', 'bank_account',
            ),
            pk=pk,
        )
        if commission.status != Commission.Status.PAGADA:
            return Response(
                {'detail': 'La comisión no está pagada: todavía no tiene comprobante.', 'code': 'comision_sin_pagar'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        render = (
            printouts.render_commission_receipt_ticket if self._formato(request) == 'ticket'
            else printouts.render_commission_receipt
        )
        content = render(commission, user=request.user, tenant=getattr(request, 'tenant', None))
        return self._pdf(request, content, f'comision-{commission.sale.number}.pdf')


class SalePromisePdfView(_PdfView):
    """Promesa de compraventa de la venta; no se genera para una cancelada (400)."""

    def get(self, request, pk):
        sale = get_object_or_404(printouts.sale_queryset(), pk=pk)
        if sale.status == Sale.Status.CANCELADA:
            return Response(
                {'detail': f'La venta {sale.number} está cancelada: no se genera la promesa de compraventa.',
                 'code': 'venta_cancelada'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        content = printouts.render_promise(
            sale, today=timezone.localdate(), user=request.user, tenant=getattr(request, 'tenant', None),
            clauses=get_settings().promise_clauses,
        )
        return self._pdf(request, content, f'promesa-{sale.number}.pdf')
