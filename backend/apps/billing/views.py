"""
API ViewSets for the Billing app.
"""
import logging
from datetime import timedelta

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated

from .permissions import CanManageBilling

from .models import (
    DigitalCertificate, FiscalSequence, Invoice, InvoiceItem, ECFSubmission
)
from .serializers import (
    DigitalCertificateSerializer, DigitalCertificateUploadSerializer,
    FiscalSequenceSerializer,
    InvoiceListSerializer, InvoiceDetailSerializer, InvoiceCreateSerializer,
    ECFSubmissionSerializer, ECFProviderConfigSerializer,
    pendiente_de_cobro, pendiente_de_factura,
)
from .services import conciliacion
from .services.cobro_ecf import (
    MOTIVOS, CancelacionNoAplica, ReemisionNoAplica, SinReemision, agendar_envio, cancelar_en_cola,
    encolar_comprobante_de_cobro, motivo_sin_comprobante, reemitir,
)
from .services.cola_ecf import (
    ERROR_INESPERADO, INTENTOS_AVISO, bloquear_factura, cerrar_envio_correcto, fijar_intento, registrar_error_envio,
    registrar_fallo, revisar_original,
)
from .services.ecf_generator import ECFGenerator
from .services.ecf_signer import ECFSigner, ECFSignerError
from .services.dgii_client import DGIIClient, DGIIClientError
from .services.ecf_provider import (
    ECFInvoiceStateError, ECFProviderError, current_tenant, get_ecf_provider, tenant_provider_key,
)
from .services.nexconnect.provider import PROVIDER_KEY as NEXCONNECT, nexconnect_invoice_id

logger = logging.getLogger(__name__)

COLA_ATRASADA = timedelta(minutes=30)
REVERSO_ESPERANDO = timedelta(hours=24)

DRAFT_ONLY_ERROR = 'Solo facturas en borrador pueden modificarse'


def tenant_dgii_environment():
    """Ambiente DGII del tenant; nunca se toma del request."""
    return getattr(current_tenant(), 'dgii_environment', None) or 'testecf'


def usable_certificates():
    """Certificados con los que se puede firmar: activos y no vencidos."""
    return DigitalCertificate.objects.filter(is_active=True).filter(
        Q(valid_until__isnull=True) | Q(valid_until__gt=timezone.now())
    )


def provider_error_status(error: ECFProviderError) -> int:
    """502 si NexConnect no respondió o falló (5xx); 400 para lo demás."""
    from .services.nexconnect.client import NexConnectError
    cause = error.__cause__
    if isinstance(cause, NexConnectError) and (cause.status_code is None or cause.status_code >= 500):
        return status.HTTP_502_BAD_GATEWAY
    return status.HTTP_400_BAD_REQUEST


NEXCONNECT_DIRECT_FLOW_ERROR = (
    'Este tenant emite sus e-CF vía NexConnect: use "Emitir vía NexConnect" '
    '(POST /api/billing/invoices/{id}/emit/). NexConnect asigna el e-NCF, firma y envía a la DGII.'
)


class DigitalCertificateViewSet(viewsets.ModelViewSet):
    """CRUD para certificados digitales."""
    queryset = DigitalCertificate.objects.all()
    permission_classes = [IsAuthenticated, CanManageBilling]
    permission_codes = {
        'list': 'billing.view',
        'retrieve': 'billing.view',
        'create': 'billing.sign',
        'update': 'billing.sign',
        'partial_update': 'billing.sign',
        'destroy': 'billing.sign',
    }

    def get_serializer_class(self):
        if self.action in ('create', 'update', 'partial_update'):
            return DigitalCertificateUploadSerializer
        return DigitalCertificateSerializer


class FiscalSequenceViewSet(viewsets.ModelViewSet):
    """CRUD para secuencias fiscales e-NCF."""
    queryset = FiscalSequence.objects.all()
    serializer_class = FiscalSequenceSerializer
    permission_classes = [IsAuthenticated, CanManageBilling]
    permission_codes = {
        'list': 'billing.view',
        'retrieve': 'billing.view',
        'create': 'billing.create',
        'update': 'billing.create',
        'partial_update': 'billing.create',
        'destroy': 'billing.create',
    }


