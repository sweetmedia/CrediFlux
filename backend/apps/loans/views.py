"""
Views and viewsets for loan module
"""
import logging
import re

from rest_framework import viewsets, status, filters
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.views import APIView
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from django_filters.rest_framework import DjangoFilterBackend
from django.utils import timezone
from django.db.models import DecimalField, Exists, Min, OuterRef, Prefetch, Q, Subquery, Sum, Count, Value
from django.db.models.functions import Coalesce, Replace
from django.http import HttpResponse, HttpResponseNotAllowed
from django.core.exceptions import ValidationError as DjangoValidationError
from decimal import Decimal
from django.db import transaction

from .models import Customer, CustomerDocument, Loan, LoanSchedule, LoanPayment, Collateral, PaymentAllocation
from .filters import LoanPaymentFilter
from .models_collections import CollectionReminder, CollectionContact
from .models_guarantors import Guarantor
from .services.guarantors import guarantor_of
from .services.arrears import (
    arrears_since_expr, customer_arrears_since_expr, customer_in_arrears, customer_in_arrears_q, loan_in_arrears_expr, loans_in_arrears,
    pending_late_fees_expr, unpaid_past_due_schedules,
)
from .services.contracts import (
    create_contract_for_loan, fijar_minimo_del_contrato, render_contract_content,
)
from apps.tenants.currency import formato_monto
from apps.users.authz import has_perm
from .utils_ids import normalize_id_number
from apps.core.montos import (
    agregados_por_moneda,
    columna,
    moneda_con_datos,
    moneda_de_request,
    sumar_por_moneda,
)
from apps.core.ordering import StableOrderingFilter
from .serializers import (
    CustomerSerializer, CustomerListSerializer,
    CustomerDocumentSerializer, CustomerDocumentListSerializer,
    LoanSerializer, LoanListSerializer, LoanCreateSerializer,
    LoanScheduleSerializer, LoanPaymentSerializer, LoanPaymentCreateSerializer,
    CollateralSerializer, CollectionReminderSerializer, CollectionReminderCreateSerializer,
    CollectionContactSerializer, CollectionContactCreateSerializer,
    LoanCalculatorInputSerializer, LoanCalculatorResultSerializer,
    GuarantorSerializer, GuarantorListSerializer, SinPlantillaActiva,
)
from .permissions import CanManageCollections, CanManageLoans, CanRegisterPayments
from .policy import (
    LOAN_STATUSES_BEFORE_DISBURSEMENT, OPEN_CONTRACT_MESSAGE, OPEN_CONTRACT_STATUSES, TERMINAL_CONTRACT_STATUSES,
    contract_deletable, loan_has_open_contract, validate_approval,
)
from .locks import (
    LoanNotPending, lock_contract, lock_loan, lock_loan_contracts, lock_pending_loans, lock_row, lock_row_loans,
)
from .disbursement import (
    apply_disbursement, calculate_payment_amount, check_disbursable, generate_payment_schedule,
)

logger = logging.getLogger(__name__)


def _moneda_defecto(request):
    """Moneda por defecto de la financiera (la de los totales que no se separan)."""
    return getattr(getattr(request, 'tenant', None), 'default_currency', None) or 'DOP'


class CustomerViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing customers
    """
    queryset = Customer.objects.all()
    permission_classes = [IsAuthenticated, CanManageLoans]
    permission_codes = {
        'list': 'customers.view',
        'retrieve': 'customers.view',
        'create': 'customers.create',
        'update': 'customers.edit',
        'partial_update': 'customers.edit',
        'destroy': 'customers.delete',
        'guarantor_check': 'customers.view',
        'loans': 'loans.view',
        'statistics': 'customers.view',
        'stats': 'customers.view',
        'statement_pdf': 'customers.statement',
        'statement_preview': 'customers.statement',
    }
    filter_backends = [DjangoFilterBackend, StableOrderingFilter]
    filterset_fields = ['status', 'employment_status', 'id_type']
    # Los campos con «_» son anotaciones de la lista (`_annotate_list`): la cabecera
    # de la tabla ordena todo el directorio, no sólo la página.
    ordering_fields = [
        'created_at', 'first_name', 'last_name', 'customer_id', 'phone', 'status',
        '_active_loans', '_total_balance', '_last_payment_date', '_in_arrears',
    ]
    ordering = ['-created_at']

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.action in ('list', 'stats'):
            if self.request.query_params.get('in_arrears') in ('1', 'true', 'True'):
                queryset = queryset.filter(customer_in_arrears())
        if self.action == 'list':
            queryset = self._annotate_list(queryset, _moneda_defecto(self.request))
        return self._search(queryset)

    def paginate_queryset(self, queryset):
        """El balance por moneda de los clientes de la página, en una sola consulta."""
        page = super().paginate_queryset(queryset)
        if page is not None and self.action == 'list':
            self._saldos = self._saldos_por_cliente([c.pk for c in page])
        return page

    def get_serializer_context(self):
        context = super().get_serializer_context()
        saldos = getattr(self, '_saldos', None)
        if saldos is not None:
            context['saldos_por_cliente'] = saldos
        return context

    def _saldos_por_cliente(self, ids):
        """`{cliente: {moneda: 'saldo'}}` de los préstamos activos y en mora."""
        defecto = _moneda_defecto(self.request)
        filas = (
            Loan.objects.filter(customer__in=ids, status__in=['active', 'defaulted'])
            .order_by().values('customer', 'principal_amount_currency')
            .annotate(total=Sum('outstanding_balance'))
        )
        por_cliente = {}
        for fila in filas:
            if fila['total']:
                por_cliente.setdefault(fila['customer'], {})[fila['principal_amount_currency']] = (
                    f"{getattr(fila['total'], 'amount', fila['total']):.2f}"
                )
        return {
            c: {m: v[m] for m in sorted(v, key=lambda m: (m != defecto, m))} for c, v in por_cliente.items()
        }

    @staticmethod
    def _annotate_list(queryset, defecto='DOP'):
        """Préstamos, balance, último pago y mora por fila con subconsultas (sin N+1
        y sin multiplicar filas por los joins). `_total_balance` es el balance en la moneda
        por defecto de la financiera: sólo sirve para ordenar (la API muestra uno por moneda)."""
        money = DecimalField(max_digits=14, decimal_places=2)
        loans = Loan.objects.filter(customer=OuterRef('pk')).order_by().values('customer')

        def contar(qs):
            return Coalesce(Subquery(qs.annotate(n=Count('pk')).values('n')[:1]), Value(0))

        return queryset.annotate(
            _total_loans=contar(loans),
            _active_loans=contar(loans.filter(status='active')),
            _total_balance=Coalesce(
                Subquery(
                    loans.filter(status__in=['active', 'defaulted'], principal_amount_currency=defecto)
                    .annotate(s=Sum('outstanding_balance')).values('s')[:1],
                    output_field=money,
                ),
                Value(Decimal('0')),
                output_field=money,
            ),
            _last_payment_date=Subquery(
                LoanPayment.objects.filter(loan__customer=OuterRef('pk'), status='completed')
                .order_by('-payment_date').values('payment_date')[:1]
            ),
            _in_arrears=customer_in_arrears(),
            _arrears_since=customer_arrears_since_expr(),
        )

    def _search(self, queryset):
        search = (self.request.query_params.get('search') or '').strip()

        if not search:
            return queryset

        normalized_search = ''.join(ch for ch in search if ch.isalnum())
        queryset = queryset.annotate(
            normalized_id_number=Replace(
                Replace(
                    Replace('id_number', Value('-'), Value('')),
                    Value(' '), Value('')
                ),
                Value('_'), Value('')
            )
        )

        filters_q = (
            Q(customer_id__icontains=search) |
            Q(first_name__icontains=search) |
            Q(last_name__icontains=search) |
            Q(nickname__icontains=search) |
            Q(email__icontains=search) |
            Q(phone__icontains=search) |
            Q(id_number__icontains=search)
        )

        if normalized_search and normalized_search != search:
            filters_q |= Q(normalized_id_number__icontains=normalized_search)

        return queryset.filter(filters_q)

    def get_serializer_class(self):
        if self.action == 'list':
            return CustomerListSerializer
        return CustomerSerializer

    @action(detail=False, methods=['get'], url_path='guarantor-check')
    def guarantor_check(self, request):
        """¿Esta cédula es de un cliente y garantiza préstamos de otros?"""
        id_number = (request.query_params.get('id_number') or '').strip()
        digits = normalize_id_number(id_number)
        if not digits:
            raise ValidationError({'id_number': 'Indica la cédula a consultar.'})
        # Si la misma cédula está en dos fichas (otro formato), manda la más antigua.
        customer = Customer.objects.annotate(
            _digits=Replace(Replace('id_number', Value('-'), Value('')), Value(' '), Value(''))
        ).filter(_digits=digits).order_by('created_at', 'pk').first()
        return Response({
            'is_customer': customer is not None,
            'customer_id': str(customer.id) if customer else None,
            'guarantor_of': guarantor_of(
                id_number,
                exclude_customer_id=customer.id if customer else None,
                con_prestamo=has_perm(request.user, 'loans.view'),
            ),
        })

    @action(detail=True, methods=['get'])
    def loans(self, request, pk=None):
        """Get all loans for a customer"""
        customer = self.get_object()
        loans = customer.loans.select_related('loan_officer').annotate(_in_arrears=loan_in_arrears_expr())
        serializer = LoanListSerializer(loans, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def stats(self, request):
        """Conteos de la lista de clientes (respeta `search`), calculados en la BD."""
        month_start = timezone.localtime().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        data = self.get_queryset().aggregate(
            total=Count('pk'),
            active=Count('pk', filter=Q(status='active')),
            inactive=Count('pk', filter=Q(status='inactive')),
            blacklisted=Count('pk', filter=Q(status='blacklisted')),
            in_arrears=Count('pk', filter=customer_in_arrears_q()),
            new_this_month=Count('pk', filter=Q(created_at__gte=month_start)),
        )
        return Response(data)

    @action(detail=True, methods=['get'])
    def statistics(self, request, pk=None):
        """Get customer statistics"""
        customer = self.get_object()
        loans = customer.loans.all()
        defecto = _moneda_defecto(request)

        stats = {
            'total_loans': loans.count(),
            'active_loans': loans.filter(status='active').count(),
            'paid_loans': loans.filter(status='paid').count(),
            'defaulted_loans': loans.filter(status='defaulted').count(),
            # Montos por moneda (no se suman RD$ con US$).
            'total_borrowed': sumar_por_moneda(
                loans, 'principal_amount_currency', Sum('principal_amount'), defecto=defecto,
            ),
            'total_outstanding': sumar_por_moneda(
                loans.filter(status='active'), 'principal_amount_currency',
                Sum('outstanding_balance'), defecto=defecto,
            ),
        }

        return Response(stats)

    def _statement_response(self, request, inline: bool):
        from apps.core.printing.render import pdf_response

        from .printing.statement import render_statement

        customer = self.get_object()
        # ?incluir_incumplidos=1 suma los préstamos en incumplimiento; cualquier otro valor, no.
        incluir = (request.query_params.get('incluir_incumplidos') or '').strip().lower() in ('1', 'true', 'si', 'sí')
        return pdf_response(
            render_statement(customer, incluir), f'estado_cuenta_{customer.customer_id}.pdf', inline=inline
        )

    @action(detail=True, methods=['get'], url_path='statement-pdf')
    def statement_pdf(self, request, pk=None):
        """Estado de cuenta del cliente en PDF (descarga). ``?incluir_incumplidos=1`` suma los préstamos en mora."""
        return self._statement_response(request, inline=False)

    @action(detail=True, methods=['get'], url_path='statement-preview')
    def statement_preview(self, request, pk=None):
        """Estado de cuenta del cliente en PDF (vista en el navegador)."""
        return self._statement_response(request, inline=True)


class CustomerDocumentViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing customer documents
    """
    queryset = CustomerDocument.objects.select_related('customer', 'verified_by').all()
    permission_classes = [IsAuthenticated, CanManageLoans]
    # Subir, cambiar o borrar un documento (y marcarlo principal) edita la ficha del cliente.
    permission_codes = {
        'list': 'customers.documents.view',
        'retrieve': 'customers.documents.view',
        'expired': 'customers.documents.view',
        'pending_verification': 'customers.documents.view',
        'create': 'customers.edit',
        'update': 'customers.edit',
        'partial_update': 'customers.edit',
        'destroy': 'customers.edit',
        'mark_primary': 'customers.edit',
        'verify': 'customers.documents.verify',
        'reject': 'customers.documents.verify',
    }
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['customer', 'document_type', 'verification_status', 'is_primary']
    search_fields = ['title', 'description', 'customer__customer_id', 'customer__first_name', 'customer__last_name']
    ordering_fields = ['created_at', 'expiry_date', 'verification_status']
    ordering = ['-created_at']

    def get_serializer_class(self):
        if self.action == 'list':
            return CustomerDocumentListSerializer
        return CustomerDocumentSerializer

    def perform_create(self, serializer):
        """Auto-assign created_by user"""
        serializer.save(created_by=self.request.user)

    @action(detail=True, methods=['post'])
    def verify(self, request, pk=None):
        """
        Verify a customer document.
        Only admin, manager, or loan_officer can verify documents.
        """
        document = self.get_object()

        if document.verification_status == 'verified':
            return Response(
                {'error': 'El documento ya ha sido verificado'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Update document
        document.verification_status = 'verified'
        document.verified_by = request.user
        document.verified_at = timezone.now()
        document.rejection_reason = None
        document.save()

        serializer = self.get_serializer(document)
        return Response({
            'message': 'Documento verificado exitosamente',
            'document': serializer.data
        })

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        """
        Reject a customer document.
        Only admin, manager, or loan_officer can reject documents.
        """
        document = self.get_object()

        # Get rejection reason from request (required)
        rejection_reason = request.data.get('reason', '')
        if not rejection_reason:
            return Response(
                {'error': 'Se requiere especificar el motivo del rechazo'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Update document
        document.verification_status = 'rejected'
        document.verified_by = request.user
        document.verified_at = timezone.now()
        document.rejection_reason = rejection_reason
        document.save()

        serializer = self.get_serializer(document)
        return Response({
            'message': 'Documento rechazado',
            'document': serializer.data
        })

    @action(detail=True, methods=['post'])
    def mark_primary(self, request, pk=None):
        """Mark this document as primary for its type"""
        document = self.get_object()

        # Unmark all other documents of same type for this customer
        CustomerDocument.objects.filter(
            customer=document.customer,
            document_type=document.document_type,
            is_primary=True
        ).exclude(id=document.id).update(is_primary=False)

        # Mark this document as primary
        document.is_primary = True
        document.save()

        return Response({
            'message': 'Documento marcado como principal',
            'document': self.get_serializer(document).data
        })

    @action(detail=False, methods=['get'])
    def expired(self, request):
        """Get all expired documents"""
        today = timezone.localdate()
        expired_docs = self.get_queryset().filter(
            expiry_date__lt=today
        ).exclude(verification_status='expired')

        serializer = self.get_serializer(expired_docs, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def pending_verification(self, request):
        """Get all documents pending verification"""
        pending_docs = self.get_queryset().filter(
            verification_status='pending'
        )

        serializer = self.get_serializer(pending_docs, many=True)
        return Response(serializer.data)


def _lock_contract(contract):
    """locks.lock_contract (compartido con el admin) con 404 si el contrato ya no existe.

    Otra petición pudo borrarlo entre get_object() y el bloqueo: se responde 404, no 500.
    """
    from .models_contracts import Contract

    try:
        return lock_contract(contract)
    except Contract.DoesNotExist:
        raise NotFound('El contrato ya no existe; pudo haber sido eliminado por otra operación.')


def _lock_loan_then_contract(contract):
    """Bloquea el préstamo del contrato y después el contrato (orden préstamo → contrato).

    Para las acciones que pueden pasar el contrato a un estado abierto: la regla de un solo
    contrato abierto (policy.loan_has_open_contract) se decide sobre el préstamo bloqueado. El
    préstamo de un contrato no cambia nunca. Si otra petición borró el préstamo (y con él el
    contrato) antes del bloqueo, 404 como _lock_contract. Devuelve (préstamo, contrato) bloqueados.
    """
    try:
        loan = lock_loan(contract.loan_id)
    except Loan.DoesNotExist:
        raise NotFound('El contrato ya no existe; pudo haber sido eliminado por otra operación.')
    return loan, _lock_contract(contract)


def _open_contract_conflict(loan, contract):
    """400 si el contrato pasaría a abierto mientras otro contrato del préstamo lo está; si no, None.

    Sólo cuenta el paso de no abierto a abierto (un contrato abierto que sigue abierto no cambia la
    cuenta); como el contrato aún no está abierto, la regla nunca lo cuenta a él. `loan` debe
    estar bloqueado.
    """
    if contract.status not in OPEN_CONTRACT_STATUSES and loan_has_open_contract(loan):
        return Response({'error': OPEN_CONTRACT_MESSAGE}, status=status.HTTP_400_BAD_REQUEST)
    return None


def _terminal_contract_response(contract):
    """400 si el contrato está cancelado o completado; None si se puede seguir."""
    if contract.status in TERMINAL_CONTRACT_STATUSES:
        return Response(
            {'error': 'Este contrato está cancelado o completado y ya no se puede firmar ni activar; '
                      'genere uno nuevo.'},
            status=status.HTTP_400_BAD_REQUEST
        )
    return None


SIGNATURE_LINK_MAX_DAYS = 30


def _parse_days_valid(value):
    """Vigencia del enlace de firma en días (1..30) o None si no es un entero válido.

    Acepta enteros y cadenas de dígitos ASCII con espacios alrededor (formularios); rechaza
    booleanos, decimales, signos, vacíos y dígitos no ASCII ("²", "٣"). Nunca lanza: todo lo que
    no sea un entero válido devuelve None (400), no un 500.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        days = value
    elif isinstance(value, str) and re.fullmatch(r'[0-9]{1,3}', value.strip(), flags=re.ASCII):
        days = int(value.strip())
    else:
        return None
    if not 1 <= days <= SIGNATURE_LINK_MAX_DAYS:
        return None
    return days


class LoanViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing loans
    """
    queryset = Loan.objects.select_related(
        'customer', 'loan_officer', 'collector', 'approved_by', 'rejected_by'
    ).prefetch_related(
        'payment_schedules', 'payments', 'collaterals'
    ).all()
    permission_classes = [IsAuthenticated, CanManageLoans]
    filter_backends = [DjangoFilterBackend, StableOrderingFilter]
    filterset_fields = ['status', 'loan_type', 'customer', 'loan_officer']
    # Borrar (sólo pendientes o rechazados) es editar el expediente: no hay loans.delete.
    # El maker-checker del desembolso es regla aparte (policy.validate_disbursement).
    permission_codes = {
        'list': 'loans.view',
        'retrieve': 'loans.view',
        'schedule': 'loans.view',
        'payments': 'payments.view',
        'balance_report': 'loans.view',
        'amortization_pdf': 'loans.view',
        'disbursement_ticket': 'loans.view',
        # Un acto legal que se redacta a partir del préstamo: el mismo permiso que generar contratos.
        'intimacion_pdf': 'contracts.create',
        'statistics': 'loans.view',
        'stats': 'loans.view',
        'dashboard_statistics': 'loans.view',
        'create': 'loans.create',
        'update': 'loans.edit',
        'partial_update': 'loans.edit',
        'destroy': 'loans.edit',
        'approve': 'loans.approve',
        'reject': 'loans.reject',
        'disburse': 'loans.disburse',
        # F3b-1b: además del permiso, la vista exige motivo y el TOTP de un dueño o admin.
        'waive_late_fee': 'late_fees.waive',
        'void_late_fee_waiver': 'late_fees.waive',
        'late_fee_waivers': 'loans.view',
    }
    # Los campos con «_» son anotaciones de la lista (`_annotate_list`): la cabecera de la
    # tabla ordena toda la cartera, no sólo la página.
    ordering_fields = [
        'created_at', 'disbursement_date', 'principal_amount', 'loan_number',
        'customer__first_name', 'customer__last_name', 'loan_type', 'interest_type', 'interest_rate',
        'outstanding_balance', 'status', '_paid_installments', '_next_payment_date', '_in_arrears',
    ]
    ordering = ['-created_at']

    def perform_destroy(self, instance):
        # Un préstamo aprobado o desembolsado no desaparece de los libros con su calendario.
        # Se decide y se borra la fila bloqueada, no la lectura de get_object(): un approve o
        # desembolso confirmado entretanto queda a la vista. Antes del borrado en cascada se
        # bloquean sus contratos (por pk): el colector borra token → contrato, y así el borrado
        # sigue el orden préstamo → contrato → token y no se cruza con una firma concurrente.
        with transaction.atomic():
            try:
                loan = Loan.objects.select_for_update(of=('self',)).get(pk=instance.pk)
            except Loan.DoesNotExist:
                raise NotFound()
            if loan.status not in ('pending', 'rejected'):
                raise ValidationError({'status': 'Solo se pueden eliminar préstamos pendientes o rechazados.'})
            lock_loan_contracts([loan.pk])
            loan.delete()

    def _filter_collector(self, queryset):
        """`?collector=<id>` o `?collector=none` (sin cobrador asignado)."""
        raw = (self.request.query_params.get('collector') or '').strip()
        if not raw:
            return queryset
        if raw == 'none':
            return queryset.filter(collector__isnull=True)
        if not raw.isdigit():
            raise ValidationError({'collector': 'Debe ser el id de un usuario o «none».'})
        return queryset.filter(collector_id=int(raw))

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.action in ('list', 'retrieve'):
            queryset = queryset.annotate(
                _in_arrears=loan_in_arrears_expr(), _arrears_since=arrears_since_expr(),
                _late_fees=pending_late_fees_expr(),
            )
        if self.action == 'list':
            queryset = self._annotate_list(queryset)
        if self.action in ('list', 'stats'):
            if self.request.query_params.get('in_arrears') in ('1', 'true', 'True'):
                queryset = queryset.filter(pk__in=loans_in_arrears().values('pk'))
        if self.action in ('list', 'stats'):
            queryset = self._filter_collector(queryset)
        queryset = queryset.annotate(
            normalized_customer_id_number=Replace(
                Replace(
                    Replace('customer__id_number', Value('-'), Value('')),
                    Value(' '), Value('')
                ),
                Value('_'), Value('')
            )
        )

        search = (self.request.query_params.get('search') or '').strip()
        if not search:
            return queryset

        normalized_search = ''.join(ch for ch in search if ch.isalnum())
        filters_q = (
            Q(loan_number__icontains=search) |
            Q(customer__customer_id__icontains=search) |
            Q(customer__first_name__icontains=search) |
            Q(customer__last_name__icontains=search) |
            Q(customer__id_number__icontains=search)
        )

        if normalized_search and normalized_search != search:
            filters_q |= Q(normalized_customer_id_number__icontains=normalized_search)

        return queryset.filter(filters_q)

    @staticmethod
    def _annotate_list(queryset):
        """Cuotas pagadas/totales y próxima cuota por subconsultas, y el contrato vigente
        precargado: la lista no hace consultas por fila."""
        from .models_contracts import Contract

        schedules = LoanSchedule.objects.filter(loan=OuterRef('pk')).order_by().values('loan')

        def contar(qs):
            return Coalesce(Subquery(qs.annotate(n=Count('pk')).values('n')[:1]), Value(0))

        return queryset.prefetch_related(None).select_related('customer', 'loan_officer').prefetch_related(
            Prefetch(
                'contracts',
                queryset=Contract.objects.filter(is_archived=False).order_by('-generated_at'),
                to_attr='_open_contracts',
            ),
        ).annotate(
            _total_installments=contar(schedules),
            _paid_installments=contar(schedules.filter(status='paid')),
            _next_payment_date=Subquery(
                LoanSchedule.objects.filter(loan=OuterRef('pk'), status__in=['pending', 'overdue', 'partial'])
                .order_by('due_date').values('due_date')[:1]
            ),
        )

    def get_serializer_class(self):
        if self.action == 'list':
            return LoanListSerializer
        elif self.action == 'create':
            return LoanCreateSerializer
        return LoanSerializer

    def perform_create(self, serializer):
        from .utils_contracts import get_default_contract_template

        with transaction.atomic():
            loan = serializer.save(created_by=self.request.user)

            # Set outstanding balance to principal amount
            loan.outstanding_balance = loan.principal_amount
            # La cuota del contrato sale del mismo cálculo que el cronograma,
            # nunca del valor que envía el cliente.
            loan.payment_amount = calculate_payment_amount(loan)
            loan.save()

            # Sin contrato no hay préstamo: si esto falla, la transacción deshace el préstamo.
            template = serializer.contract_template or get_default_contract_template(loan.loan_type)
            if template is None:
                # Desactivada entre la validación y la creación: mismo 400 y la transacción
                # deshace el préstamo.
                raise SinPlantillaActiva.para_tipo(loan.loan_type)
            loan._contract = create_contract_for_loan(
                loan, template, serializer.special_terms, self.request.user,
                getattr(self.request, 'tenant', None),
            )

    def perform_update(self, serializer):
        # LoanSerializer sólo deja cambiar términos en un préstamo pendiente sin firmas;
        # si cambian, la cuota y el contrato por firmar se rehacen para que el cliente
        # firme exactamente lo que se aprobará y desembolsará.
        #
        # Se decide y se escribe sobre la fila bloqueada, no sobre la lectura de get_object():
        # un approve/disburse o una firma confirmados entretanto quedan a la vista. Orden
        # préstamo → contratos, como en disburse. Sólo se guardan los campos enviados: estado,
        # desembolso y saldos conservan el valor de la fila bloqueada.
        from .utils_contracts import regenerate_latest_loan_contract

        fields = serializer.TERM_FIELDS
        with transaction.atomic():
            loan = Loan.objects.select_for_update(of=('self',)).get(pk=serializer.instance.pk)
            list(loan.contracts.select_for_update(of=('self',)).values_list('pk', flat=True))
            serializer.instance = loan
            validated_data = serializer.validated_data
            # La regla de campos bloqueados (y la política) se vuelve a evaluar sobre la fila
            # bloqueada; un ValidationError da 400 y deshace la transacción.
            # Los validate_<campo> no se re-ejecutan; hoy ninguno de LoanSerializer depende de la instancia.
            serializer.validate(dict(validated_data))
            before = {f: getattr(loan, f) for f in fields}
            for attr, value in validated_data.items():
                setattr(loan, attr, value)
            loan.save(update_fields=list(validated_data) + ['updated_at'])
            if any(getattr(loan, f) != before[f] for f in fields):
                loan.payment_amount = calculate_payment_amount(loan)
                loan.save(update_fields=['payment_amount', 'updated_at'])
                regenerate_latest_loan_contract(loan, getattr(self.request, 'tenant', None))

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        """
        Approve a loan.
        Only admin, manager, or loan_officer can approve loans.
        """
        loan = self.get_object()  # 404/permisos

        with transaction.atomic():
            # Se relee la fila bloqueada (SELECT ... FOR UPDATE) y se decide sobre ella: otra
            # petición o el admin que la cambie entretanto espera o ya dejó su estado a la vista.
            loan = Loan.objects.select_for_update(of=('self',)).get(pk=loan.pk)

            if loan.status != 'pending':
                return Response(
                    {'error': 'Solo se pueden aprobar préstamos pendientes'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            try:
                validate_approval(loan, request)
            except ValidationError as exc:
                return Response(exc.detail, status=status.HTTP_400_BAD_REQUEST)

            # Get approval notes from request
            approval_notes = request.data.get('notes', '')

            # Update loan
            loan.status = 'approved'
            loan.approval_date = timezone.localdate()
            loan.approved_by = request.user
            loan.approval_notes = approval_notes
            loan.save()

        serializer = self.get_serializer(loan)
        return Response({
            'message': 'Préstamo aprobado exitosamente',
            'loan': serializer.data
        })

    @action(detail=True, methods=['post'])
    def disburse(self, request, pk=None):
        """
        Disburse a loan (mark as active).

        `disbursement_method` (opcional): con 'cash' el desembolso sale de la caja
        abierta y se registra el egreso; sin caja abierta se rechaza. Cualquier
        otro método (o ninguno) no toca la caja.
        """
        from apps.cashbox.services import find_open_session, record_disbursement_outflow

        loan = self.get_object()
        disbursement_method = request.data.get('disbursement_method')
        valid_methods = {value for value, _ in LoanPayment.PAYMENT_METHOD_CHOICES}
        if disbursement_method and disbursement_method not in valid_methods:
            return Response(
                {'error': f'Método de desembolso inválido: {disbursement_method}'},
                status=status.HTTP_400_BAD_REQUEST
            )

        with transaction.atomic():
            # Préstamo bloqueado antes de validar; check_disbursable bloquea además el contrato
            # que valida. Lo validado es lo que se desembolsa, sin cambios entretanto.
            loan = Loan.objects.select_for_update(of=('self',)).get(pk=loan.pk)
            try:
                # Mismas precondiciones que la acción del admin (apps.loans.disbursement).
                contract = check_disbursable(loan, request.user, request)
            except ValidationError as exc:
                return Response(exc.detail, status=status.HTTP_400_BAD_REQUEST)

            cash_session = None
            if disbursement_method == 'cash':
                cash_session = find_open_session(request.user)
                if cash_session is None:
                    return Response(
                        {'error': 'No hay una caja abierta para desembolsar en efectivo.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

            apply_disbursement(loan, contract)

            if cash_session:
                record_disbursement_outflow(loan, request.user, cash_session)

        return Response({'status': 'loan disbursed', 'contract_id': str(contract.id)})

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        """
        Reject a loan.
        Only admin, manager, or loan_officer can reject loans.
        """
        loan = self.get_object()  # 404/permisos

        with transaction.atomic():
            # Como en approve: se decide sobre la fila bloqueada, no sobre la lectura previa.
            loan = Loan.objects.select_for_update(of=('self',)).get(pk=loan.pk)

            if loan.status != 'pending':
                return Response(
                    {'error': 'Solo se pueden rechazar préstamos pendientes'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Get rejection notes from request (required)
            rejection_notes = request.data.get('notes', '')
            if not rejection_notes:
                return Response(
                    {'error': 'Se requiere una nota explicando el motivo del rechazo'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Update loan
            loan.status = 'rejected'
            loan.rejection_date = timezone.localdate()
            loan.rejected_by = request.user
            loan.approval_notes = rejection_notes
            loan.save()

        serializer = self.get_serializer(loan)
        return Response({
            'message': 'Préstamo rechazado',
            'loan': serializer.data
        })

    @action(detail=True, methods=['get'])
    def schedule(self, request, pk=None):
        """Get payment schedule for a loan"""
        loan = self.get_object()
        schedules = loan.payment_schedules.all()
        serializer = LoanScheduleSerializer(schedules, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['get'])
    def payments(self, request, pk=None):
        """Get all payments for a loan"""
        loan = self.get_object()
        payments = loan.payments.select_related('loan__customer', 'schedule', 'created_by').prefetch_related(
            'allocations__schedule'
        )
        serializer = LoanPaymentSerializer(payments, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['get'])
    def balance_report(self, request, pk=None):
        """Balance de cuotas en PDF (descarga). ``?formato=carta|ticket``."""
        from apps.core.printing.render import pdf_response

        from .printing import parse_formato
        from .printing.balance import render_balance

        loan = self.get_object()
        formato = parse_formato(request, 'carta', {'carta', 'ticket'})
        return pdf_response(render_balance(loan, formato), f'balance_cuotas_{loan.loan_number}.pdf', inline=False)

    @action(detail=True, methods=['get'], url_path='amortization-pdf')
    def amortization_pdf(self, request, pk=None):
        """Tabla de amortización en PDF (se entrega al desembolsar). ``?inline=1`` la abre en el navegador."""
        from apps.core.printing.render import pdf_response

        from .printing.amortization import render_amortization

        loan = self.get_object()
        inline = request.query_params.get('inline') == '1'
        return pdf_response(render_amortization(loan), f'amortizacion_{loan.loan_number}.pdf', inline=inline)

    @action(detail=True, methods=['get'], url_path='disbursement-ticket')
    def disbursement_ticket(self, request, pk=None):
        """Comprobante de desembolso en ticket de 80 mm (sólo préstamos ya desembolsados)."""
        from apps.core.printing.render import pdf_response

        from .printing.disbursement import render_disbursement

        loan = self.get_object()
        if not loan.disbursement_date:
            return Response({'error': 'El préstamo aún no se ha desembolsado'}, status=status.HTTP_400_BAD_REQUEST)
        return pdf_response(render_disbursement(loan), f'desembolso_{loan.loan_number}.pdf', inline=False)

    @action(detail=True, methods=['get'], url_path='intimacion-pdf')
    def intimacion_pdf(self, request, pk=None):
        """Acto de intimación de pago en PDF (por el saldo para saldar hoy). ``?inline=1`` lo abre en el navegador."""
        from apps.core.printing.render import pdf_response

        from .printing.intimacion import render_intimacion

        loan = self.get_object()
        inline = request.query_params.get('inline') == '1'
        return pdf_response(render_intimacion(loan, request.tenant), f'intimacion_{loan.loan_number}.pdf', inline=inline)

    # --- Condonación de mora (F3b-1b) --------------------------------------------------
    # Condonar y anular exigen `late_fees.waive`, motivo y el TOTP de un dueño o administrador
    # con 2FA (`apps.users.authorizers.autorizar_con_totp`, el mismo contador de fallos que el
    # reverso de pagos). Una condonación no se borra ni se edita: se anula. Todo queda en
    # AuditLog con `object_id` = el préstamo, para su bitácora.

    def _audit_late_fee(self, request, loan, action_name, extra, changes=None):
        from apps.audit.middleware import get_client_ip, get_user_agent
        from apps.audit.models import AuditLog

        AuditLog.log(
            tenant=request.tenant,
            user=request.user,
            action=action_name,
            model_name='LateFeeWaiver',
            object_id=loan.id,
            object_repr=str(loan.loan_number),
            changes=changes,
            ip_address=get_client_ip(request),
            user_agent=get_user_agent(request),
            extra_data={'loan_number': loan.loan_number, **extra},
        )

    def _authorize_late_fee(self, request, loan):
        """Autorizador + TOTP; un código fallido deja traza en la bitácora del préstamo."""
        from apps.users.authorizers import autorizar_con_totp

        def al_fallar(authorizer, attempts):
            self._audit_late_fee(request, loan, 'late_fee_waive_auth_failed', {
                'authorizer_id': authorizer.id,
                'authorizer_name': authorizer.get_full_name(),
                'attempts': attempts,
            })

        return autorizar_con_totp(request, al_fallar)

    LATE_FEE_WAIVER_STATUSES = ('active', 'defaulted')

    def _require_open_loan_for_waiver(self, loan):
        """Sólo se condona mora en un préstamo vigente (activo o en mora)."""
        if loan.status not in self.LATE_FEE_WAIVER_STATUSES:
            raise ValidationError({'detail': 'Este préstamo no admite condonar mora en su estado actual.'})

    def _late_fee_waiver_items(self, loan, items):
        """Cuotas y montos a condonar; lanza ValidationError con los errores por ítem.

        La mora pendiente de cada cuota es la del reparto (`open_installments`: mora − pagada −
        condonada). Sin ítems, toda la mora pendiente del préstamo.
        """
        from .services.payment_allocation import ZERO, open_installments

        pendiente = {c.schedule_id: c.mora for c in open_installments(loan, timezone.localdate())}
        cuotas = {s.id: s for s in loan.payment_schedules.all()}

        if not items:
            lista = [(cuotas[sid], mora) for sid, mora in pendiente.items() if mora > ZERO]
            if not lista:
                raise ValidationError({'items': ['El préstamo no tiene mora pendiente.']})
            return lista

        errores, lista, vistas = [], [], set()
        for item in items:
            error = {}
            cuota = cuotas.get(item['schedule'])
            if cuota is None:
                error['schedule'] = ['La cuota no es de este préstamo.']
            elif cuota.id in vistas:
                error['schedule'] = ['La cuota está repetida.']
            else:
                vistas.add(cuota.id)
                disponible = pendiente.get(cuota.id, ZERO)
                if item['amount'] > disponible:
                    error['amount'] = [
                        f'La mora pendiente de la cuota {cuota.installment_number} es '
                        f'{formato_monto(disponible, cuota.total_amount.currency.code)}.'
                    ]
                else:
                    lista.append((cuota, item['amount']))
            errores.append(error)
        if any(errores):
            raise ValidationError({'items': errores})
        return lista

    @staticmethod
    def _late_fee_loan_summary(loan):
        from .services.arrears import loan_pending_late_fees

        return {
            'outstanding_balance': f'{loan.outstanding_balance.amount:.2f}',
            'mora_pendiente': f'{loan_pending_late_fees(loan) or 0:.2f}',
        }

    @staticmethod
    def _lock_loan_and_schedules(pk):
        """Orden de bloqueo: préstamo → cuotas (como el alta y el reverso de pagos)."""
        loan = Loan.objects.select_for_update(of=('self',)).get(pk=pk)
        list(LoanSchedule.objects.select_for_update().filter(loan=loan).order_by('pk').values_list('pk', flat=True))
        return loan

    @action(detail=True, methods=['post'], url_path='waive-late-fee')
    def waive_late_fee(self, request, pk=None):
        """Condona mora pendiente: `{items?: [{schedule, amount}], reason, authorizer_id, code}`.

        Los montos se validan antes del código (un error de monto no gasta el código ni cuenta
        fallo) y otra vez con el préstamo bloqueado. 201 `{waivers, loan}`.
        """
        from moneyed import Money

        from .models import LateFeeWaiver
        from .serializers import LateFeeWaiverSerializer, WaiveLateFeeSerializer
        from .signals import reconcile_loan_from_payments

        loan = self.get_object()
        serializer = WaiveLateFeeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        reason = serializer.validated_data['reason']
        items = serializer.validated_data.get('items') or []
        self._require_open_loan_for_waiver(loan)
        self._late_fee_waiver_items(loan, items)

        authorizer, error = self._authorize_late_fee(request, loan)
        if error is not None:
            return error

        with transaction.atomic():
            loan = self._lock_loan_and_schedules(loan.pk)
            self._require_open_loan_for_waiver(loan)
            waivers = [
                LateFeeWaiver.objects.create(
                    loan=loan,
                    schedule=cuota,
                    amount=Money(monto, cuota.late_fee_amount.currency),
                    reason=reason,
                    authorized_by=authorizer,
                    created_by=request.user,
                )
                for cuota, monto in self._late_fee_waiver_items(loan, items)
            ]
            reconcile_loan_from_payments(loan)
            for waiver in waivers:
                self._audit_late_fee(request, loan, 'late_fee_waive', {
                    'waiver_id': str(waiver.id),
                    'installment_number': waiver.schedule.installment_number,
                    'amount': f'{waiver.amount.amount:.2f}',
                    'currency': waiver.amount.currency.code,
                    'reason': reason,
                    'authorized_by': {'id': authorizer.id, 'name': authorizer.get_full_name()},
                })

        return Response(
            {
                'waivers': LateFeeWaiverSerializer(waivers, many=True).data,
                'loan': self._late_fee_loan_summary(loan),
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['get'], url_path='late-fee-waivers')
    def late_fee_waivers(self, request, pk=None):
        """Condonaciones de mora del préstamo (también las anuladas), la más reciente primero."""
        from .serializers import LateFeeWaiverSerializer

        loan = self.get_object()
        waivers = loan.late_fee_waivers.select_related(
            'schedule', 'authorized_by', 'created_by', 'voided_by'
        ).order_by('-created_at')
        return Response(LateFeeWaiverSerializer(waivers, many=True).data)

    @action(detail=True, methods=['post'], url_path=r'late-fee-waivers/(?P<waiver_id>[^/.]+)/void')
    def void_late_fee_waiver(self, request, pk=None, waiver_id=None):
        """Anula una condonación: `{reason, authorizer_id, code}`. 200 `{waiver, loan}`."""
        import uuid

        from .models import LateFeeWaiver
        from .serializers import LateFeeWaiverSerializer
        from .signals import reconcile_loan_from_payments

        loan = self.get_object()
        try:
            waiver_pk = uuid.UUID(str(waiver_id))
        except ValueError:
            raise NotFound()
        waiver = LateFeeWaiver.objects.filter(pk=waiver_pk, loan=loan).first()
        if waiver is None:
            raise NotFound()
        ya_anulada = Response(
            {'detail': 'La condonación ya está anulada.'}, status=status.HTTP_400_BAD_REQUEST,
        )
        if waiver.voided_at is not None:
            return ya_anulada
        reason = str(request.data.get('reason') or '').strip()
        if not reason:
            return Response(
                {'reason': ['Indica el motivo de la anulación.']}, status=status.HTTP_400_BAD_REQUEST,
            )

        authorizer, error = self._authorize_late_fee(request, loan)
        if error is not None:
            return error

        with transaction.atomic():
            loan = self._lock_loan_and_schedules(loan.pk)
            waiver = LateFeeWaiver.objects.select_for_update(of=('self',)).select_related('schedule').get(
                pk=waiver.pk
            )
            if waiver.voided_at is not None:
                return ya_anulada
            waiver.voided_at = timezone.now()
            waiver.voided_by = request.user
            waiver.void_reason = reason
            waiver.save(update_fields=['voided_at', 'voided_by', 'void_reason', 'updated_at'])
            reconcile_loan_from_payments(loan)
            self._audit_late_fee(
                request, loan, 'late_fee_waive_void',
                {
                    'waiver_id': str(waiver.id),
                    'installment_number': waiver.schedule.installment_number,
                    'amount': f'{waiver.amount.amount:.2f}',
                    'currency': waiver.amount.currency.code,
                    'reason': reason,
                    'waiver_reason': waiver.reason,
                    'authorized_by': {'id': authorizer.id, 'name': authorizer.get_full_name()},
                },
                changes={'voided_at': {'old': None, 'new': waiver.voided_at.isoformat()}},
            )

        return Response({
            'waiver': LateFeeWaiverSerializer(waiver).data,
            'loan': self._late_fee_loan_summary(loan),
        })

    @action(detail=False, methods=['get'])
    def statistics(self, request):
        """Get overall loan statistics"""
        from django.utils import timezone

        loans = self.get_queryset()
        today = timezone.localdate()
        defecto = _moneda_defecto(request)

        # Count overdue loans from real overdue schedules, not only defaulted loans.
        overdue_loans = loans.filter(
            payment_schedules__status__in=['pending', 'partial', 'overdue'],
            payment_schedules__due_date__lt=today
        ).distinct().count()

        stats = {
            'total_loans': loans.count(),
            'active_loans': loans.filter(status='active').count(),
            'pending_loans': loans.filter(status='pending').count(),
            'paid_loans': loans.filter(status='paid').count(),
            'defaulted_loans': loans.filter(status='defaulted').count(),
            'overdue_loans': overdue_loans,
            'total_disbursed': sumar_por_moneda(
                loans.filter(status__in=['active', 'paid', 'defaulted']),
                'principal_amount_currency', Sum('principal_amount'), defecto=defecto,
            ),
            'total_outstanding': sumar_por_moneda(
                loans.filter(status='active'), 'principal_amount_currency',
                Sum('outstanding_balance'), defecto=defecto,
            ),
            'total_collected': sumar_por_moneda(
                loans, 'principal_amount_currency', Sum('total_paid'), defecto=defecto,
            ),
        }

        return Response(stats)

    @action(detail=False, methods=['get'])
    def stats(self, request):
        """KPI y conteos de la lista de préstamos, todo en la BD. Respeta `search`, `loan_type`,
        `loan_officer` e `in_arrears`. Las cifras de cartera son las del tablero
        (`dashboard_statistics`); la mora, la de `services/arrears.py`."""
        from datetime import timedelta

        hoy = timezone.localdate()
        month_start = hoy.replace(day=1)
        qs = self._stats_queryset(request)
        en_mora = Q(pk__in=loans_in_arrears(hoy).values('pk'))
        mas_de_30 = en_mora & Q(Exists(
            unpaid_past_due_schedules(hoy - timedelta(days=30)).filter(loan=OuterRef('pk'))
        ))
        desembolsado = Q(
            status__in=['active', 'paid', 'defaulted'],
            disbursement_date__gte=month_start, disbursement_date__lte=hoy,
        )
        data = qs.aggregate(
            total_count=Count('pk'),
            active_count=Count('pk', filter=Q(status='active')),
            pending_count=Count('pk', filter=Q(status='pending')),
            pending_oldest_date=Min('application_date', filter=Q(status='pending')),
            approved_count=Count('pk', filter=Q(status='approved')),
            paid_count=Count('pk', filter=Q(status='paid')),
            rejected_count=Count('pk', filter=Q(status='rejected')),
            overdue_count=Count('pk', filter=en_mora),
            overdue_30_count=Count('pk', filter=mas_de_30),
            disbursed_month_count=Count('pk', filter=desembolsado),
        )
        # Las cifras de dinero van una por moneda (no se suman RD$ con US$).
        dinero = agregados_por_moneda(
            qs, 'principal_amount_currency', defecto=_moneda_defecto(request),
            active_balance=Sum('outstanding_balance', filter=Q(status='active')),
            pending_amount=Sum('principal_amount', filter=Q(status='pending')),
            overdue_30_amount=Sum('outstanding_balance', filter=mas_de_30),
            disbursed_month_amount=Sum('principal_amount', filter=desembolsado),
        )
        for key in ('active_balance', 'pending_amount', 'overdue_30_amount', 'disbursed_month_amount'):
            data[key] = columna(dinero, key)
        oficiales = (
            qs.exclude(loan_officer__isnull=True)
            .values('loan_officer', 'loan_officer__first_name', 'loan_officer__last_name', 'loan_officer__username')
            .annotate(n=Count('pk'))
            .order_by('loan_officer__first_name', 'loan_officer__last_name')
        )
        data['officers'] = [
            {
                'id': o['loan_officer'],
                'name': f"{o['loan_officer__first_name']} {o['loan_officer__last_name']}".strip()
                or o['loan_officer__username'],
                'count': o['n'],
            }
            for o in oficiales
        ]
        return Response(data)

    def _stats_queryset(self, request):
        """La cartera de los KPI: los filtros de la lista menos `status` (las pestañas son
        los conteos por estado) y sin orden (`ordering` no cambia una suma)."""
        from django_filters.utils import translate_validation

        qs = self.get_queryset().order_by()
        params = request.query_params.copy()
        params.pop('status', None)
        filterset_class = DjangoFilterBackend().get_filterset_class(self, qs)
        filterset = filterset_class(data=params, queryset=qs, request=request)
        if not filterset.is_valid():
            raise translate_validation(filterset.errors)
        return filterset.qs

    @action(detail=False, methods=['get'])
    def dashboard_statistics(self, request):
        """Get comprehensive dashboard statistics for charts"""
        from django.utils import timezone
        from django.db.models.functions import TruncMonth, TruncWeek
        from datetime import timedelta

        loans = self.get_queryset()
        today = timezone.localdate()
        six_months_ago = today - timedelta(days=180)
        # Montos por moneda (Montos); el % de mora, dentro de la moneda pedida (`?moneda=`).
        defecto = _moneda_defecto(request)
        moneda = moneda_de_request(request, defecto=defecto)

        def montos(qs, campo_moneda, campo):
            return sumar_por_moneda(qs, campo_moneda, Sum(campo), defecto=defecto)

        def por_mes(qs, campo_fecha, campo_moneda, campo):
            """`[{'month': 'Jan 2026', 'amount': Montos}]` en orden de mes."""
            filas = qs.order_by().annotate(month=TruncMonth(campo_fecha)).values('month', campo_moneda).annotate(
                total=Sum(campo)
            )
            meses = {}
            for f in filas:
                if f['month'] and f['total']:
                    meses.setdefault(f['month'], {})[f[campo_moneda]] = f['total']
            return [
                {
                    'month': mes.strftime('%b %Y'),
                    'amount': {
                        m: f'{v[m]:.2f}' for m in sorted(v, key=lambda m: (m != defecto, m))
                    },
                }
                for mes, v in sorted(meses.items())
            ]

        overdue_loan_ids = LoanSchedule.objects.filter(
            loan__in=loans,
            status__in=['pending', 'partial', 'overdue'],
            due_date__lt=today
        ).values_list('loan_id', flat=True).distinct()
        overdue_loans = overdue_loan_ids.count()

        # Basic stats
        basic_stats = {
            'total_loans': loans.count(),
            'active_loans': loans.filter(status='active').count(),
            'pending_loans': loans.filter(status='pending').count(),
            'paid_loans': loans.filter(status='paid').count(),
            'defaulted_loans': loans.filter(status='defaulted').count(),
            'overdue_loans': overdue_loans,
        }

        # Status distribution for pie chart
        status_distribution = [
            {'name': 'Activos', 'value': basic_stats['active_loans'], 'color': '#22c55e'},
            {'name': 'Pendientes', 'value': basic_stats['pending_loans'], 'color': '#eab308'},
            {'name': 'Pagados', 'value': basic_stats['paid_loans'], 'color': '#3b82f6'},
            {'name': 'En mora', 'value': basic_stats['overdue_loans'], 'color': '#ef4444'},
        ]

        # Monthly disbursements / collections (bar / line charts), por moneda
        monthly_disbursements = por_mes(
            loans.filter(disbursement_date__gte=six_months_ago, disbursement_date__isnull=False),
            'disbursement_date', 'principal_amount_currency', 'principal_amount',
        )
        monthly_collections = por_mes(
            LoanPayment.objects.filter(loan__in=loans, status='completed', payment_date__gte=six_months_ago),
            'payment_date', 'amount_currency', 'amount',
        )

        # Loan type distribution
        loan_types = loans.values('loan_type').annotate(
            count=Count('id')
        ).order_by('-count')

        type_distribution = [
            {'name': lt['loan_type'] or 'Otro', 'value': lt['count']}
            for lt in loan_types
        ]

        # Recent activity - last 7 days
        seven_days_ago = today - timedelta(days=7)
        recent_loans = loans.filter(created_at__gte=seven_days_ago).count()
        recent_payments = LoanPayment.objects.filter(
            loan__in=loans,
            status='completed',
            payment_date__gte=seven_days_ago
        ).count()

        # Overdue count
        overdue_schedules = LoanSchedule.objects.filter(
            loan__in=loans,
            status__in=['pending', 'partial', 'overdue'],
            due_date__lt=today
        ).count()

        # Financial totals (Montos)
        total_disbursed = montos(
            loans.filter(status__in=['active', 'paid', 'defaulted']), 'principal_amount_currency', 'principal_amount',
        )
        total_outstanding = montos(loans.filter(status='active'), 'principal_amount_currency', 'outstanding_balance')
        total_collected = montos(loans, 'principal_amount_currency', 'total_paid')

        # --- Enhanced stats ---
        # Portfolio totals
        total_portfolio = total_outstanding

        # Overdue active loans: active loans with at least one overdue unpaid schedule item
        active_overdue_loan_ids = LoanSchedule.objects.filter(
            loan__in=loans.filter(status='active'),
            status__in=['pending', 'partial', 'overdue'],
            due_date__lt=today
        ).values_list('loan_id', flat=True).distinct()

        total_overdue = montos(
            loans.filter(id__in=active_overdue_loan_ids), 'principal_amount_currency', 'outstanding_balance',
        )

        # % de mora dentro de una sola moneda: su vencido sobre su cartera. Sin `?moneda`, la por
        # defecto sólo si tiene cartera; si no, la primera moneda con cartera (como los tableros).
        if not request.query_params.get('moneda'):
            moneda = moneda_con_datos(total_portfolio, defecto=defecto)
        cartera_moneda = Decimal(total_portfolio.get(moneda, '0'))
        vencido_moneda = Decimal(total_overdue.get(moneda, '0'))
        overdue_percentage = round(float(vencido_moneda / cartera_moneda * 100), 2) if cartera_moneda else 0

        # Collections (completed payments only)
        week_start = today - timedelta(days=today.weekday())
        month_start = today.replace(day=1)

        base_payments = LoanPayment.objects.filter(loan__in=loans, status='completed')
        collections_today = montos(base_payments.filter(payment_date=today), 'amount_currency', 'amount')
        collections_this_week = montos(base_payments.filter(payment_date__gte=week_start), 'amount_currency', 'amount')
        collections_this_month = montos(base_payments.filter(payment_date__gte=month_start), 'amount_currency', 'amount')

        # Pending approvals
        pending_approvals = loans.filter(status='pending').count()

        # Loans by status
        loans_by_status = {
            item['status']: item['count']
            for item in loans.values('status').annotate(count=Count('id'))
        }

        # Top 5 overdue customers
        overdue_schedules_qs = LoanSchedule.objects.filter(
            loan__in=loans.filter(status='active'),
            status__in=['pending', 'partial', 'overdue'],
            due_date__lt=today
        ).select_related('loan__customer').order_by('due_date')

        # Aggregate per loan: max days overdue and outstanding balance
        top_overdue_map = {}
        for sched in overdue_schedules_qs:
            loan_obj = sched.loan
            lid = str(loan_obj.id)
            days = (today - sched.due_date).days
            if lid not in top_overdue_map or days > top_overdue_map[lid]['days_overdue']:
                outstanding = loan_obj.outstanding_balance
                top_overdue_map[lid] = {
                    'customer_name': loan_obj.customer.get_full_name(),
                    'loan_number': loan_obj.loan_number,
                    'days_overdue': days,
                    'overdue_amount': float(outstanding.amount) if hasattr(outstanding, 'amount') else float(outstanding or 0),
                    'currency': loan_obj.principal_amount.currency.code,
                }

        top_overdue_customers = sorted(
            top_overdue_map.values(), key=lambda x: x['days_overdue'], reverse=True
        )[:5]

        return Response({
            'summary': {
                **basic_stats,
                'overdue_schedules': overdue_schedules,
                'recent_loans_7d': recent_loans,
                'recent_payments_7d': recent_payments,
                'pending_approvals': pending_approvals,
                'loans_by_status': loans_by_status,
            },
            'financial': {
                'moneda': moneda,
                'total_disbursed': total_disbursed,
                'total_outstanding': total_outstanding,
                'total_collected': total_collected,
                'total_portfolio_amount': total_portfolio,
                'total_overdue_amount': total_overdue,
                'overdue_percentage': overdue_percentage,
                'collections_today': collections_today,
                'collections_this_week': collections_this_week,
                'collections_this_month': collections_this_month,
            },
            'charts': {
                'status_distribution': status_distribution,
                'monthly_disbursements': monthly_disbursements,
                'monthly_collections': monthly_collections,
                'type_distribution': type_distribution,
                'disbursements_by_month': monthly_disbursements,
                'collections_by_month': monthly_collections,
            },
            'top_overdue_customers': top_overdue_customers,
        })

    def _generate_payment_schedule(self, loan):
        """Compatibilidad: el cronograma vive en `apps.loans.disbursement`."""
        generate_payment_schedule(loan)


class LoanPaymentViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing loan payments.

    Los pagos son inmutables por la API: no hay PUT/PATCH/DELETE (405). Un pago
    sólo cambia de estado con `confirm`, `cancel` (pendientes) o `reverse`
    (completados, con `payments.void` y el TOTP de un dueño o administrador).
    """
    http_method_names = ['get', 'post', 'head', 'options']
    queryset = LoanPayment.objects.select_related('loan', 'schedule').all()
    serializer_class = LoanPaymentSerializer
    permission_classes = [CanRegisterPayments]
    # PUT/PATCH/DELETE no existen (http_method_names): DRF responde 405 sin mirar el mapa.
    permission_codes = {
        'list': 'payments.view',
        'retrieve': 'payments.view',
        'stats': 'payments.view',
        'export': 'payments.view',
        'receipt_pdf': 'payments.receipt',
        'receipt_preview': 'payments.receipt',
        'create': 'payments.create',
        # La vista previa del reparto es parte de registrar un pago.
        'preview': 'payments.create',
        'confirm': 'payments.void',  # R6
        'cancel': 'payments.void',
        # Task 14: además del permiso, la vista exige motivo y el TOTP de un autorizador
        # (dueño o admin con 2FA de la financiera).
        'reverse': 'payments.void',
    }
    # `search`, `month`, `date_from`/`date_to` y `created_by` viven en LoanPaymentFilter.
    filter_backends = [DjangoFilterBackend, StableOrderingFilter]
    filterset_class = LoanPaymentFilter
    ordering_fields = [
        'payment_date', 'created_at', 'amount', 'payment_number', 'payment_method', 'status',
        'loan__customer__first_name', 'created_by__first_name', 'created_by__last_name',
        'principal_paid',
    ]
    ordering = ['-payment_date', '-created_at']

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.action in ('list', 'retrieve', 'export'):
            queryset = queryset.select_related('loan__customer', 'created_by').prefetch_related(
                Prefetch('allocations', queryset=PaymentAllocation.objects.select_related('schedule'))
            )
        return queryset

    def get_serializer_class(self):
        """Use different serializers for create vs read"""
        from .serializers import LoanPaymentCreateSerializer, LoanPaymentDetailSerializer
        if self.action == 'create':
            return LoanPaymentCreateSerializer
        if self.action == 'retrieve':
            return LoanPaymentDetailSerializer
        return LoanPaymentSerializer

    @action(detail=False, methods=['post'])
    def preview(self, request):
        """Vista previa del reparto, sin escribir nada.

        Usa lo mismo que el alta: `open_installments` a la fecha del pago (hoy en la zona
        de la financiera por defecto), la política del préstamo (`politica_del_prestamo`) y
        `allocate`. Un monto mayor que «saldar» no es un 400: vuelve con `error` (el mismo
        texto del alta) y `reparto: null`, para que la pantalla desactive el botón.
        `saldar_minimo_cuotas` dice cuántas cuotas restantes «saldar» cobra completas por
        el mínimo de cuotas al saldar antes del plazo (0 si no aplica).
        """
        from .serializers import PaymentPreviewSerializer
        from .services.payment_allocation import (
            MontoExcedido, allocate, atajos, minimo_saldar_cuotas, open_installments,
            politica_del_prestamo,
        )
        from .services.payment_summary import (
            cuota_json, despues_del_reparto, dinero, linea_json, mora_regla_json, politica_json,
        )

        entrada = PaymentPreviewSerializer(data=request.data)
        entrada.is_valid(raise_exception=True)
        loan = entrada.validated_data['loan']
        amount = entrada.validated_data.get('amount')
        hoy = entrada.validated_data.get('payment_date') or timezone.localdate()

        politica = politica_del_prestamo(loan, request)
        cuotas = open_installments(loan, hoy)
        vigentes = loan.payment_schedules.exclude(status='written_off').count()
        pagadas_antes = vigentes - len(cuotas)

        reparto = None
        error = None
        if not vigentes:
            error = 'Este préstamo no tiene cuotas: el pago se aplica a interés y capital al registrarlo.'
        elif amount is not None:
            try:
                reparto = allocate(cuotas, amount, politica, loan.principal_amount.currency.code)
            except MontoExcedido as exc:
                error = str(exc)

        return Response({
            'cuotas': [cuota_json(c, hoy) for c in cuotas],
            'atajos': {k: dinero(v) for k, v in atajos(cuotas, politica).items()},
            'saldar_minimo_cuotas': minimo_saldar_cuotas(cuotas, politica),
            'reparto': (
                {'lineas': [linea_json(ln) for ln in reparto.lineas], 'total': dinero(reparto.total)}
                if reparto else None
            ),
            'error': error,
            'despues': despues_del_reparto(cuotas, reparto, pagadas_antes),
            'mora_regla': mora_regla_json(getattr(request, 'tenant', None), loan.principal_amount.currency.code),
            'politica': politica_json(politica),
        })

    @action(detail=False, methods=['get'])
    def stats(self, request):
        """KPIs de la pantalla de pagos (`?month=AAAA-MM`, el mes actual por defecto).

        Todo con agregados en la base. Las sumas son de pagos `completed`, salvo
        `reversed_month` y `by_status`. «Campo» = pago registrado por un cobrador
        (`created_by.role == 'collector'`). Mes y día se miden por `payment_date`.
        """
        from .filters import MES, parse_mes
        from .services.payment_summary import dinero

        hoy = timezone.localdate()
        mes_param = (request.query_params.get('month') or '').strip()
        if mes_param:
            try:
                MES(mes_param)
            except DjangoValidationError:
                raise ValidationError({'month': ['Usa el formato AAAA-MM.']})
            anio, mes = parse_mes(mes_param)
        else:
            anio, mes = hoy.year, hoy.month

        defecto = _moneda_defecto(request)
        pagos = LoanPayment.objects.all()
        del_mes = pagos.filter(payment_date__year=anio, payment_date__month=mes)
        completados = del_mes.filter(status='completed')
        es_cobrador = Q(created_by__role='collector')

        dia_qs = pagos.filter(status='completed', payment_date=hoy)
        dia = dia_qs.aggregate(count=Count('pk'), field_count=Count('pk', filter=es_cobrador))
        dia_montos = sumar_por_moneda(dia_qs, 'amount_currency', Sum('amount'), defecto=defecto)
        mes_count = completados.count()
        mes_montos = agregados_por_moneda(
            completados, 'amount_currency', defecto=defecto,
            amount=Sum('amount'), late_fee_amount=Sum('late_fee_paid'),
        )
        cuotas_con_mora = PaymentAllocation.objects.filter(
            payment__in=completados.values('pk'), late_fee_paid__gt=0,
        ).values('schedule').distinct().count()
        metodos = {}
        for fila in (
            completados.order_by().values('payment_method', 'amount_currency')
            .annotate(total=Sum('amount')).order_by('payment_method', 'amount_currency')
        ):
            metodos.setdefault(fila['payment_method'], {})[fila['amount_currency']] = (
                getattr(fila['total'], 'amount', fila['total']) or Decimal('0')
            )
        revertidos_qs = del_mes.filter(status='reversed')
        estados = dict(del_mes.order_by().values_list('status').annotate(n=Count('pk')))

        # El % de cada método se mide dentro de una moneda (no se mezclan): la por defecto si
        # tiene cobros en el mes; si no, la primera que los tenga (como los tableros).
        moneda_pct = moneda_con_datos(mes_montos, defecto=defecto)
        total_moneda = mes_montos.get(moneda_pct, {}).get('amount', Decimal('0'))
        cien = Decimal('100')

        def por_moneda(valores):
            orden = sorted(valores, key=lambda m: (m != defecto, m))
            return {m: dinero(valores[m]) for m in orden if valores[m]}

        metodos_json = [
            {
                'method': metodo,
                'amount': por_moneda(valores),
                'pct': dinero(valores.get(moneda_pct, Decimal('0')) * cien / total_moneda if total_moneda else 0),
            }
            for metodo, valores in metodos.items()
        ]
        metodos_json.sort(key=lambda f: (-Decimal(f['pct']), f['method']))
        return Response({
            'today': {'amount': dia_montos, 'count': dia['count'], 'field_count': dia['field_count']},
            'month': {
                'amount': columna(mes_montos, 'amount'),
                'count': mes_count,
                'late_fee_amount': columna(mes_montos, 'late_fee_amount'),
                'late_fee_installments': cuotas_con_mora,
            },
            'methods': metodos_json,
            'reversed_month': {
                'amount': sumar_por_moneda(revertidos_qs, 'amount_currency', Sum('amount'), defecto=defecto),
                'count': revertidos_qs.count(),
            },
            'by_status': {
                estado: estados.get(estado, 0)
                for estado in ('completed', 'pending', 'failed', 'reversed', 'cancelled')
            },
        })

    @action(detail=False, methods=['get'])
    def export(self, request):
        """CSV (UTF-8 con BOM, para Excel) con los mismos filtros, búsqueda y orden de la lista."""
        import csv
        import io

        from .services.payment_summary import dinero, etiqueta_cuotas

        metodos = {
            'cash': 'Efectivo', 'check': 'Cheque', 'bank_transfer': 'Transferencia',
            'card': 'Tarjeta', 'mobile_payment': 'Pago móvil',
        }
        estados = {
            'completed': 'Completado', 'pending': 'Pendiente', 'failed': 'Fallido',
            'cancelled': 'Cancelado', 'reversed': 'Revertido',
        }

        def celda(texto):
            # Evita que Excel interprete un texto del usuario como fórmula.
            texto = '' if texto is None else str(texto)
            return "'" + texto if texto[:1] in ('=', '+', '-', '@', '\t', '\r') else texto

        salida = io.StringIO()
        salida.write('\ufeff')
        escritor = csv.writer(salida)
        escritor.writerow([
            'Recibo', 'Fecha', 'Hora', 'Cliente', 'Cédula', 'Préstamo', 'Cuotas', 'Método', 'Referencia',
            'Cobró', 'Mora', 'Interés', 'Capital', 'Monto', 'Estado',
        ])
        for p in self.filter_queryset(self.get_queryset()):
            cliente = p.loan.customer
            etiqueta = etiqueta_cuotas([(a.schedule.installment_number, a.kind) for a in p.allocations.all()])
            if etiqueta is None and p.schedule is not None:
                etiqueta = f'cuota {p.schedule.installment_number}'
            cobro = (p.created_by.get_full_name() or p.created_by.email) if p.created_by else ''
            escritor.writerow([
                p.payment_number,
                p.payment_date.strftime('%d/%m/%Y'),
                timezone.localtime(p.created_at).strftime('%H:%M'),
                celda(cliente.get_full_name()),
                celda(cliente.id_number),
                p.loan.loan_number,
                etiqueta or '',
                metodos.get(p.payment_method, p.payment_method),
                celda(p.reference_number),
                celda(cobro),
                dinero(p.late_fee_paid),
                dinero(p.interest_paid),
                dinero(p.principal_paid),
                dinero(p.amount),
                estados.get(p.status, p.status),
            ])

        response = HttpResponse(salida.getvalue().encode('utf-8'), content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = f'attachment; filename="pagos-{timezone.localdate().isoformat()}.csv"'
        return response

    def _send_receipt_whatsapp(self, request, payment, phone=None):
        """Envía el recibo por WhatsApp al `phone` dado o, si no, al del cliente.

        Devuelve `{'sent': bool, 'error': str | None}` y nunca lanza: un fallo del
        servicio (o la falta de teléfono) es un aviso para la pantalla, no un error del
        pago. El texto de la excepción no sale al cliente; queda en el log.
        """
        import logging

        from .utils_whatsapp import get_whatsapp_service

        phone = phone or payment.loan.customer.phone
        if not phone:
            return {'sent': False, 'error': 'No se proporcionó número de teléfono'}
        try:
            servicio = get_whatsapp_service(getattr(request, 'tenant', None))
            if servicio.send_payment_receipt(payment, phone):
                return {'sent': True, 'error': None}
            return {'sent': False, 'error': 'WhatsApp no está configurado o el envío falló'}
        except Exception:
            logging.getLogger(__name__).exception(
                'No se pudo enviar el recibo %s por WhatsApp', payment.payment_number
            )
            return {'sent': False, 'error': 'No se pudo enviar el recibo por WhatsApp.'}

    def create(self, request, *args, **kwargs):
        """Registra el pago; con `send_whatsapp: true` envía el recibo ya confirmada la transacción.

        El envío va después del `atomic` de `perform_create` (que ya hizo commit): un
        WhatsApp lento o caído nunca deshace el pago. La respuesta 201 trae `whatsapp`.
        """
        enviar = request.data.get('send_whatsapp') in (True, 'true', 'True', '1', 1)
        response = super().create(request, *args, **kwargs)
        if enviar and response.status_code == status.HTTP_201_CREATED:
            payment = LoanPayment.objects.select_related('loan__customer').get(pk=self._pago_creado.pk)
            response.data['whatsapp'] = self._send_receipt_whatsapp(request, payment)
        return response

    def perform_create(self, serializer):
        from apps.cashbox.services import record_payment_inflow

        # Pago, líneas del reparto, conciliación del préstamo y caja: todo o nada. El
        # préstamo se bloquea antes de leer lo pendiente: dos pagos seguidos al mismo
        # préstamo se reparten uno detrás del otro (el segundo ve las líneas del primero).
        with transaction.atomic():
            loan = Loan.objects.select_for_update(of=('self',)).get(pk=serializer.validated_data['loan'].pk)
            payment = serializer.save(created_by=self.request.user, loan=loan)
            record_payment_inflow(payment, self.request.user)
        self._pago_creado = payment

    def _receipt_response(self, request, inline: bool):
        from apps.core.printing.render import pdf_response

        from .printing import parse_formato
        from .printing.receipt import print_receipt

        if request.method == 'HEAD':
            # Un HEAD no imprime: no renderiza ni gasta el original del cliente.
            return HttpResponseNotAllowed(['GET'])
        payment = self.get_object()
        formato = parse_formato(request, 'media-carta', {'media-carta', 'ticket'})
        return pdf_response(
            print_receipt(payment, formato, request.user), f'recibo-{payment.payment_number}.pdf', inline=inline
        )

    @action(detail=True, methods=['get'], url_path='receipt-pdf')
    def receipt_pdf(self, request, pk=None):
        """Recibo de pago en PDF (descarga). ``?formato=media-carta|ticket``."""
        return self._receipt_response(request, inline=False)

    @action(detail=True, methods=['get'], url_path='receipt-preview')
    def receipt_preview(self, request, pk=None):
        """Recibo de pago en PDF (vista en el navegador). ``?formato=media-carta|ticket``."""
        return self._receipt_response(request, inline=True)

    @action(detail=True, methods=['post'])
    def confirm(self, request, pk=None):
        """
        Confirm a pending payment.
        Updates loan schedule and outstanding balance.
        Optionally sends WhatsApp receipt.
        """
        from .signals import reconcile_loan_from_payments

        payment = self.get_object()

        if payment.status != 'pending':
            return Response(
                {'error': 'Solo se pueden confirmar pagos pendientes'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Get optional WhatsApp sending parameters
        send_whatsapp = request.data.get('send_whatsapp', False)
        phone = request.data.get('phone')

        from apps.billing.services.cobro_ecf import encolar_comprobante_de_cobro
        from apps.cashbox.services import record_payment_inflow

        from .services.payment_allocation import MontoExcedido, politica_del_prestamo, repartir_pago

        # Al confirmar, el pago se reparte contra lo pendiente de ese momento (con el
        # préstamo bloqueado) y el préstamo se concilia desde las líneas.
        with transaction.atomic():
            loan = Loan.objects.select_for_update(of=('self',)).get(pk=payment.loan_id)
            payment = LoanPayment.objects.select_for_update(of=('self',)).get(pk=payment.pk)
            payment.loan = loan
            if payment.status != 'pending':
                return Response(
                    {'error': 'Solo se pueden confirmar pagos pendientes'},
                    status=status.HTTP_400_BAD_REQUEST
                )
            payment.status = 'completed'
            payment.save(update_fields=['status', 'updated_at'])

            if loan.payment_schedules.exists() and not payment.allocations.exists():
                try:
                    repartir_pago(payment, politica_del_prestamo(loan, request))
                except MontoExcedido as exc:
                    transaction.set_rollback(True)
                    return Response({'amount': [str(exc)]}, status=status.HTTP_400_BAD_REQUEST)

            reconcile_loan_from_payments(loan)
            record_payment_inflow(payment, request.user)
            encolar_comprobante_de_cobro(payment)

        # Send WhatsApp receipt — either explicitly requested or auto-enabled
        whatsapp = {'sent': False, 'error': None}
        tenant = getattr(request, 'tenant', None)
        auto_whatsapp = getattr(tenant, 'enable_whatsapp_reminders', False) if tenant else False
        if send_whatsapp or auto_whatsapp:
            whatsapp = self._send_receipt_whatsapp(request, payment, phone)

        serializer = self.get_serializer(payment)
        response_data = {
            'message': 'Pago confirmado exitosamente',
            'payment': serializer.data
        }

        # Include WhatsApp status if it was requested
        if send_whatsapp:
            response_data['whatsapp'] = whatsapp

        return Response(response_data)

    def _log_void(self, request, payment, old_status, reason, **extra):
        """Traza de anulación/reverso en AuditLog (falla junto con la operación)."""
        from apps.audit.middleware import get_client_ip, get_user_agent
        from apps.audit.models import AuditLog

        AuditLog.log(
            tenant=request.tenant,
            user=request.user,
            action='payment_void',
            model_name='LoanPayment',
            object_id=payment.id,
            object_repr=str(payment),
            changes={'status': {'old': old_status, 'new': payment.status}},
            ip_address=get_client_ip(request),
            user_agent=get_user_agent(request),
            extra_data={
                'reason': reason,
                'payment_number': payment.payment_number,
                'loan_number': payment.loan.loan_number,
                'amount': str(payment.amount.amount),
                'currency': payment.amount.currency.code,
                'payment_method': payment.payment_method,
                **extra,
            },
        )

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        """Cancel a pending payment (`reason` opcional, queda en AuditLog)."""
        payment = self.get_object()

        if payment.status not in ['pending']:
            return Response(
                {'error': 'Solo se pueden cancelar pagos pendientes'},
                status=status.HTTP_400_BAD_REQUEST
            )

        reason = (request.data.get('reason') or '').strip()
        with transaction.atomic():
            payment.status = 'cancelled'
            payment.save(update_fields=['status', 'updated_at'])
            self._log_void(request, payment, 'pending', reason)

        return Response({'message': 'Pago cancelado'})

    def _log_void_auth_failed(self, request, payment, authorizer, attempts):
        """Traza de un código de autorización fallido (nunca el código)."""
        from apps.audit.middleware import get_client_ip, get_user_agent
        from apps.audit.models import AuditLog

        AuditLog.log(
            tenant=request.tenant,
            user=request.user,
            action='payment_void_auth_failed',
            model_name='LoanPayment',
            object_id=payment.id,
            object_repr=str(payment),
            ip_address=get_client_ip(request),
            user_agent=get_user_agent(request),
            extra_data={
                'authorizer_id': authorizer.id,
                'authorizer_name': authorizer.get_full_name(),
                'attempts': attempts,
                'payment_number': payment.payment_number,
            },
        )

    def _authorize_reversal(self, request, payment):
        """Valida el autorizador y su TOTP (`apps.users.authorizers.autorizar_con_totp`).

        Devuelve (autorizador, None) o (None, Response); un código fallido deja traza en
        AuditLog sobre el pago.
        """
        from apps.users.authorizers import autorizar_con_totp

        return autorizar_con_totp(
            request,
            lambda authorizer, attempts: self._log_void_auth_failed(request, payment, authorizer, attempts),
        )

    @staticmethod
    def _reverse_status_error(payment):
        """400 si el pago no se puede reversar (ya reversado o no completado); si no, None."""
        if payment.status == 'reversed':
            return Response(
                {'error': 'El pago ya ha sido reversado'},
                status=status.HTTP_400_BAD_REQUEST
            )
        if payment.status != 'completed':
            return Response(
                {'error': 'Solo se pueden reversar pagos completados'},
                status=status.HTTP_400_BAD_REQUEST
            )
        return None

    @action(detail=True, methods=['post'])
    def reverse(self, request, pk=None):
        """
        Reverse a completed payment.
        This will reverse the updates made to loan and schedule.

        Exige `payments.void` (mapa del viewset), `reason` y la autorización de un dueño o
        administrador con 2FA: `authorizer_id` + `code` (su TOTP de 6 dígitos), aunque quien
        revierte sea admin. Guarda quién, cuándo, por qué y quién autorizó en el pago y en
        AuditLog.
        """
        from .signals import reconcile_loan_from_payments

        payment = self.get_object()

        status_error = self._reverse_status_error(payment)
        if status_error is not None:
            return status_error

        reason = (request.data.get('reason') or '').strip()
        if not reason:
            return Response(
                {'error': 'Indica el motivo del reverso'},
                status=status.HTTP_400_BAD_REQUEST
            )

        authorizer, error = self._authorize_reversal(request, payment)
        if error is not None:
            return error

        from apps.cashbox.services import record_payment_reversal

        # Mark payment as reversed, then rebuild the loan state from remaining completed payments.
        # El estado se vuelve a leer con el pago bloqueado: dos reversos simultáneos (cada uno con
        # su código válido) pasan la lectura de arriba, pero sólo uno encuentra 'completed' aquí;
        # sin esto la caja abierta saldría dos veces. La autorización (TOTP) queda fuera del lock.
        # Orden de bloqueo como en el alta y la confirmación: préstamo → pago.
        with transaction.atomic():
            loan = Loan.objects.select_for_update(of=('self',)).get(pk=payment.loan_id)
            payment = LoanPayment.objects.select_for_update().get(pk=payment.pk)
            status_error = self._reverse_status_error(payment)
            if status_error is not None:
                return status_error
            payment.loan = loan

            payment.status = 'reversed'
            payment.reversed_at = timezone.now()
            payment.reversed_by = request.user
            payment.reversal_reason = reason
            payment.save(update_fields=[
                'status', 'reversed_at', 'reversed_by', 'reversal_reason', 'updated_at',
            ])

            reconcile_loan_from_payments(loan)
            refunds = record_payment_reversal(payment, request.user)
            self._log_void(
                request, payment, 'completed', reason,
                cash_refund_movements=[str(m.id) for m in refunds],
                authorized_by={'id': authorizer.id, 'name': authorizer.get_full_name()},
            )
            self._anular_comprobante(payment, reason, getattr(request, 'tenant', None))

        return Response({'message': 'Pago reversado exitosamente'})

    @staticmethod
    def _anular_comprobante(payment, reason, tenant):
        """Anula el comprobante e-CF del cobro o encola su nota de crédito; lo fiscal nunca hace fallar el reverso.

        Corre en un savepoint propio y sin red: el envío de la nota lo hace la cola después de confirmar.
        """
        from apps.billing.services.cobro_ecf import anular_comprobante_de_cobro

        try:
            with transaction.atomic():
                anular_comprobante_de_cobro(payment, reason, tenant)
        except Exception:
            logger.exception('No se pudo anular el comprobante e-CF del pago %s', payment.pk)


class LoanScheduleViewSet(viewsets.ReadOnlyModelViewSet):
    """
    ViewSet for viewing loan schedules (read-only)
    """
    queryset = LoanSchedule.objects.select_related('loan', 'loan__customer').all()
    serializer_class = LoanScheduleSerializer
    permission_classes = [IsAuthenticated, CanManageLoans]
    permission_codes = {
        'list': 'loans.view',
        'retrieve': 'loans.view',
        'overdue': 'loans.view',
    }
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ['status', 'loan']
    ordering_fields = ['due_date', 'installment_number']
    ordering = ['loan', 'installment_number']

    @action(detail=False, methods=['get'])
    def overdue(self, request):
        """Get all overdue schedules"""
        overdue = self.get_queryset().filter(
            due_date__lt=timezone.localdate(),
            status__in=['pending', 'partial', 'overdue']
        )
        serializer = self.get_serializer(overdue, many=True)
        return Response(serializer.data)


class _PendingLoanRowMixin:
    """Garantías y garantes por la API: sólo se agregan, editan, mueven o borran mientras el
    préstamo está pendiente (lo que el aprobador revisó y lo que describe el contrato por firmar).

    Igual que los admins (ronda 13): la decisión se toma sobre los préstamos bloqueados con
    SELECT ... FOR UPDATE dentro de una transacción (apps/loans/locks.py, orden préstamo →
    fila → contrato → token). Si no, 400 con el mensaje bajo «loan». El borrado y el préstamo
    anterior de una fila movida rehacen su contrato aquí, sin silenciar errores: un fallo al
    renderizar deshace también el cambio de la fila.

    Ronda 15: tras bloquear los préstamos se bloquea la fila y la edición/el borrado actúan sobre
    esa fila fresca, no sobre la instancia que DRF leyó antes del bloqueo (si no, un cambio
    confirmado entretanto en la misma fila se pisaría con valores viejos). Fila desaparecida → 404.
    Los admins no cambian esta ronda: Django relee el objeto dentro de su transacción y el POST
    del formulario trae todos los campos.
    """
    write_message = None
    delete_message = None

    def _update_kwargs(self):
        return {}

    def _regenerate(self, loan_id):
        from .utils_contracts import regenerate_latest_loan_contract

        loan = Loan.objects.filter(pk=loan_id).first()
        if loan is not None:
            regenerate_latest_loan_contract(loan, getattr(self.request, 'tenant', None))

    def perform_create(self, serializer):
        try:
            with transaction.atomic():
                lock_pending_loans([serializer.validated_data['loan'].pk])
                # El serializer rehace el contrato del préstamo con el préstamo ya bloqueado.
                serializer.save(created_by=self.request.user)
        except LoanNotPending:
            assert self.write_message, 'write_message sin definir en la vista'
            raise ValidationError({'loan': self.write_message})

    def _lock_fresh_row(self, model, pk):
        try:
            return lock_row(model, pk)
        except model.DoesNotExist:
            raise NotFound()

    def perform_update(self, serializer):
        instance = serializer.instance
        model = type(instance)
        stale_loan_id = instance.loan_id
        new_loan = serializer.validated_data.get('loan')
        try:
            with transaction.atomic():
                lock_row_loans(
                    model, instance,
                    [stale_loan_id, new_loan.pk if new_loan is not None else stale_loan_id],
                )
                # La fila tal como está bajo bloqueo: los campos que no vienen en la petición
                # conservan su valor actual (p. ej. un status cambiado por un release concurrente).
                fresh = self._lock_fresh_row(model, instance.pk)
                # El préstamo anterior es el que validó el bloqueo, no el leído antes de él.
                previous_loan_id = fresh.loan_id
                new_loan_id = new_loan.pk if new_loan is not None else previous_loan_id
                serializer.instance = fresh
                serializer.save(**self._update_kwargs())
                # El serializer rehace el contrato del préstamo nuevo; si la fila cambió de
                # préstamo, el anterior también se rehace porque la pierde (igual que el admin).
                if new_loan_id != previous_loan_id:
                    self._regenerate(previous_loan_id)
        except LoanNotPending:
            assert self.write_message, 'write_message sin definir en la vista'
            raise ValidationError({'loan': self.write_message})

    def perform_destroy(self, instance):
        model = type(instance)
        try:
            with transaction.atomic():
                lock_row_loans(model, instance, [instance.loan_id])
                # Se borra la fila bloqueada; su loan_id es el que validó el bloqueo.
                fresh = self._lock_fresh_row(model, instance.pk)
                loan_id = fresh.loan_id
                fresh.delete()
                # El contrato por firmar deja de nombrar la garantía/el garante borrado.
                self._regenerate(loan_id)
        except LoanNotPending:
            assert self.delete_message, 'delete_message sin definir en la vista'
            raise ValidationError({'loan': self.delete_message})


class CollateralViewSet(_PendingLoanRowMixin, viewsets.ModelViewSet):
    """
    ViewSet for managing collaterals
    """
    queryset = Collateral.objects.select_related('loan').all()
    serializer_class = CollateralSerializer
    permission_classes = [IsAuthenticated, CanManageLoans]
    permission_codes = {
        'list': 'loans.view',
        'retrieve': 'loans.view',
        'create': 'loans.edit',
        'update': 'loans.edit',
        'partial_update': 'loans.edit',
        'destroy': 'loans.edit',
        'release': 'loans.edit',
        'liquidate': 'loans.edit',
    }
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['collateral_type', 'status', 'loan']
    search_fields = ['description', 'loan__loan_number']
    ordering_fields = ['created_at', 'estimated_value']
    ordering = ['-created_at']

    def create(self, request, *args, **kwargs):
        import logging
        logger = logging.getLogger(__name__)
        logger.warning(f"Collateral create request data: {request.data}")
        serializer = self.get_serializer(data=request.data)
        if not serializer.is_valid():
            logger.warning(f"Collateral validation errors: {serializer.errors}")
        return super().create(request, *args, **kwargs)

    write_message = 'Las garantías sólo se modifican mientras el préstamo está pendiente.'
    delete_message = 'Las garantías sólo se eliminan mientras el préstamo está pendiente.'

    @action(detail=True, methods=['post'])
    def release(self, request, pk=None):
        """Release a collateral"""
        collateral = self.get_object()
        # Bloquea la fila y sólo escribe el estado: no pisa una edición concurrente de la
        # garantía. No toma bloqueo de préstamo (orden fila → nada más).
        with transaction.atomic():
            collateral = self._lock_fresh_row(Collateral, collateral.pk)
            collateral.status = 'released'
            collateral.save(update_fields=['status', 'updated_at'])
        return Response({'status': 'collateral released'})

    @action(detail=True, methods=['post'])
    def liquidate(self, request, pk=None):
        """Mark collateral as liquidated"""
        collateral = self.get_object()
        # Bloquea la fila y sólo escribe el estado: no pisa una edición concurrente de la
        # garantía. No toma bloqueo de préstamo (orden fila → nada más).
        with transaction.atomic():
            collateral = self._lock_fresh_row(Collateral, collateral.pk)
            collateral.status = 'liquidated'
            collateral.save(update_fields=['status', 'updated_at'])
        return Response({'status': 'collateral liquidated'})


class CollectionReminderViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing collection reminders
    """
    queryset = CollectionReminder.objects.select_related(
        'loan', 'customer', 'loan_schedule', 'sent_by'
    ).all()
    permission_classes = [IsAuthenticated, CanManageCollections]
    permission_codes = {
        'list': 'collections.view',
        'retrieve': 'collections.view',
        'pending': 'collections.view',
        'scheduled_today': 'collections.view',
        'create': 'collections.reminders',
        'update': 'collections.reminders',
        'partial_update': 'collections.reminders',
        'destroy': 'collections.reminders',
        'send': 'collections.reminders',
        'cancel': 'collections.reminders',
    }
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['status', 'reminder_type', 'channel', 'loan', 'customer']
    search_fields = [
        'loan__loan_number', 'customer__first_name',
        'customer__last_name', 'message_content'
    ]
    ordering_fields = ['scheduled_for', 'sent_at', 'created_at']
    ordering = ['-scheduled_for']

    def get_serializer_class(self):
        if self.action in ['create', 'update', 'partial_update']:
            return CollectionReminderCreateSerializer
        return CollectionReminderSerializer

    def perform_create(self, serializer):
        """Auto-set status to pending"""
        serializer.save(status='pending')

    @action(detail=True, methods=['post'])
    def send(self, request, pk=None):
        """
        Send a reminder (mark as sent)
        In production, this would trigger actual sending via email/SMS/WhatsApp
        """
        reminder = self.get_object()

        if reminder.status != 'pending':
            return Response(
                {'error': 'Solo se pueden enviar recordatorios pendientes'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Update reminder
        reminder.status = 'sent'
        reminder.sent_at = timezone.now()
        reminder.sent_by = request.user
        reminder.save()

        # TODO: Integrate with actual email/SMS/WhatsApp API
        # For now, we just mark it as sent

        serializer = self.get_serializer(reminder)
        return Response({
            'message': 'Recordatorio enviado exitosamente',
            'reminder': serializer.data
        })

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        """Cancel a pending reminder"""
        reminder = self.get_object()

        if reminder.status not in ['pending']:
            return Response(
                {'error': 'Solo se pueden cancelar recordatorios pendientes'},
                status=status.HTTP_400_BAD_REQUEST
            )

        reminder.status = 'cancelled'
        reminder.save()

        return Response({'message': 'Recordatorio cancelado'})

    @action(detail=False, methods=['get'])
    def pending(self, request):
        """Get all pending reminders"""
        pending = self.get_queryset().filter(status='pending')
        serializer = self.get_serializer(pending, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def scheduled_today(self, request):
        """Get reminders scheduled for today"""
        today = timezone.localdate()
        reminders = self.get_queryset().filter(
            scheduled_for__date=today,
            status='pending'
        )
        serializer = self.get_serializer(reminders, many=True)
        return Response(serializer.data)


class CollectionContactViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing collection contacts (contact history)
    """
    queryset = CollectionContact.objects.select_related(
        'loan', 'customer', 'contacted_by'
    ).all()
    permission_classes = [IsAuthenticated, CanManageCollections]
    permission_codes = {
        'list': 'collections.view',
        'retrieve': 'collections.view',
        'requiring_escalation': 'collections.view',
        'promises_due_today': 'collections.view',
        'broken_promises': 'collections.view',
        'by_collector': 'collections.view',
        'promise_ticket': 'collections.view',
        'create': 'collections.contacts',
        'update': 'collections.contacts',
        'partial_update': 'collections.contacts',
        'destroy': 'collections.contacts',
        'mark_promise_kept': 'collections.contacts',
        'mark_promise_broken': 'collections.contacts',
        'escalate': 'collections.contacts',
    }
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = [
        'contact_type', 'outcome', 'loan', 'customer',
        'requires_escalation', 'promise_kept'
    ]
    search_fields = [
        'loan__loan_number', 'customer__first_name',
        'customer__last_name', 'notes'
    ]
    ordering_fields = ['contact_date', 'created_at', 'promise_date']
    ordering = ['-contact_date']

    def get_serializer_class(self):
        if self.action in ['create', 'update', 'partial_update']:
            return CollectionContactCreateSerializer
        return CollectionContactSerializer

    def perform_create(self, serializer):
        """Auto-assign contacted_by to current user"""
        serializer.save(contacted_by=self.request.user)

    @action(detail=True, methods=['post'])
    def mark_promise_kept(self, request, pk=None):
        """Mark a promise to pay as kept"""
        contact = self.get_object()

        if contact.outcome not in ['promise_to_pay', 'payment_plan']:
            return Response(
                {'error': 'Este contacto no tiene una promesa de pago registrada'},
                status=status.HTTP_400_BAD_REQUEST
            )

        contact.promise_kept = True
        contact.save()

        return Response({'message': 'Promesa de pago marcada como cumplida'})

    @action(detail=True, methods=['post'])
    def mark_promise_broken(self, request, pk=None):
        """Mark a promise to pay as broken"""
        contact = self.get_object()

        if contact.outcome not in ['promise_to_pay', 'payment_plan']:
            return Response(
                {'error': 'Este contacto no tiene una promesa de pago registrada'},
                status=status.HTTP_400_BAD_REQUEST
            )

        contact.promise_kept = False
        contact.save()

        return Response({'message': 'Promesa de pago marcada como incumplida'})

    @action(detail=True, methods=['post'])
    def escalate(self, request, pk=None):
        """Escalate a contact to supervisor"""
        contact = self.get_object()
        contact.requires_escalation = True
        contact.save()

        return Response({'message': 'Contacto escalado a supervisor'})

    @action(detail=False, methods=['get'])
    def requiring_escalation(self, request):
        """Get all contacts requiring escalation"""
        contacts = self.get_queryset().filter(requires_escalation=True)
        serializer = self.get_serializer(contacts, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def promises_due_today(self, request):
        """Get contacts with promises due today"""
        today = timezone.localdate()
        contacts = self.get_queryset().filter(
            promise_date=today,
            promise_kept__isnull=True
        )
        serializer = self.get_serializer(contacts, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def broken_promises(self, request):
        """Get contacts with broken promises"""
        contacts = self.get_queryset().filter(promise_kept=False)
        serializer = self.get_serializer(contacts, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['get'], url_path='promise-ticket')
    def promise_ticket(self, request, pk=None):
        """Compromiso de pago en ticket de 80 mm (sólo contactos con promesa de monto y fecha)."""
        from apps.core.printing.render import pdf_response

        from .printing.promise import render_promise

        contact = self.get_object()
        if not contact.promise_date or not contact.promise_amount:
            return Response({'error': 'El contacto no tiene una promesa de pago'}, status=status.HTTP_400_BAD_REQUEST)
        return pdf_response(render_promise(contact), f'compromiso_{contact.loan.loan_number}.pdf', inline=False)

    @action(detail=False, methods=['get'])
    def by_collector(self, request):
        """Get contacts by collector (current user or specified user_id)"""
        user_id = request.query_params.get('user_id', request.user.id)
        contacts = self.get_queryset().filter(contacted_by_id=user_id)

        # Optional date range filter
        start_date = request.query_params.get('start_date')
        end_date = request.query_params.get('end_date')

        if start_date:
            contacts = contacts.filter(contact_date__gte=start_date)
        if end_date:
            contacts = contacts.filter(contact_date__lte=end_date)

        serializer = self.get_serializer(contacts, many=True)
        return Response(serializer.data)

# ============================================================================
# CONTRACT TEMPLATE VIEWSET
# ============================================================================

class ContractTemplateViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing contract templates
    """
    from .models_contracts import ContractTemplate
    from .serializers import ContractTemplateSerializer, ContractTemplateListSerializer

    queryset = ContractTemplate.objects.all()
    permission_classes = [IsAuthenticated, CanManageLoans]
    permission_codes = {
        'list': 'contracts.view',
        'retrieve': 'contracts.view',
        'variables': 'contracts.view',
        'create': 'contracts.templates',
        'update': 'contracts.templates',
        'partial_update': 'contracts.templates',
        'destroy': 'contracts.templates',
        'set_default': 'contracts.templates',
        'duplicate': 'contracts.templates',
    }
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['is_active', 'is_default']
    search_fields = ['name', 'description']
    ordering_fields = ['created_at', 'name', 'is_default']
    ordering = ['-is_default', '-created_at']

    def get_serializer_class(self):
        if self.action == 'list':
            from .serializers import ContractTemplateListSerializer
            return ContractTemplateListSerializer
        from .serializers import ContractTemplateSerializer
        return ContractTemplateSerializer

    def perform_create(self, serializer):
        """Auto-assign created_by user"""
        serializer.save(created_by=self.request.user)

    @action(detail=True, methods=['post'])
    def set_default(self, request, pk=None):
        """Set this template as the default"""
        template = self.get_object()
        template.is_default = True
        template.save()
        return Response({'message': 'Plantilla establecida como predeterminada'})

    @action(detail=True, methods=['post'])
    def duplicate(self, request, pk=None):
        """Duplicate a template"""
        from .models_contracts import ContractTemplate
        template = self.get_object()

        # Create a copy
        new_template = ContractTemplate.objects.create(
            name=f"{template.name} (Copia)",
            description=template.description,
            content=template.content,
            is_active=False,
            is_default=False,
            loan_types=template.loan_types,
            footer_text=template.footer_text,
            created_by=request.user
        )

        serializer = self.get_serializer(new_template)
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def variables(self, request):
        """Get list of available variables for templates"""
        from .utils_contracts import get_available_variables
        return Response({'variables': get_available_variables()})


# ============================================================================
# CONTRACT VIEWSET
# ============================================================================

class ContractViewSet(viewsets.ModelViewSet):
    """
    ViewSet for managing contracts
    """
    from .models_contracts import Contract

    queryset = Contract.objects.select_related(
        'loan', 'loan__customer', 'template', 'generated_by'
    ).all()
    permission_classes = [IsAuthenticated, CanManageLoans]
    # El catálogo sólo tiene contracts.view/create/templates: editar, borrar y cada paso de la
    # formalización (regenerar, firmas, activar, cancelar, archivar, enviar a firma) es contracts.create.
    permission_codes = {
        'list': 'contracts.view',
        'retrieve': 'contracts.view',
        'download_pdf': 'contracts.view',
        'view_pdf': 'contracts.view',
        'create': 'contracts.create',
        'update': 'contracts.create',
        'partial_update': 'contracts.create',
        'destroy': 'contracts.create',
        'regenerate': 'contracts.create',
        'sign_customer': 'contracts.create',
        'sign_officer': 'contracts.create',
        'activate': 'contracts.create',
        'cancel': 'contracts.create',
        'archive': 'contracts.create',
        'unarchive': 'contracts.create',
        'send_for_signature': 'contracts.create',
    }
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['status', 'loan', 'is_archived']
    search_fields = ['contract_number', 'loan__loan_number', 'loan__customer__first_name', 'loan__customer__last_name']
    ordering_fields = ['generated_at', 'status']
    ordering = ['-generated_at']

    def get_queryset(self):
        """
        Filter archived contracts by default unless explicitly requested.
        Only applies to list action, not to retrieve/detail actions.
        """
        queryset = super().get_queryset()

        # Only filter archived contracts in list view
        if self.action == 'list':
            # Check if user wants to see archived contracts
            show_archived = self.request.query_params.get('show_archived', 'false').lower() == 'true'

            if not show_archived:
                # By default, exclude archived contracts from list
                queryset = queryset.filter(is_archived=False)

        return queryset

    def get_serializer_class(self):
        if self.action == 'list':
            from .serializers import ContractListSerializer
            return ContractListSerializer
        elif self.action == 'create':
            from .serializers import ContractCreateSerializer
            return ContractCreateSerializer
        from .serializers import ContractSerializer
        return ContractSerializer

    def perform_create(self, serializer):
        """Generate contract from template"""
        # Alta suelta de un contrato (borrador); la del préstamo nuevo usa create_contract_for_loan (por firmar).
        with transaction.atomic():
            # validate_loan comprobó la regla sin bloqueo (para el 400 del formulario); la decisión
            # vale sobre el préstamo bloqueado: dos altas simultáneas, o un contrato pasado a
            # abierto entretanto, no dejan dos contratos abiertos (orden préstamo → contrato).
            try:
                loan = lock_loan(serializer.validated_data['loan'].pk)
            except Loan.DoesNotExist:
                raise NotFound('El préstamo ya no existe; pudo haber sido eliminado por otra operación.')
            if loan_has_open_contract(loan):
                raise ValidationError({'loan': [OPEN_CONTRACT_MESSAGE]})

            contract = serializer.save(loan=loan, generated_by=self.request.user)

            template = contract.template
            tenant = getattr(self.request, 'tenant', None)

            if template:
                contract.content = render_contract_content(template, contract.loan, tenant)
                contract.save()

        return contract

    def perform_update(self, serializer):
        # Se decide y se escribe sobre la fila bloqueada: un cancel (u otra acción) confirmado
        # entretanto queda a la vista y no se pisa con la copia leída por get_object(). Sólo se
        # guardan los campos editables enviados; estado, contenido y firmas no se tocan.
        with transaction.atomic():
            contract = _lock_contract(serializer.instance)
            if contract.status in TERMINAL_CONTRACT_STATUSES:
                raise ValidationError(
                    {'status': 'Este contrato está cancelado o completado; genere uno nuevo.'}
                )
            validated_data = serializer.validated_data
            for attr, value in validated_data.items():
                setattr(contract, attr, value)
            contract.save(update_fields=list(validated_data) + ['updated_at'])
            serializer.instance = contract

    def perform_destroy(self, instance):
        # Borrar no sustituye a cancelar: sólo se borra un contrato sin firmas, en borrador o
        # por firmar, de un préstamo no desembolsado. Se bloquea sólo el contrato; el préstamo
        # se lee sin bloquearlo (orden préstamo → contrato), como en cancel.
        with transaction.atomic():
            contract = _lock_contract(instance)
            # Mismo predicado que ContractAdmin (policy.contract_deletable).
            if not contract_deletable(contract):
                raise ValidationError({
                    'error': 'Solo se eliminan contratos sin firmas de préstamos no desembolsados; '
                             'use cancelar.'
                })
            contract.delete()

    @action(detail=True, methods=['post'])
    def regenerate(self, request, pk=None):
        """Regenerate contract content from template"""

        contract = self.get_object()

        with transaction.atomic():
            # Se decide sobre la fila bloqueada: una firma concurrente no se pisa.
            contract = _lock_contract(contract)

            if (
                contract.customer_signed_at
                or contract.officer_signed_at
                or contract.status in ('signed', 'active', 'completed', 'cancelled')
            ):
                return Response(
                    {'error': 'No se puede regenerar un contrato firmado.'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            if not contract.template:
                return Response(
                    {'error': 'No se puede regenerar un contrato sin plantilla'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            tenant = getattr(request, 'tenant', None)

            rendered_content = render_contract_content(contract.template, contract.loan, tenant)

            contract.content = rendered_content
            contract.save()

        serializer = self.get_serializer(contract)
        return Response(serializer.data)

    @action(detail=True, methods=['post'])
    def sign_customer(self, request, pk=None):
        """Mark contract as signed by customer"""
        contract = self.get_object()

        with transaction.atomic():
            # Se decide sobre la fila bloqueada: dos firmas simultáneas no pasan ambas la
            # comprobación, y una cancelación concurrente no se revive. Antes se bloquea el
            # préstamo: firmar un borrador lo pasa a pending_signature (un solo contrato abierto).
            loan, contract = _lock_loan_then_contract(contract)

            # Cancelado o completado es definitivo: firmar o activar lo reviviría.
            terminal = _terminal_contract_response(contract)
            if terminal is not None:
                return terminal

            conflict = _open_contract_conflict(loan, contract)
            if conflict is not None:
                return conflict

            if contract.customer_signed_at:
                return Response(
                    {'error': 'El cliente ya firmó este contrato'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Handle signature - can be file or base64 string
            signature_file = request.FILES.get('signature')
            signature_data = request.data.get('signature_data')  # base64 from canvas

            if signature_file:
                contract.customer_signature = signature_file
            elif signature_data:
                # Handle base64 signature from canvas
                import base64
                from django.core.files.base import ContentFile
                import uuid

                try:
                    # Remove data URL prefix if present
                    if ',' in signature_data:
                        signature_data = signature_data.split(',')[1]

                    signature_binary = base64.b64decode(signature_data)
                    signature_file = ContentFile(signature_binary, name=f'signature_{uuid.uuid4()}.png')
                    contract.customer_signature = signature_file
                except Exception as e:
                    return Response(
                        {'error': f'Error al procesar firma: {str(e)}'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

            contract.customer_signed_at = timezone.now()

            if contract.status == 'draft':
                contract.status = 'pending_signature'
            elif contract.is_fully_signed:
                contract.status = 'signed'

            contract.save()
            fijar_minimo_del_contrato(contract)

        return Response({'message': 'Contrato firmado por el cliente'})

    @action(detail=True, methods=['post'])
    def sign_officer(self, request, pk=None):
        """Mark contract as signed by loan officer"""
        contract = self.get_object()

        with transaction.atomic():
            # Se decide sobre la fila bloqueada: una cancelación concurrente no se revive. Antes
            # se bloquea el préstamo: firmar un borrador lo pasa a pending_signature.
            loan, contract = _lock_loan_then_contract(contract)

            # Cancelado o completado es definitivo: firmar o activar lo reviviría.
            terminal = _terminal_contract_response(contract)
            if terminal is not None:
                return terminal

            conflict = _open_contract_conflict(loan, contract)
            if conflict is not None:
                return conflict

            if contract.officer_signed_at:
                return Response(
                    {'error': 'El oficial ya firmó este contrato'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Handle signature - can be file or base64 string
            signature_file = request.FILES.get('signature')
            signature_data = request.data.get('signature_data')  # base64 from canvas

            if signature_file:
                contract.officer_signature = signature_file
            elif signature_data:
                # Handle base64 signature from canvas
                import base64
                from django.core.files.base import ContentFile
                import uuid

                try:
                    # Remove data URL prefix if present
                    if ',' in signature_data:
                        signature_data = signature_data.split(',')[1]

                    signature_binary = base64.b64decode(signature_data)
                    signature_file = ContentFile(signature_binary, name=f'signature_{uuid.uuid4()}.png')
                    contract.officer_signature = signature_file
                except Exception as e:
                    return Response(
                        {'error': f'Error al procesar firma: {str(e)}'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

            contract.officer_signed_at = timezone.now()

            if contract.status == 'draft':
                contract.status = 'pending_signature'
            elif contract.is_fully_signed:
                contract.status = 'signed'

            contract.save()
            fijar_minimo_del_contrato(contract)

        return Response({'message': 'Contrato firmado por el oficial'})

    @action(detail=True, methods=['post'])
    def activate(self, request, pk=None):
        """Activate a signed contract"""
        contract = self.get_object()

        with transaction.atomic():
            # Se decide sobre la fila bloqueada: una cancelación concurrente no se revive.
            contract = _lock_contract(contract)

            # Cancelado o completado es definitivo: firmar o activar lo reviviría.
            terminal = _terminal_contract_response(contract)
            if terminal is not None:
                return terminal

            # Defensa en profundidad: activar sólo pasa de abierto a abierto (pending_signature o
            # signed → active), así que no necesita el bloqueo del préstamo ni la regla de un solo
            # contrato abierto. Un borrador nunca se activa, aunque traiga ambas firmas.
            if contract.status not in ('pending_signature', 'signed'):
                return Response(
                    {'error': 'Solo se activan contratos pendientes de firma o firmados.'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            if not contract.is_fully_signed:
                return Response(
                    {'error': 'El contrato debe estar firmado por todas las partes'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            contract.status = 'active'
            contract.save()

        return Response({'message': 'Contrato activado'})

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        """Cancel a contract"""
        contract = self.get_object()

        with transaction.atomic():
            # Se decide sobre la fila bloqueada: si un desembolso tenía el contrato bloqueado,
            # esto espera a que termine y ve el préstamo ya desembolsado.
            contract = _lock_contract(contract)

            if contract.status in ['completed', 'cancelled']:
                return Response(
                    {'error': 'No se puede cancelar un contrato completado o ya cancelado'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # El contrato de un préstamo ya desembolsado no se cancela: dejaría un préstamo
            # activo sin contrato vigente. Se lee el préstamo sin bloquearlo (orden préstamo →
            # contrato); el desembolso bloquea el contrato que valida, así que si es éste no
            # puede colarse entre esta comprobación y la escritura.
            if contract.loan.status not in LOAN_STATUSES_BEFORE_DISBURSEMENT:
                return Response(
                    {'error': 'No se puede cancelar el contrato de un préstamo ya desembolsado.'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            contract.status = 'cancelled'
            contract.notes = f"{contract.notes}\n\nCancelado el {timezone.now().strftime('%Y-%m-%d %H:%M')} por {request.user.get_full_name()}"
            contract.save()
            # Los enlaces públicos de firma pendientes dejan de servir.
            contract.signature_tokens.filter(used_at__isnull=True).update(used_at=timezone.now())

        return Response({'message': 'Contrato cancelado'})

    @action(detail=True, methods=['post'])
    def archive(self, request, pk=None):
        """Archive a contract (only for cancelled contracts)"""
        contract = self.get_object()

        with transaction.atomic():
            # Se decide y se escribe sobre la fila bloqueada, no sobre la copia de get_object().
            contract = _lock_contract(contract)

            if contract.status != 'cancelled':
                return Response(
                    {'error': 'Solo se pueden archivar contratos cancelados'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            if contract.is_archived:
                return Response(
                    {'error': 'Este contrato ya está archivado'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            contract.is_archived = True
            contract.archived_at = timezone.now()
            contract.archived_by = request.user
            contract.save()

        return Response({'message': 'Contrato archivado exitosamente'})

    @action(detail=True, methods=['post'])
    def unarchive(self, request, pk=None):
        """Unarchive a contract"""
        contract = self.get_object()

        with transaction.atomic():
            # Se decide y se escribe sobre la fila bloqueada, no sobre la copia de get_object().
            contract = _lock_contract(contract)

            if not contract.is_archived:
                return Response(
                    {'error': 'Este contrato no está archivado'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            if contract.status == 'cancelled':
                # La cancelación es definitiva: revivirlo reusaría una firma sobre términos viejos.
                return Response(
                    {'error': 'Un contrato cancelado no se puede desarchivar; genere uno nuevo.'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            contract.is_archived = False
            contract.archived_at = None
            contract.archived_by = None
            contract.save()

        return Response({'message': 'Contrato desarchivado exitosamente'})

    @action(detail=True, methods=['post'])
    def send_for_signature(self, request, pk=None):
        """Send contract via email and/or WhatsApp for signature"""
        import secrets
        from datetime import timedelta
        from django.core.mail import send_mail
        from django.conf import settings
        from .models_contracts import ContractSignatureToken
        from .utils_whatsapp import get_whatsapp_service

        contract = self.get_object()
        email = request.data.get('email')
        phone = request.data.get('phone')
        send_via = request.data.get('send_via', 'email')  # 'email', 'whatsapp', or 'both'
        days_valid = _parse_days_valid(request.data.get('days_valid', 7))  # Default 7 days
        if days_valid is None:
            return Response(
                {'error': 'days_valid debe ser un número entero de días entre 1 y 30.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Validation: at least one delivery method required
        if send_via == 'email' and not email:
            return Response(
                {'error': 'Se requiere un email'},
                status=status.HTTP_400_BAD_REQUEST
            )
        if send_via == 'whatsapp' and not phone:
            return Response(
                {'error': 'Se requiere un número de teléfono'},
                status=status.HTTP_400_BAD_REQUEST
            )
        if send_via == 'both' and (not email or not phone):
            return Response(
                {'error': 'Se requiere email y teléfono para enviar por ambos medios'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Generate secure token
        token = secrets.token_urlsafe(32)
        expires_at = timezone.now() + timedelta(days=days_valid)

        with transaction.atomic():
            # Se decide y se escribe sobre la fila bloqueada: un cancel o una firma confirmados
            # después de get_object() no se pisan con la copia vieja. Se bloquea el préstamo y
            # luego el contrato (orden préstamo → contrato → token): enviar un borrador lo pasa a
            # pending_signature y la regla de un solo contrato abierto se decide con el préstamo
            # bloqueado.
            loan, contract = _lock_loan_then_contract(contract)

            terminal = _terminal_contract_response(contract)
            if terminal is not None:
                return terminal

            if contract.is_archived:
                return Response(
                    {'error': 'Un contrato archivado no se puede enviar a firma.'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # La firma pública sólo acepta contratos pendientes de firma: enviar uno firmado o
            # activo daría un enlace que no sirve.
            if contract.status not in ('draft', 'pending_signature'):
                return Response(
                    {'error': 'Solo se pueden enviar a firma contratos en borrador o pendientes de firma.'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            conflict = _open_contract_conflict(loan, contract)
            if conflict is not None:
                return conflict

            if contract.status == 'draft':
                contract.status = 'pending_signature'
                contract.save(update_fields=['status', 'updated_at'])

            signature_token = ContractSignatureToken.objects.create(
                contract=contract,
                token=token,
                email=email or '',
                expires_at=expires_at,
                can_sign_as_customer=True,
                can_sign_as_officer=False,
            )

        # El envío (I/O externa) ocurre fuera de la transacción, sin mantener el bloqueo.

        # Get tenant for messaging
        tenant = getattr(request, 'tenant', None)
        company_name = tenant.business_name if tenant else 'CrediFlux'

        # Build signature URL
        frontend_url = getattr(settings, 'FRONTEND_URL', '').strip()
        if not frontend_url or 'localhost' in frontend_url or '127.0.0.1' in frontend_url:
            frontend_url = f"{request.scheme}://{request.get_host()}"
        signature_url = f"{frontend_url.rstrip('/')}/sign/{token}"

        # Track sending results
        sent_via_email = False
        sent_via_whatsapp = False
        errors = []

        # Send via email
        if send_via in ['email', 'both']:
            try:
                subject = f'Firma de Contrato - {contract.contract_number}'
                message = f"""
Hola,

{company_name} te ha enviado un contrato para tu firma.

Contrato: {contract.contract_number}
Cliente: {contract.customer_name}

Haz clic en el siguiente enlace para revisar y firmar el contrato:
{signature_url}

Este enlace expirará en {days_valid} días.

Si no solicitaste este contrato, puedes ignorar este mensaje.

Saludos,
{company_name}
                """

                send_mail(
                    subject,
                    message,
                    settings.DEFAULT_FROM_EMAIL,
                    [email],
                    fail_silently=False,
                )
                sent_via_email = True
            except Exception as e:
                errors.append(f'Error al enviar email: {str(e)}')

        # Send via WhatsApp
        if send_via in ['whatsapp', 'both']:
            try:
                whatsapp_service = get_whatsapp_service(tenant)
                if whatsapp_service.send_contract_signature_link(contract, phone, signature_url):
                    sent_via_whatsapp = True
                else:
                    errors.append('Error al enviar WhatsApp: El servicio no está configurado o falló el envío')
            except Exception as e:
                errors.append(f'Error al enviar WhatsApp: {str(e)}')

        # Check if at least one method succeeded
        if not sent_via_email and not sent_via_whatsapp:
            # Delete token if all methods failed
            signature_token.delete()
            return Response(
                {
                    'error': 'No se pudo enviar el contrato por ningún medio',
                    'details': errors
                },
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

        # Build success message
        sent_methods = []
        if sent_via_email:
            sent_methods.append(f'email ({email})')
        if sent_via_whatsapp:
            sent_methods.append(f'WhatsApp ({phone})')

        response_data = {
            'message': f'Contrato enviado vía {" y ".join(sent_methods)}',
            'token_id': str(signature_token.id),
            'expires_at': signature_token.expires_at,
            'sent_via': {
                'email': sent_via_email,
                'whatsapp': sent_via_whatsapp,
            }
        }

        # Include partial errors if some methods failed
        if errors:
            response_data['warnings'] = errors

        return Response(response_data)

    def _contract_pdf_response(self, inline: bool):
        from apps.core.printing.render import pdf_response

        from .printing.contract import render_contract

        contract = self.get_object()
        pdf = render_contract(contract, getattr(self.request, 'tenant', None))
        return pdf_response(pdf, f'{contract.contract_number}.pdf', inline=inline)

    @action(detail=True, methods=['get'])
    def download_pdf(self, request, pk=None):
        """Contrato en PDF (descarga)."""
        return self._contract_pdf_response(inline=False)

    @action(detail=True, methods=['get'])
    def view_pdf(self, request, pk=None):
        """Contrato en PDF para ver en el navegador."""
        return self._contract_pdf_response(inline=True)


# Public API views (no authentication required)
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny
from rest_framework.throttling import AnonRateThrottle


class PublicContractThrottle(AnonRateThrottle):
    scope = 'public_contracts'


@api_view(['GET'])
@permission_classes([AllowAny])
@throttle_classes([PublicContractThrottle])
def public_contract_view(request, token):
    """
    Public endpoint to view contract details with a signature token.
    No authentication required - uses token for access.
    """
    from .models_contracts import ContractSignatureToken
    from .serializers import PublicContractSerializer

    try:
        # Get signature token
        signature_token = ContractSignatureToken.objects.select_related(
            'contract', 'contract__loan', 'contract__loan__customer'
        ).get(token=token)

        # Check if token is valid
        if not signature_token.is_valid:
            if signature_token.is_expired:
                return Response(
                    {'error': 'Este enlace ha expirado'},
                    status=status.HTTP_410_GONE
                )
            elif signature_token.is_used:
                return Response(
                    {'error': 'Este enlace ya ha sido utilizado'},
                    status=status.HTTP_410_GONE
                )

        contract = signature_token.contract

        if contract.status != 'pending_signature' or contract.is_archived:
            return Response(
                {'error': 'Este contrato ya no está disponible para firma'},
                status=status.HTTP_410_GONE
            )

        # Return contract details with token info
        serializer = PublicContractSerializer(contract)
        return Response({
            'contract': serializer.data,
            'token_permissions': {
                'can_sign_as_customer': signature_token.can_sign_as_customer,
                'can_sign_as_officer': signature_token.can_sign_as_officer,
            },
            'expires_at': signature_token.expires_at,
        })

    except ContractSignatureToken.DoesNotExist:
        return Response(
            {'error': 'Enlace de firma inválido'},
            status=status.HTTP_404_NOT_FOUND
        )


@api_view(['POST'])
@permission_classes([AllowAny])
@throttle_classes([PublicContractThrottle])
def public_contract_sign(request, token):
    """
    Public endpoint to sign a contract with a signature token.
    No authentication required - uses token for authorization.
    """
    import base64
    import uuid
    from django.core.files.base import ContentFile
    from .models_contracts import Contract, ContractSignatureToken

    try:
        # Get signature token (sin bloquear: sólo para el 404 y para saber qué contrato es)
        signature_token = ContractSignatureToken.objects.select_related('contract').get(token=token)

        with transaction.atomic():
            # Orden contrato → token, el mismo que `cancel` (bloquea el contrato y luego
            # actualiza sus tokens): al revés, una firma y una cancelación simultáneas se
            # interbloquearían. Con ambas filas bloqueadas, el mismo enlace no firma dos veces
            # y una cancelación concurrente se ve antes de decidir. Se usa locks.lock_contract y
            # no el envoltorio _lock_contract: si el contrato desapareció, su DoesNotExist cae en
            # el except de abajo con la respuesta uniforme de enlace inválido (no el NotFound
            # detallado del API autenticado).
            contract = lock_contract(signature_token.contract)
            signature_token = ContractSignatureToken.objects.select_for_update(
                of=('self',)
            ).get(pk=signature_token.pk)

            # Check if token is valid
            if not signature_token.is_valid:
                if signature_token.is_expired:
                    return Response(
                        {'error': 'Este enlace ha expirado'},
                        status=status.HTTP_410_GONE
                    )
                elif signature_token.is_used:
                    return Response(
                        {'error': 'Este enlace ya ha sido utilizado'},
                        status=status.HTTP_410_GONE
                    )

            if contract.status != 'pending_signature' or contract.is_archived:
                return Response(
                    {'error': 'Este contrato ya no está disponible para firma'},
                    status=status.HTTP_410_GONE
                )

            # Get signature data
            signature_data = request.data.get('signature_data')

            if not signature_data:
                return Response(
                    {'error': 'Se requiere una firma'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Process signature
            try:
                # Remove data URL prefix if present
                if ',' in signature_data:
                    signature_data = signature_data.split(',')[1]

                signature_binary = base64.b64decode(signature_data)
                signature_file = ContentFile(signature_binary, name=f'signature_{uuid.uuid4()}.png')
            except Exception as e:
                return Response(
                    {'error': f'Error al procesar firma: {str(e)}'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Apply signature based on permissions
            if signature_token.can_sign_as_customer and not contract.customer_signed_at:
                contract.customer_signature = signature_file
                contract.customer_signed_at = timezone.now()
                signature_type = 'customer'
            elif signature_token.can_sign_as_officer and not contract.officer_signed_at:
                contract.officer_signature = signature_file
                contract.officer_signed_at = timezone.now()
                signature_type = 'officer'
            else:
                return Response(
                    {'error': 'No tienes permisos para firmar este contrato o ya ha sido firmado'},
                    status=status.HTTP_403_FORBIDDEN
                )

            # Update contract status
            if contract.status == 'draft':
                contract.status = 'pending_signature'
            elif contract.is_fully_signed:
                contract.status = 'signed'

            contract.save()
            fijar_minimo_del_contrato(contract)

            # Mark token as used (en la misma transacción que la firma)
            signature_token.mark_as_used()

        return Response({
            'message': 'Contrato firmado exitosamente',
            'signed_as': signature_type,
            'contract_status': contract.status,
            'is_fully_signed': contract.is_fully_signed,
        })

    except (ContractSignatureToken.DoesNotExist, Contract.DoesNotExist):
        # El contrato puede desaparecer entre la lectura del token y el bloqueo (el token cae en
        # cascada; lock_contract lanza Contract.DoesNotExist): mismo 404 y mismo cuerpo que un
        # enlace inválido, no un 500 ni un mensaje que delate que el enlace existía.
        return Response(
            {'error': 'Enlace de firma inválido'},
            status=status.HTTP_404_NOT_FOUND
        )


class LoanCalculatorView(APIView):
    """
    POST /api/loans/calculate/

    Calculates an amortization schedule without creating a loan record.
    Supports four amortization methods used in Dominican Republic financieras:

    - saldo_insoluto: Reducing balance. Principal portion is fixed; interest is
      calculated on the outstanding balance each period.
    - french: Equal installments (standard annuity formula). Most common globally.
    - german: Equal principal each period; interest portion declines over time.
    - flat: Interest is computed on the original principal for the full term
      (principal × monthly rate × months) and spread equally across all payments
      (very common for small/short loans in RD).

    The interest_rate is the MONTHLY rate in percentage (e.g. 3.5 = 3.5% per month).
    For non-monthly payment frequencies the monthly rate is converted to a per-period
    rate proportionally:
        weekly   → monthly_rate / 4
        biweekly → monthly_rate / 2
        daily    → monthly_rate / 30
    """

    permission_classes = [IsAuthenticated, CanManageLoans]
    permission_codes = {'POST': 'loans.calculator'}

    # Date increment per payment_frequency. The per-period rate lives in
    # apps.loans.amortization (shared with the loan schedule).
    FREQUENCY_CONFIG = {
        'daily':    {'delta': {'days': 1}},
        'weekly':   {'delta': {'weeks': 1}},
        'biweekly': {'delta': {'weeks': 2}},
        'monthly':  {'delta': {'months': 1}},
    }

    def post(self, request, *args, **kwargs):
        serializer = LoanCalculatorInputSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        data = serializer.validated_data
        result = self._calculate(data)
        return Response(result, status=status.HTTP_200_OK)

    def _calculate(self, data):
        from dateutil.relativedelta import relativedelta
        from .amortization import build_installments

        principal = Decimal(str(data['principal_amount']))
        num_payments = int(data['term'])
        frequency = data['payment_frequency']
        legal_fees = Decimal(str(data.get('legal_fees') or 0))
        legal_fees_condition = data.get('legal_fees_condition', 'deducted')
        start_date = data['start_date']
        date_delta = self.FREQUENCY_CONFIG[frequency]['delta']

        # Legal fees: financed → added to principal; deducted → subtracted from disbursement
        if legal_fees_condition == 'financed':
            loan_principal = principal + legal_fees
            total_disbursed = principal
        else:
            loan_principal = principal
            total_disbursed = principal - legal_fees

        rows, payment_amount, total_interest = build_installments(
            loan_principal, data['interest_rate'], num_payments, frequency, data['amortization_method'],
        )

        schedule = [
            {
                'installment_number': i,
                'due_date': (start_date + relativedelta(**date_delta) * i).isoformat(),
                **row,
            }
            for i, row in enumerate(rows, start=1)
        ]
        total_loan = loan_principal + total_interest

        return {
            'payment_amount': round(payment_amount, 2),
            'total_loan': round(total_loan, 2),
            'total_interest': round(total_interest, 2),
            'total_disbursed': round(total_disbursed, 2),
            'schedule': schedule,
        }


class LoanCalculatorPdfView(LoanCalculatorView):
    """
    POST /api/loans/calculate/pdf/

    Mismo cuerpo, la misma validación y el mismo cálculo que `/calculate/`; devuelve la
    «Simulación de préstamo» en PDF (`apps.loans.printing.simulation`). No guarda nada.
    """

    def post(self, request, *args, **kwargs):
        from .printing.simulation import render_simulation

        serializer = LoanCalculatorInputSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        data = serializer.validated_data
        pdf_data = render_simulation(data, self._calculate(data))
        filename = f"simulacion-{data['principal_amount']:.2f}-{data['start_date'].isoformat()}.pdf"
        response = HttpResponse(pdf_data, content_type='application/pdf')
        response['Content-Disposition'] = f'attachment; filename="{filename}"'
        return response


class GuarantorViewSet(_PendingLoanRowMixin, viewsets.ModelViewSet):
    """
    ViewSet for managing loan guarantors (garantes/fiadores)
    """
    queryset = Guarantor.objects.select_related('loan', 'loan__customer').all()
    permission_classes = [IsAuthenticated, CanManageLoans]
    permission_codes = {
        'list': 'loans.view',
        'retrieve': 'loans.view',
        'create': 'loans.edit',
        'update': 'loans.edit',
        'partial_update': 'loans.edit',
        'destroy': 'loans.edit',
    }
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['loan', 'status', 'relationship', 'id_type']
    search_fields = ['first_name', 'last_name', 'id_number', 'phone', 'email']
    ordering_fields = ['created_at', 'last_name']
    ordering = ['-created_at']

    def get_serializer_class(self):
        if self.action == 'list':
            return GuarantorListSerializer
        return GuarantorSerializer

    write_message = 'Los garantes sólo se modifican mientras el préstamo está pendiente.'
    delete_message = 'Los garantes sólo se eliminan mientras el préstamo está pendiente.'

    def _update_kwargs(self):
        return {'updated_by': self.request.user}


# === Multi-Contact ViewSets ===

from .models_contacts import CustomerPhone, CustomerEmail
from .serializers import CustomerPhoneSerializer, CustomerEmailSerializer


class CustomerPhoneViewSet(viewsets.ModelViewSet):
    """CRUD for customer phone numbers."""
    queryset = CustomerPhone.objects.all()
    serializer_class = CustomerPhoneSerializer
    permission_classes = [IsAuthenticated, CanManageCollections]
    permission_codes = {
        'list': 'collections.view',
        'retrieve': 'collections.view',
        'create': 'collections.contacts',
        'update': 'collections.contacts',
        'partial_update': 'collections.contacts',
        'destroy': 'collections.contacts',
    }
    filterset_fields = ['customer', 'phone_type', 'is_primary']


class CustomerEmailViewSet(viewsets.ModelViewSet):
    """CRUD for customer email addresses."""
    queryset = CustomerEmail.objects.all()
    serializer_class = CustomerEmailSerializer
    permission_classes = [IsAuthenticated, CanManageCollections]
    permission_codes = {
        'list': 'collections.view',
        'retrieve': 'collections.view',
        'create': 'collections.contacts',
        'update': 'collections.contacts',
        'partial_update': 'collections.contacts',
        'destroy': 'collections.contacts',
    }
    filterset_fields = ['customer', 'email_type', 'is_primary']


# === Referencias del cliente ===

from .models_references import CustomerReference
from .serializers import CustomerReferenceSerializer


class CustomerReferenceViewSet(viewsets.ModelViewSet):
    """CRUD de referencias personales/laborales/comerciales del cliente."""
    queryset = CustomerReference.objects.all()
    serializer_class = CustomerReferenceSerializer
    permission_classes = [IsAuthenticated, CanManageCollections]
    permission_codes = {
        'list': 'collections.view',
        'retrieve': 'collections.view',
        'create': 'collections.contacts',
        'update': 'collections.contacts',
        'partial_update': 'collections.contacts',
        'destroy': 'collections.contacts',
    }
    filterset_fields = ['customer', 'relationship']
