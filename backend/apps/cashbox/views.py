"""Views for Cash Management."""
import logging
from decimal import Decimal
from django.utils import timezone
from django.db.models import Sum, Q
from rest_framework import mixins, viewsets, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.exceptions import ValidationError
from django_filters.rest_framework import DjangoFilterBackend
from moneyed import Money
from rest_framework import filters

from apps.users.authz import ViewPermissionRequired

from .printing import CLOSED_STATUSES, session_summary_data
from .models import BankAccount, CashRegister, CashSession, CashMovement, DenominationCount
from .serializers import (
    BankAccountSerializer,
    CashRegisterSerializer,
    CashSessionSerializer,
    CashSessionOpenSerializer,
    CashSessionCloseSerializer,
    CashMovementSerializer,
    CashMovementCreateSerializer,
    DenominationCountSerializer,
)

logger = logging.getLogger(__name__)


class CanManageCashOperations(ViewPermissionRequired):
    """Caja: el código sale de `view.permission_codes` (cashbox.* del catálogo, D6).

    Conserva el nombre histórico para los imports. Ya no mira el rol: dueño y superusuario
    tienen todos los códigos; el resto, los de su Role. Lo que el mapa no nombra se niega.
    """


class CashRegisterViewSet(viewsets.ModelViewSet):
    """CRUD for cash registers."""
    queryset = CashRegister.objects.all()
    serializer_class = CashRegisterSerializer
    permission_classes = [IsAuthenticated, CanManageCashOperations]
    # Crear y editar una caja exigen lo mismo que abrir turno; borrarla, administrar cajas.
    permission_codes = {
        'list': 'cashbox.view',
        'retrieve': 'cashbox.view',
        'create': 'cashbox.open',
        'update': 'cashbox.open',
        'partial_update': 'cashbox.open',
        'destroy': 'cashbox.registers',
    }
    filter_backends = [filters.SearchFilter]
    search_fields = ['name', 'code']

    def perform_destroy(self, instance):
        # Borrar una caja arrastraría sus sesiones cerradas (y su diferencia) del libro.
        if instance.sessions.exists():
            raise ValidationError({'detail': 'La caja tiene sesiones registradas; desactívela en lugar de eliminarla.'})
        instance.delete()