class InvoiceViewSet(viewsets.ModelViewSet):
    """
    CRUD de facturas electrónicas con acciones para:
    - Flujo directo (certificado propio): generar XML, firmar, enviar a DGII,
      consultar estado en DGII.
    - Flujo NexConnect (``tenant.ecf_provider == 'nexconnect'``): emitir y
      actualizar estado. El flujo directo queda bloqueado para esos tenants.
    """
    queryset = Invoice.objects.select_related('payment')
    filterset_fields = ['origin', 'status', 'ecf_type', 'loan']
    permission_classes = [IsAuthenticated, CanManageBilling]
    permission_codes = {
        'list': 'billing.view',
        'retrieve': 'billing.view',
        'create': 'billing.create',
        'update': 'billing.create',
        'partial_update': 'billing.create',
        'destroy': 'billing.create',
        'generate_ecf': 'billing.create',
        'sign_ecf': 'billing.sign',
        'submit_to_dgii': 'billing.submit',
        'check_dgii_status': 'billing.submit',
        'emit': 'billing.submit',
        'refresh_status': 'billing.submit',
        'submissions': 'billing.view',
        'xml': 'billing.view',
        'pendientes': 'billing.view',
        'contador_pendientes': 'billing.view',
        'reintentar': 'billing.submit',
        'reemitir': 'billing.submit',
        'cancelar': 'billing.submit',
        'generar_de_cobro': 'billing.create',
    }

    def _refuse_direct_flow(self):
        """Respuesta 400 si el tenant emite vía NexConnect; None si puede usar el flujo directo."""
        if tenant_provider_key(current_tenant()) == NEXCONNECT:
            return Response(
                {'error': NEXCONNECT_DIRECT_FLOW_ERROR, 'code': 'provider_nexconnect'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return None

    def get_serializer_class(self):
        if self.action == 'create':
            return InvoiceCreateSerializer
        if self.action == 'list':
            return InvoiceListSerializer
        return InvoiceDetailSerializer

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def perform_update(self, serializer):
        if serializer.instance.status != 'draft':
            raise ValidationError(DRAFT_ONLY_ERROR)
        serializer.save()

    def perform_destroy(self, instance):
        if instance.status != 'draft':
            raise ValidationError(DRAFT_ONLY_ERROR)
        instance.delete()

    @action(detail=True, methods=['post'], url_path='generate-ecf')
    def generate_ecf(self, request, pk=None):
        """
        Genera el XML del e-CF para una factura.
        Asigna e-NCF de la secuencia activa.
        """
        refused = self._refuse_direct_flow()
        if refused:
            return refused

        invoice = self.get_object()

        if invoice.status not in ('draft',):
            return Response(
                {'error': 'Solo se puede generar XML para facturas en borrador'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Obtener secuencia fiscal activa para el tipo
        try:
            sequence = FiscalSequence.objects.filter(
                ecf_type=invoice.ecf_type,
                is_active=True,
            ).first()

            if not sequence:
                return Response(
                    {'error': f'No hay secuencia fiscal activa para tipo {invoice.ecf_type}'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            # Atómico: si el XML falla, el e-NCF asignado no se pierde.
            with transaction.atomic():
                encf = sequence.get_next_encf()
                if not encf:
                    return Response(
                        {'error': 'Secuencia fiscal agotada'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                # Asignar datos del tenant como emisor
                from django.db import connection
                from apps.tenants.models import Tenant
                tenant = Tenant.objects.get(schema_name=connection.schema_name)

                invoice.encf_number = encf
                invoice.fiscal_sequence = sequence
                invoice.emisor_rnc = tenant.tax_id or ''
                invoice.emisor_razon_social = tenant.business_name or tenant.name

                # Los totales salen de las líneas, no de lo que se haya guardado antes.
                invoice.recalculate_totals()

                # Generar XML
                generator = ECFGenerator(invoice)
                invoice.xml_content = generator.generate()
                invoice.status = 'generated'
                invoice.save()

            return Response(
                InvoiceDetailSerializer(invoice).data,
                status=status.HTTP_200_OK
            )
        except Exception as e:
            logger.error(f'Error generando e-CF: {e}')
            return Response(
                {'error': f'Error generando e-CF: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

    @action(detail=True, methods=['post'], url_path='sign')
    def sign_ecf(self, request, pk=None):
        """Firma digitalmente el XML del e-CF."""
        refused = self._refuse_direct_flow()
        if refused:
            return refused

        invoice = self.get_object()

        if invoice.status != 'generated':
            return Response(
                {'error': 'Solo se puede firmar una factura con XML generado'},
                status=status.HTTP_400_BAD_REQUEST
            )

        certificate_id = request.data.get('certificate_id')
        if not certificate_id:
            # Usar certificado activo y vigente por defecto
            cert = usable_certificates().first()
            if not cert:
                return Response(
                    {'error': 'No hay certificado digital activo y vigente disponible'},
                    status=status.HTTP_400_BAD_REQUEST
                )
        else:
            try:
                cert = usable_certificates().filter(id=certificate_id).first()
            except DjangoValidationError:  # id que no es un UUID
                cert = None
            if not cert:
                return Response(
                    {'error': 'El certificado indicado no existe, no está activo o está vencido'},
                    status=status.HTTP_400_BAD_REQUEST
                )

        try:
            signer = ECFSigner(
                certificate_path=cert.certificate_file.path if cert.certificate_file else None,
                certificate_password=cert.certificate_password
            )
            invoice.signed_xml = signer.sign_xml(invoice.xml_content)
            invoice.certificate = cert
            invoice.status = 'signed'
            invoice.save()

            return Response(
                InvoiceDetailSerializer(invoice).data,
                status=status.HTTP_200_OK
            )
        except ECFSignerError as e:
            return Response(
                {'error': f'Error firmando e-CF: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

    @action(detail=True, methods=['post'], url_path='submit-dgii')
    def submit_to_dgii(self, request, pk=None):
        """Envía el e-CF firmado a la DGII."""
        refused = self._refuse_direct_flow()
        if refused:
            return refused

        invoice = self.get_object()

        if invoice.status != 'signed':
            return Response(
                {'error': 'Solo se puede enviar una factura firmada'},
                status=status.HTTP_400_BAD_REQUEST
            )

        cert = invoice.certificate
        if not cert:
            return Response(
                {'error': 'No hay certificado asociado'},
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            client = DGIIClient(
                environment=tenant_dgii_environment(),
                certificate_path=cert.certificate_file.path if cert.certificate_file else None,
                certificate_password=cert.certificate_password
            )
            result = client.submit_ecf(invoice)

            return Response(
                {
                    'message': 'e-CF enviado a DGII exitosamente',
                    'trackid': invoice.dgii_trackid,
                    'invoice': InvoiceDetailSerializer(invoice).data,
                },
                status=status.HTTP_200_OK
            )
        except DGIIClientError as e:
            return Response(
                {'error': f'Error enviando a DGII: {str(e)}'},
                status=status.HTTP_502_BAD_GATEWAY
            )

    @action(detail=True, methods=['get'], url_path='dgii-status')
    def check_dgii_status(self, request, pk=None):
        """Consulta el estado de un e-CF en la DGII."""
        invoice = self.get_object()

        if nexconnect_invoice_id(invoice):
            return Response(
                {'error': 'Esta factura se emitió vía NexConnect: use "Actualizar estado" '
                          '(POST /api/billing/invoices/{id}/refresh-status/).',
                 'code': 'provider_nexconnect'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not invoice.dgii_trackid:
            return Response(
                {'error': 'Esta factura no ha sido enviada a la DGII'},
                status=status.HTTP_400_BAD_REQUEST
            )

        cert = invoice.certificate
        try:
            client = DGIIClient(
                environment=tenant_dgii_environment(),
                certificate_path=cert.certificate_file.path if cert and cert.certificate_file else None,
                certificate_password=cert.certificate_password if cert else None,
            )
            result = client.query_result(invoice)
            invoice.refresh_from_db()

            return Response(
                {
                    'dgii_status': invoice.dgii_status,
                    'dgii_response': invoice.dgii_response,
                    'invoice': InvoiceDetailSerializer(invoice).data,
                },
                status=status.HTTP_200_OK
            )
        except DGIIClientError as e:
            return Response(
                {'error': f'Error consultando DGII: {str(e)}'},
                status=status.HTTP_502_BAD_GATEWAY
            )

    @action(detail=True, methods=['post'])
    def emit(self, request, pk=None):
        """
        Emite la factura vía NexConnect (un solo paso): NexConnect asigna el
        e-NCF, firma y envía a la DGII en segundo plano. El estado final llega
        por webhook o con ``refresh-status``.
        """
        invoice = self.get_object()
        tenant = current_tenant()
        if tenant_provider_key(tenant) != NEXCONNECT:
            return Response(
                {'error': 'La emisión en un paso es solo para tenants con NexConnect; '
                          'use el flujo Generar XML → Firmar → Enviar a DGII.',
                 'code': 'provider_not_nexconnect'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        era_cola = invoice.status == 'queued'
        if era_cola and invoice.origin == 'reverso':
            # Como en la cola: la nota de reverso sólo sale cuando su original ya puede acreditarse.
            espera = revisar_original(invoice.pk, timezone.now(), forzar=True)
            if espera == 'reintento':
                return Response({'error': 'El comprobante original aún no tiene respuesta de la DGII; la nota de '
                                          'crédito sale sola cuando la tenga.'},
                                status=status.HTTP_400_BAD_REQUEST)
            if espera == 'omitido':
                return Response({'error': 'El comprobante original ya está rechazado o anulado: la nota de crédito '
                                          'se canceló.'},
                                status=status.HTTP_400_BAD_REQUEST)
        if era_cola:
            # Fija issue_date y cuenta el intento antes de enviar: un reintento posterior de la cola
            # manda el mismo cuerpo bajo la misma Idempotency-Key.
            fijar_intento(invoice.pk, tenant, forzar=True)
        # Mismo candado que la cola: el proveedor se llama a lo sumo una vez por factura.
        try:
            with bloquear_factura(invoice) as invoice:
                en_cola = invoice.status == 'queued'
                result = get_ecf_provider(tenant).submit_invoice(invoice)
                if en_cola:
                    cerrar_envio_correcto(invoice)
        except ECFProviderError as e:
            if era_cola:
                registrar_error_envio(invoice.pk, e, timezone.now())
            return Response({'error': str(e)}, status=provider_error_status(e))
        except Exception as e:
            if not era_cola:
                raise
            logger.exception('Error inesperado en la emisión manual del e-CF en cola %s', invoice.pk)
            registrar_fallo(invoice.pk, ERROR_INESPERADO, timezone.now())  # el detalle va en el log de arriba
            return Response({'error': 'Error inesperado al emitir; el comprobante sigue en cola y se reintentará.'},
                            status=status.HTTP_502_BAD_GATEWAY)

        return Response({
            'message': result.get('message'),
            'status': result.get('status'),
            'ncf': result.get('ncf'),
            'invoice': InvoiceDetailSerializer(invoice, context={'tenant': tenant}).data,
        })

    # --- Pendientes de e-CF por cobro ---------------------------------------------------------------

    def _pendientes(self):
        """(por_emitir, con_problemas, sin_comprobante) del tenant actual; orden estable."""
        base = Invoice.objects.select_related('payment', 'loan', 'customer')
        ahora = timezone.now()
        en_cola = Q(status='queued')
        # Una cola que no avanza también es un problema: muchos intentos, sin próximo intento, un envío vencido
        # hace más de 30 minutos (el barrido corre cada 5) o una nota de reverso que lleva más de un día esperando.
        atascado = (
            Q(emit_attempts__gte=INTENTOS_AVISO)
            | Q(next_attempt_at__isnull=True)  # sin próximo intento (p. ej. conflicto de idempotencia, 409)
            | Q(next_attempt_at__lt=ahora - COLA_ATRASADA)
            | Q(origin='reverso', created_at__lt=ahora - REVERSO_ESPERANDO)
        )
        por_emitir = base.filter(en_cola & ~atascado).order_by('next_attempt_at', 'created_at', 'id')
        con_problemas = base.filter(
            Q(status='rejected', origin__in=('cobro', 'reverso')) | (en_cola & atascado)
        ).order_by('created_at', 'id')
        sin_comprobante = conciliacion.cobros_sin_comprobante(current_tenant())
        return por_emitir, con_problemas, sin_comprobante

    @action(detail=False, methods=['get'], url_path='pendientes')
    def pendientes(self, request):
        """Comprobantes de cobro por emitir, con problemas, y cobros sin comprobante.

        `total` es lo que pide atención (con problemas + sin comprobante), igual que el contador del menú.
        """
        por_emitir, con_problemas, sin_comprobante = self._pendientes()
        con_problemas = [pendiente_de_factura(i) for i in con_problemas]
        sin_comprobante = [pendiente_de_cobro(p) for p in sin_comprobante]
        return Response({
            'por_emitir': [pendiente_de_factura(i) for i in por_emitir],
            'con_problemas': con_problemas,
            'sin_comprobante': sin_comprobante,
            'total': len(con_problemas) + len(sin_comprobante),
        })

    @action(detail=False, methods=['get'], url_path='pendientes/contador')
    def contador_pendientes(self, request):
        """Contador del menú: comprobantes con problemas + cobros sin comprobante."""
        _, con_problemas, sin_comprobante = self._pendientes()
        return Response({'total': con_problemas.count() + sin_comprobante.count()})

    @action(detail=True, methods=['post'])
    def reintentar(self, request, pk=None):
        """Adelanta el envío de un comprobante en cola: el próximo intento es ya (no cuenta como intento)."""
        invoice = self.get_object()
        tenant = current_tenant()
        with bloquear_factura(invoice) as invoice:
            if invoice.status != 'queued':
                return Response({'error': 'Solo se puede reintentar un comprobante en cola.'},
                                status=status.HTTP_400_BAD_REQUEST)
            invoice.next_attempt_at = timezone.now()
            invoice.save(update_fields=['next_attempt_at', 'updated_at'])
            agendar_envio(invoice, tenant)
        return Response(pendiente_de_factura(Invoice.objects.select_related('payment', 'loan', 'customer')
                                             .get(pk=invoice.pk)))

    @action(detail=True, methods=['post'])
    def reemitir(self, request, pk=None):
        """Reemite un comprobante de cobro rechazado: cancela el rechazado y encola uno nuevo con datos frescos."""
        invoice = self.get_object()
        try:
            nuevo = reemitir(invoice, current_tenant())
        except ReemisionNoAplica as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        if isinstance(nuevo, SinReemision):
            # 200 (no 201): no se creó nada; el rechazado quedó cancelado y `message` explica por qué.
            return Response({**pendiente_de_factura(nuevo.invoice), 'message': nuevo.mensaje})
        return Response(pendiente_de_factura(nuevo), status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def cancelar(self, request, pk=None):
        """Saca de la cola un comprobante que no avanza. Con intentos hechos (o una nota de reverso) pide
        `confirmar: true` y `motivo`; 409 si se está enviando en este momento."""
        invoice = self.get_object()
        try:
            cancelado = cancelar_en_cola(
                invoice, str(request.data.get('motivo') or ''),
                confirmar=request.data.get('confirmar') is True, usuario=request.user,
            )
        except CancelacionNoAplica as e:
            codigo = status.HTTP_409_CONFLICT if e.code == 'envio_en_curso' else status.HTTP_400_BAD_REQUEST
            return Response({'error': str(e), 'code': e.code}, status=codigo)
        return Response(pendiente_de_factura(Invoice.objects.select_related('payment', 'loan', 'customer')
                                             .get(pk=cancelado.pk)))

    @action(detail=False, methods=['post'], url_path='generar-de-cobro')
    def generar_de_cobro(self, request):
        """Genera el comprobante que faltaba de un cobro (salta solo la regla de `ecf_auto_desde`)."""
        from apps.loans.models import LoanPayment

        tenant = current_tenant()
        try:
            payment = LoanPayment.objects.filter(pk=request.data.get('payment')).first()
        except (DjangoValidationError, ValueError, TypeError):  # id que no es un UUID
            payment = None
        if payment is None:
            return Response({'error': 'El cobro indicado no existe.'}, status=status.HTTP_404_NOT_FOUND)

        motivo = motivo_sin_comprobante(payment, tenant, ignorar_desde=True)
        if motivo is not None:
            return Response({'error': MOTIVOS[motivo], 'code': motivo}, status=status.HTTP_400_BAD_REQUEST)
        inicio = timezone.now()
        try:
            with transaction.atomic():  # savepoint: una carrera con otra petición no deja la transacción rota
                invoice = encolar_comprobante_de_cobro(payment, tenant, ignorar_desde=True)
        except IntegrityError:  # otra petición creó el comprobante vivo del cobro en paralelo
            invoice = Invoice.objects.filter(payment=payment, origin='cobro').exclude(status='cancelled').first()
            inicio = None
        if invoice is None:
            return Response({'error': 'El cobro ya no genera comprobante.', 'code': 'no_genera'},
                            status=status.HTTP_400_BAD_REQUEST)
        nuevo = inicio is not None and invoice.created_at >= inicio
        return Response(pendiente_de_factura(invoice),
                        status=status.HTTP_201_CREATED if nuevo else status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='refresh-status')
    def refresh_status(self, request, pk=None):
        """Consulta a NexConnect el estado de una factura emitida por NexConnect."""
        invoice = self.get_object()
        tenant = current_tenant()
        if not nexconnect_invoice_id(invoice):
            return Response(
                {'error': 'La factura no ha sido emitida vía NexConnect'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            result = get_ecf_provider(tenant).query_status(invoice)
        except ECFProviderError as e:
            return Response({'error': str(e)}, status=provider_error_status(e))

        return Response({
            'status': result.get('status'),
            'is_final': result.get('is_final'),
            'invoice': InvoiceDetailSerializer(invoice, context={'tenant': tenant}).data,
        })

    @action(detail=True, methods=['get'])
    def submissions(self, request, pk=None):
        """Lista el historial de envíos a DGII de una factura."""
        invoice = self.get_object()
        submissions = invoice.submissions.all()
        serializer = ECFSubmissionSerializer(submissions, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['get'])
    def xml(self, request, pk=None):
        """Descarga el XML firmado del comprobante (`<e-NCF>.xml`); 404 si aún no lo tiene."""
        invoice = self.get_object()
        if not invoice.signed_xml:
            return Response({'error': 'El comprobante aún no tiene XML firmado.'}, status=status.HTTP_404_NOT_FOUND)
        nombre = (invoice.encf_number or str(invoice.id)).replace('"', '')
        respuesta = HttpResponse(invoice.signed_xml, content_type='application/xml')
        respuesta['Content-Disposition'] = f'attachment; filename="{nombre}.xml"'
        return respuesta


class ECFSubmissionViewSet(viewsets.ReadOnlyModelViewSet):
    """Historial de envíos a DGII (solo lectura)."""
    queryset = ECFSubmission.objects.all()
    serializer_class = ECFSubmissionSerializer
    permission_classes = [IsAuthenticated, CanManageBilling]
    permission_codes = {
        'list': 'billing.view',
        'retrieve': 'billing.view',
    }


class ECFProviderViewSet(viewsets.ViewSet):
    """
    Endpoints para gestión del proveedor e-CF configurado.
    """
    permission_classes = [IsAuthenticated, CanManageBilling]
    permission_codes = {
        # Una acción, dos códigos: leer billing.view; escribir sólo billing.config (sin exigir view).
        'config': {'GET': 'billing.view', 'PATCH': 'billing.config'},
        'provider_status': 'billing.view',
        'submit_invoice': 'billing.submit',
        'query_invoice': 'billing.submit',
        'cancel_invoice': 'billing.submit',
    }

    @action(detail=False, methods=['get', 'patch'], url_path='config')
    def config(self, request):
        """
        GET: proveedor, ambiente y si hay API key (la key nunca se devuelve).
        PATCH: ``ecf_provider``, ``dgii_environment``, ``api_key`` (solo escritura,
        se guarda cifrada) o ``clear_api_key``. Solo dueño/admin del tenant.
        """
        tenant = current_tenant()
        if tenant is None:
            return Response({'error': 'No se pudo determinar el tenant'},
                            status=status.HTTP_400_BAD_REQUEST)

        if request.method == 'GET':
            return Response(ECFProviderConfigSerializer(tenant).data)

        serializer = ECFProviderConfigSerializer(tenant, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='status')
    def provider_status(self, request):
        """Prueba la conexión con el proveedor e-CF del tenant."""
        import time
        try:
            provider = get_ecf_provider(current_tenant())
            started = time.monotonic()
            result = provider.test_connection()
            latency_ms = int((time.monotonic() - started) * 1000)
            ultima = (Invoice.objects.exclude(encf_number__isnull=True).exclude(encf_number='')
                      .order_by('-created_at').only('encf_number', 'created_at').first())
            return Response({
                **result,
                'latency_ms': latency_ms,
                'checked_at': timezone.now().isoformat(),
                'ultimo_ecf': {'encf': ultima.encf_number, 'fecha': ultima.created_at.isoformat()}
                if ultima else None,
            })
        except ECFProviderError as e:
            return Response({
                'status': 'not_configured',
                'error': str(e),
            }, status=status.HTTP_200_OK)

    @action(detail=False, methods=['post'], url_path='submit')
    def submit_invoice(self, request):
        """Submit an invoice via the configured provider."""
        from .services.ecf_provider import get_ecf_provider, ECFProviderError
        from .models import Invoice

        invoice_id = request.data.get('invoice_id')
        if not invoice_id:
            return Response({'error': 'invoice_id requerido'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            invoice = Invoice.objects.get(id=invoice_id)
        except Invoice.DoesNotExist:
            return Response({'error': 'Factura no encontrada'}, status=status.HTTP_404_NOT_FOUND)
        if invoice.status == 'queued':
            # Sin el candado ni el intento fijado de la cola, un reintento podría mandar otro cuerpo.
            return Response({'error': 'El comprobante está en la cola de emisión: use Emitir o Reintentar.'},
                            status=status.HTTP_400_BAD_REQUEST)

        try:
            provider = get_ecf_provider()
            result = provider.submit_invoice(invoice)
            return Response(result)
        except ECFInvoiceStateError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        except ECFProviderError as e:
            return Response({'error': str(e)}, status=status.HTTP_502_BAD_GATEWAY)

    @action(detail=False, methods=['post'], url_path='query')
    def query_invoice(self, request):
        """Query status of a submitted invoice."""
        from .services.ecf_provider import get_ecf_provider, ECFProviderError
        from .models import Invoice

        invoice_id = request.data.get('invoice_id')
        if not invoice_id:
            return Response({'error': 'invoice_id requerido'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            invoice = Invoice.objects.get(id=invoice_id)
        except Invoice.DoesNotExist:
            return Response({'error': 'Factura no encontrada'}, status=status.HTTP_404_NOT_FOUND)

        try:
            provider = get_ecf_provider()
            result = provider.query_status(invoice)
            return Response(result)
        except ECFProviderError as e:
            return Response({'error': str(e)}, status=status.HTTP_502_BAD_GATEWAY)


    @action(detail=False, methods=['post'], url_path='cancel')
    def cancel_invoice(self, request):
        """Anula un e-CF vía el proveedor (NexConnect: emite una Nota de Crédito E34)."""
        from .services.ecf_provider import get_ecf_provider, ECFProviderError
        from .models import Invoice

        invoice_id = request.data.get('invoice_id')
        reason = (request.data.get('reason') or '').strip()
        if not invoice_id:
            return Response({'error': 'invoice_id requerido'}, status=status.HTTP_400_BAD_REQUEST)
        if not reason:
            return Response({'error': 'reason requerido'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            invoice = Invoice.objects.get(id=invoice_id)
        except Invoice.DoesNotExist:
            return Response({'error': 'Factura no encontrada'}, status=status.HTTP_404_NOT_FOUND)

        try:
            provider = get_ecf_provider()
            result = provider.cancel_invoice(invoice, reason)
            return Response(result)
        except ECFProviderError as e:
            # 400 para reglas de negocio (no aceptada, ya anulada…); 502 si NexConnect no respondió.
            return Response({'error': str(e)}, status=provider_error_status(e))


class DGIIReportViewSet(viewsets.ViewSet):
    """
    Endpoints para generar reportes DGII 606 y 607.
    
    Usage:
        GET /api/billing/dgii-reports/607/?year=2026&month=3  → summary JSON
        GET /api/billing/dgii-reports/607/csv/?year=2026&month=3  → CSV download
        GET /api/billing/dgii-reports/606/?year=2026&month=3  → summary JSON
        GET /api/billing/dgii-reports/606/csv/?year=2026&month=3  → CSV download
    """
    permission_classes = [IsAuthenticated, CanManageBilling]
    permission_codes = {
        'report_607_summary': 'billing.reports',
        'report_607_csv': 'billing.reports',
        'report_606_summary': 'billing.reports',
        'report_606_csv': 'billing.reports',
    }

    def _parse_period(self, request):
        """Extract year and month from query params"""
        now = timezone.now()
        try:
            year = int(request.query_params.get('year', now.year))
            month = int(request.query_params.get('month', now.month))
        except (ValueError, TypeError):
            return None, None, Response(
                {'error': 'Parámetros year/month inválidos'},
                status=status.HTTP_400_BAD_REQUEST
            )
        if month < 1 or month > 12:
            return None, None, Response(
                {'error': 'Mes debe estar entre 1 y 12'},
                status=status.HTTP_400_BAD_REQUEST
            )
        return year, month, None

    @action(detail=False, methods=['get'], url_path='607')
    def report_607_summary(self, request):
        """Resumen del reporte 607 (ventas/ingresos) para el período"""
        from .reports_dgii import DGIIReport607

        year, month, err = self._parse_period(request)
        if err:
            return err

        report = DGIIReport607(year, month)
        summary = report.get_summary()
        data = report.generate_data()

        # Add row details (without internal _ fields)
        detail_rows = []
        for row in data:
            detail_rows.append({
                'cliente': row['_customer_name'],
                'rnc_cedula': row['rnc_cedula'],
                'prestamo': row['_loan_number'],
                'pago': row['_payment_number'],
                'fecha': row['fecha_comprobante'],
                'monto': row['monto_facturado'],
                'interes': row['_interest_paid'],
                'capital': row['_principal_paid'],
                'mora': row['_late_fee_paid'],
                'metodo_efectivo': row['efectivo'],
                'metodo_cheque': row['cheque_transferencia'],
                'metodo_tarjeta': row['tarjeta'],
            })

        return Response({
            'tipo': '607',
            'descripcion': 'Ventas de Bienes y Servicios',
            'resumen': summary,
            'detalle': detail_rows,
            # Pagos del período en otra moneda: fuera del 607 hasta convertirlos a DOP.
            'excluidos_otra_moneda': report.excluidos_otra_moneda(),
        })

    @action(detail=False, methods=['get'], url_path='607/csv')
    def report_607_csv(self, request):
        """Descargar reporte 607 en formato CSV (compatible DGII)"""
        from .reports_dgii import DGIIReport607
        from django.http import HttpResponse

        year, month, err = self._parse_period(request)
        if err:
            return err

        report = DGIIReport607(year, month)
        csv_content = report.generate_csv()

        response = HttpResponse(csv_content, content_type='text/csv')
        response['Content-Disposition'] = f'attachment; filename="607-{year}{month:02d}.csv"'
        return response

    @action(detail=False, methods=['get'], url_path='606')
    def report_606_summary(self, request):
        """Resumen del reporte 606 (compras/gastos) para el período"""
        from .reports_dgii import DGIIReport606

        year, month, err = self._parse_period(request)
        if err:
            return err

        report = DGIIReport606(year, month)
        summary = report.get_summary()

        return Response({
            'tipo': '606',
            'descripcion': 'Compras de Bienes y Servicios',
            'resumen': summary,
        })

    @action(detail=False, methods=['get'], url_path='606/csv')
    def report_606_csv(self, request):
        """Descargar reporte 606 en formato CSV (template — gastos no implementados)"""
        from .reports_dgii import DGIIReport606
        from django.http import HttpResponse

        year, month, err = self._parse_period(request)
        if err:
            return err

        report = DGIIReport606(year, month)
        csv_content = report.generate_csv()

        response = HttpResponse(csv_content, content_type='text/csv')
        response['Content-Disposition'] = f'attachment; filename="606-{year}{month:02d}.csv"'
        return response
