"""Vistas del módulo Constructora: inventario y ventas."""
from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from django.db.models import DecimalField, F, Q, Sum, Value
from django.db.models.functions import Coalesce
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.models import AuditLog
from apps.core.permissions import ModuleEnabled
from apps.users.authz import ViewPermissionRequired

from .models import Building, ExchangeRate, PlanItem, Project, Sale, Unit, UnitType
from .rates import PAIR, rate_for
from .sales import SaleError, _tenant, cancel_sale, create_sale, initial_for, mark_delivered
from .serializers import (
    ExchangeRateSerializer,
    BuildingSerializer,
    PlanParamsSerializer,
    PlanPreviewLineSerializer,
    ProjectSerializer,
    SaleCancelSerializer,
    SaleCreateSerializer,
    SaleDetailSerializer,
    SaleSerializer,
    UnitSerializer,
    UnitTypeSerializer,
)

PERMISSION_CLASSES = [IsAuthenticated, ModuleEnabled.de('constructora'), ViewPermissionRequired]
SALES_VIEW = 'constructora.sales.view'
SALES_CREATE = 'constructora.sales.create'
SALES_CANCEL = 'constructora.sales.cancel'
SETTINGS = 'constructora.settings'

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


class ProjectViewSet(InventoryViewSet):
    queryset = Project.objects.all()
    serializer_class = ProjectSerializer
    permission_codes = {**CRUD_CODES, 'units': VIEW}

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
            .select_related('building__project', 'unit_type')
        )
        return Response(UnitSerializer(unidades, many=True, context={'request': request}).data)


class BuildingViewSet(InventoryViewSet):
    queryset = Building.objects.select_related('project')
    serializer_class = BuildingSerializer
    filterset_fields = ['project']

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
    queryset = Unit.objects.select_related('building__project', 'unit_type')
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


def _sale_error(exc):
    return ValidationError({'detail': str(exc)})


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


class SaleViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.CreateModelMixin,
    viewsets.GenericViewSet,
):
    """Ventas: listar, ver (con plan), crear, cancelar y entregar. No hay PATCH ni DELETE."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {
        'list': SALES_VIEW,
        'retrieve': SALES_VIEW,
        'create': SALES_CREATE,
        'cancel': SALES_CANCEL,
        'deliver': SALES_CREATE,
    }
    filterset_fields = ['status', 'unit', 'unit__building__project', 'customer', 'seller']

    def get_queryset(self):
        qs = Sale.objects.select_related('customer', 'seller', 'unit__building__project')
        if self.action == 'list':
            # Con agregados Django ignora Meta.ordering: el orden va explícito.
            qs = qs.order_by('-reservation_date', '-number')
            cobrable = ~Q(items__kind=PlanItem.Kind.ENTREGA)
            cero = Value(Decimal('0'), output_field=DecimalField(max_digits=14, decimal_places=2))
            qs = qs.annotate(
                paid_total_annotated=Coalesce(Sum('items__paid_amount', filter=cobrable), cero),
                amount_total=Coalesce(Sum('items__amount', filter=cobrable), cero),
            ).annotate(pending_total_annotated=F('amount_total') - F('paid_total_annotated'))
        else:
            qs = qs.prefetch_related('items')
        return qs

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
                seller=data.get('seller') or request.user,
                agreed_price=data['agreed_price'],
                initial_pct=data['initial_pct'],
                lines=data['plan_lines'],
                reservation_date=data['reservation_date'],
                user=request.user,
            )
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response(self._detail(sale), status=status.HTTP_201_CREATED)

    def _detail(self, sale):
        sale = Sale.objects.select_related(
            'customer', 'seller', 'unit__building__project'
        ).prefetch_related('items').get(pk=sale.pk)
        return SaleDetailSerializer(sale, context=self.get_serializer_context()).data

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        sale = self.get_object()
        serializer = SaleCancelSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            collected = cancel_sale(sale, reason=serializer.validated_data['reason'], user=request.user)
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response({'sale': self._detail(sale), 'monto_cobrado': f'{collected:.2f}'})

    @action(detail=True, methods=['post'])
    def deliver(self, request, pk=None):
        sale = self.get_object()
        try:
            mark_delivered(sale, request.user)
        except SaleError as exc:
            raise _sale_error(exc) from exc
        return Response(self._detail(sale))


class ExchangeRateTodayView(APIView):
    """Tasa vigente hoy (manual del tenant o de referencia); `rate` es null si no hay ninguna."""

    permission_classes = PERMISSION_CLASSES
    permission_codes = {'GET': SALES_VIEW}

    def get(self, request):
        rate = rate_for(timezone.localdate())
        if rate is None:
            return Response({'rate': None})
        data = {
            'buy': f'{rate.buy:.4f}',
            'sell': f'{rate.sell:.4f}',
            'date': rate.date.isoformat(),
            'source': rate.source,
            'is_fallback': rate.is_fallback,
        }
        if rate.source == 'bcrd':
            data['credit'] = {'label': 'Tasa: Divisa', 'url': 'https://divisa.do'}
        return Response({'rate': data})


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
            existing = ExchangeRate.objects.select_for_update().filter(date=day, pair=PAIR).first()
            old = None if existing is None else {'buy': str(existing.buy), 'sell': str(existing.sell)}
            if existing is None:
                rate = ExchangeRate.objects.create(
                    date=day, pair=PAIR, buy=data['buy'], sell=data['sell'],
                    set_by=request.user, created_by=request.user, updated_by=request.user,
                )
            else:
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