class CashSessionViewSet(viewsets.ReadOnlyModelViewSet):
    """
    Cash session management — open, close, view sessions.
    """
    queryset = CashSession.objects.select_related('register', 'cashier', 'closed_by').all()
    serializer_class = CashSessionSerializer
    permission_classes = [IsAuthenticated, CanManageCashOperations]
    permission_codes = {
        'list': 'cashbox.view',
        'retrieve': 'cashbox.view',
        'open_session': 'cashbox.open',
        'close_session': 'cashbox.close',
        'session_movements': 'cashbox.view',
        'session_summary': 'cashbox.view',
        'close_pdf': 'cashbox.view',
        'active_sessions': 'cashbox.view',
    }
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ['register', 'status', 'cashier']
    ordering_fields = ['opened_at', 'closed_at']
    ordering = ['-opened_at']

    @action(detail=False, methods=['post'], url_path='open')
    def open_session(self, request):
        """Open a new cash session (apertura de caja)."""
        serializer = CashSessionOpenSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        register_id = serializer.validated_data['register']

        # Check no open session exists for this register
        open_session = CashSession.objects.filter(
            register_id=register_id, status='open'
        ).first()
        if open_session:
            return Response(
                {'error': f'Ya existe una sesión abierta para esta caja (desde {open_session.opened_at.strftime("%d/%m/%Y %H:%M")})'},
                status=status.HTTP_409_CONFLICT,
            )

        try:
            register = CashRegister.objects.get(id=register_id)
        except CashRegister.DoesNotExist:
            return Response({'error': 'Caja no encontrada'}, status=status.HTTP_404_NOT_FOUND)

        # La caja abre en la moneda por defecto de la financiera (la que muestra la pantalla),
        # no en el DOP del modelo; el cierre y los movimientos manuales siguen a la sesión.
        moneda = getattr(getattr(request, 'tenant', None), 'default_currency', None) or 'DOP'
        session = CashSession.objects.create(
            register=register,
            cashier=request.user,
            opening_balance=Money(serializer.validated_data['opening_balance'], moneda),
            opening_notes=serializer.validated_data.get('opening_notes', ''),
            status='open',
            created_by=request.user,
        )

        return Response(
            CashSessionSerializer(session).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['post'], url_path='close')
    def close_session(self, request, pk=None):
        """Close a cash session (cierre de caja)."""
        session = self.get_object()

        if session.status != 'open':
            return Response(
                {'error': 'Esta sesión no está abierta'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = CashSessionCloseSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        closing_balance = serializer.validated_data['closing_balance']

        # Esperado y diferencia sólo en la moneda de la sesión: los movimientos en otra
        # moneda salen aparte (`otras_monedas`) y no descuadran la caja.
        opening = Decimal(str(session.opening_balance.amount))
        expected = opening + Decimal(session.total_inflows) - Decimal(session.total_outflows)
        difference = closing_balance - expected

        moneda = session.moneda
        session.closing_balance = Money(closing_balance, moneda)
        session.expected_balance = Money(expected, moneda)
        session.difference = Money(difference, moneda)
        session.closing_notes = serializer.validated_data.get('closing_notes', '')
        session.closed_at = timezone.now()
        session.closed_by = request.user
        session.status = 'closed'
        session.save()

        return Response(CashSessionSerializer(session).data)

    @action(detail=True, methods=['get'], url_path='movements')
    def session_movements(self, request, pk=None):
        """Get all movements for a session."""
        session = self.get_object()
        movements = session.movements.all().order_by('-created_at')
        serializer = CashMovementSerializer(movements, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['get'], url_path='summary')
    def session_summary(self, request, pk=None):
        """Get session summary with category totals."""
        data = session_summary_data(self.get_object())
        opening, inflows, outflows = data['opening_balance'], data['total_inflows'], data['total_outflows']
        return Response({
            'session_id': data['session_id'],
            'register': data['register'],
            'status': data['status'],
            'currency': data['currency'],
            'opened_at': data['opened_at'],
            'closed_at': data['closed_at'],
            'opening_balance': float(opening),
            'total_inflows': float(inflows),
            'total_outflows': float(outflows),
            'expected_balance': float(opening) + float(inflows) - float(outflows),
            'closing_balance': float(data['closing_balance']) if data['closing_balance'] else None,
            'difference': float(data['difference']) if data['difference'] else None,
            'inflows_by_category': [
                {'category': i['category'], 'total': float(i['total'])} for i in data['inflows_by_category']
            ],
            'outflows_by_category': [
                {'category': o['category'], 'total': float(o['total'])} for o in data['outflows_by_category']
            ],
            'otras_monedas': data['otras_monedas'],
            'movement_count': data['movement_count'],
        })

    @action(detail=True, methods=['get'], url_path='close-pdf')
    def close_pdf(self, request, pk=None):
        """Cierre de caja en PDF (sólo sesiones cerradas). ``?formato=carta|ticket``."""
        from apps.core.printing.render import pdf_response
        from apps.loans.printing import parse_formato

        from .printing import render_session_close

        session = self.get_object()
        if session.status not in CLOSED_STATUSES:
            return Response({'error': 'La caja sigue abierta'}, status=status.HTTP_400_BAD_REQUEST)
        formato = parse_formato(request, 'carta', {'carta', 'ticket'})
        filename = f'cierre_caja_{session.register.code}_{timezone.localtime(session.opened_at):%Y%m%d}.pdf'
        return pdf_response(render_session_close(session, formato), filename, inline=False)

    @action(detail=False, methods=['get'], url_path='active')
    def active_sessions(self, request):
        """Get all currently open sessions."""
        sessions = CashSession.objects.filter(status='open').select_related('register', 'cashier')
        return Response(CashSessionSerializer(sessions, many=True).data)


class CashMovementViewSet(viewsets.ModelViewSet):
    """CRUD for cash movements."""
    queryset = CashMovement.objects.select_related(
        'session', 'session__register', 'recorded_by', 'loan_payment', 'loan'
    ).all()
    permission_classes = [IsAuthenticated, CanManageCashOperations]
    permission_codes = {
        'list': 'cashbox.view',
        'retrieve': 'cashbox.view',
        'create': 'cashbox.movements',
        'update': 'cashbox.movements',
        'partial_update': 'cashbox.movements',
        'destroy': 'cashbox.movements',
    }
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter, filters.SearchFilter]
    filterset_fields = ['session', 'movement_type', 'category']
    search_fields = ['description', 'reference', 'customer_name']
    ordering_fields = ['created_at', 'amount']
    ordering = ['-created_at']

    def get_serializer_class(self):
        if self.action in ['create', 'update', 'partial_update']:
            return CashMovementCreateSerializer
        return CashMovementSerializer

    def perform_create(self, serializer):
        serializer.save(recorded_by=self.request.user)

    @staticmethod
    def _ensure_session_open(movement):
        if movement.session.status != 'open':
            raise ValidationError({'detail': 'La sesión de caja no está abierta.'})

    def perform_update(self, serializer):
        self._ensure_session_open(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._ensure_session_open(instance)
        instance.delete()


class DenominationCountViewSet(viewsets.ModelViewSet):
    """CRUD for denomination counts."""
    queryset = DenominationCount.objects.select_related('session').all()
    serializer_class = DenominationCountSerializer
    permission_classes = [IsAuthenticated, CanManageCashOperations]
    permission_codes = {
        'list': 'cashbox.view',
        'retrieve': 'cashbox.view',
        'create': 'cashbox.movements',
        'update': 'cashbox.movements',
        'partial_update': 'cashbox.movements',
        'destroy': 'cashbox.movements',
    }
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ['session', 'count_type']

    @staticmethod
    def _ensure_session_open(session):
        # Mismo invariante que los movimientos: el conteo físico de un turno cerrado no se reescribe.
        if session.status != 'open':
            raise ValidationError({'detail': 'La sesión de caja no está abierta.'})

    def perform_create(self, serializer):
        self._ensure_session_open(serializer.validated_data['session'])
        serializer.save()

    def perform_update(self, serializer):
        self._ensure_session_open(serializer.instance.session)
        self._ensure_session_open(serializer.validated_data.get('session', serializer.instance.session))
        serializer.save()

    def perform_destroy(self, instance):
        self._ensure_session_open(instance.session)
        instance.delete()


class BankAccountViewSet(mixins.CreateModelMixin, mixins.RetrieveModelMixin,
                         mixins.UpdateModelMixin, mixins.ListModelMixin,
                         viewsets.GenericViewSet):
    """Cuentas de banco: sin DELETE, una cuenta con movimientos se desactiva (`is_active`)."""
    queryset = BankAccount.objects.all()
    serializer_class = BankAccountSerializer
    permission_classes = [IsAuthenticated, CanManageCashOperations]
    permission_codes = {
        'list': 'cashbox.view',
        'retrieve': 'cashbox.view',
        'create': 'cashbox.registers',
        'update': 'cashbox.registers',
        'partial_update': 'cashbox.registers',
    }
    filter_backends = [filters.SearchFilter]
    search_fields = ['bank_name', 'name']

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.query_params.get('active') in ('1', 'true', 'True'):
            qs = qs.filter(is_active=True)
        return qs

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user, updated_by=self.request.user)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)
