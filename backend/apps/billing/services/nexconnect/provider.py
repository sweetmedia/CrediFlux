"""
``NexConnectProvider``: estrategia e-CF que emite vía la API de NexConnect.

NexConnect asigna el e-NCF, firma y envía a la DGII; CrediFlux solo manda los
datos de la factura y sigue el estado. El id de la factura en NexConnect se
guarda en ``Invoice.dgii_response['id']`` (junto a ``provider='nexconnect'``).
"""
import re
import base64
import binascii
import logging

from django.db import transaction
from django.utils import timezone

from ...models import ECFSubmission, Invoice, InvoiceItem
from .. import solo_digitos
# Estados emitibles y anulables: los mismos guardas que el resto de proveedores.
from ..consulta_dgii import fecha_firma_del_xml
from ..ecf_provider import CANCELLABLE_STATUSES, EMITTABLE_STATUSES, ECFProvider, ECFProviderError
from . import mapping
from .client import NexConnectClient, NexConnectError
from .credentials import NexConnectCredentialsError, credentials_for_tenant

logger = logging.getLogger(__name__)

PROVIDER_KEY = 'nexconnect'


# Una NC de anulación que terminó así ya no cuenta: se puede intentar otra.
DEAD_NOTE_STATUSES = {'rejected', 'cancelled'}

CREDIT_NOTE_TYPE = '34'


def _xml_firmado(data: dict) -> str | None:
    """El XML firmado que trae la respuesta de NexConnect (base64), o `None`."""
    try:
        return base64.b64decode(data['xml_signed_b64']).decode('utf-8') if data.get('xml_signed_b64') else None
    except (binascii.Error, UnicodeDecodeError):
        return None


def nexconnect_invoice_id(invoice):
    """Id de la factura en NexConnect, o None si nunca se emitió por NexConnect."""
    data = invoice.dgii_response or {}
    if isinstance(data, dict) and data.get('provider') == PROVIDER_KEY:
        return data.get('id')
    return None


class NexConnectProvider(ECFProvider):

    def __init__(self, tenant, client: NexConnectClient = None):
        self.tenant = tenant
        self.environment = getattr(tenant, 'dgii_environment', 'testecf') or 'testecf'
        self._client = client

    @property
    def client(self) -> NexConnectClient:
        if self._client is None:
            try:
                self._client = NexConnectClient(credentials_for_tenant(self.tenant))
            except NexConnectCredentialsError as e:
                raise ECFProviderError(str(e)) from e
        return self._client

    # ------------------------------------------------------------------
    # Registro
    # ------------------------------------------------------------------

    def _log(self, invoice, action, *, status='', body=None, http_status=None, error=''):
        return ECFSubmission.objects.create(
            invoice=invoice,
            action=action,
            environment=self.environment,
            trackid=(body or {}).get('dgii_tracking_id') or '',
            response_status=status,
            response_body=body,
            http_status_code=http_status,
            error_message=error,
        )

    def _apply(self, invoice, data: dict, update_fields: list):
        """Vuelca la respuesta de NexConnect sobre la factura local."""
        nx_status = (data.get('status') or '').lower()
        previous = invoice.dgii_response if isinstance(invoice.dgii_response, dict) else {}
        invoice.dgii_response = {**previous, **mapping.slim_response(data), 'provider': PROVIDER_KEY}
        if not invoice.dgii_response.get('fecha_firma'):
            # La consulta de timbre de la DGII (QR) necesita la fecha de firma del XML.
            fecha_firma = fecha_firma_del_xml(_xml_firmado(data))
            if fecha_firma:
                invoice.dgii_response['fecha_firma'] = fecha_firma
        self._completar_documento(invoice, data, update_fields)
        invoice.dgii_status = nx_status
        invoice.status = mapping.local_status(nx_status, invoice.status)
        invoice.dgii_trackid = data.get('dgii_tracking_id') or invoice.dgii_trackid or ''
        update_fields += ['dgii_response', 'dgii_status', 'status', 'dgii_trackid']
        if invoice.status == 'rejected' and invoice.origin in ('cobro', 'reverso'):
            # El motivo del rechazo queda en `last_error` para mostrarlo en la UI.
            motivo = ': '.join(
                str(p) for p in (data.get('dgii_error_code'), data.get('dgii_error_message')) if p
            )
            invoice.last_error = motivo or 'Rechazado por la DGII'
            update_fields.append('last_error')
        invoice.save(update_fields=update_fields + ['updated_at'])
        if (str(invoice.ecf_type) == CREDIT_NOTE_TYPE and invoice.reference_invoice_id
                and invoice.status in CANCELLABLE_STATUSES):
            self._mark_reference_cancelled(invoice)

    @staticmethod
    def _completar_documento(invoice, data: dict, update_fields: list):
        """Rellena e-NCF, código de seguridad y XML firmado que la factura aún no tenga.

        Normalmente los deja `submit_invoice`; si el POST se cortó y el estado llega antes por el webhook o la
        consulta, salen de aquí. Nunca pisa lo ya guardado.
        """
        if not invoice.encf_number and data.get('ncf'):
            invoice.encf_number = data['ncf']
            update_fields.append('encf_number')
        if not invoice.security_code and data.get('codigo_seguridad'):
            invoice.security_code = str(data['codigo_seguridad'])[:6]
            update_fields.append('security_code')
        if not invoice.signed_xml:
            xml = _xml_firmado(data)
            if xml:
                invoice.signed_xml = xml
                update_fields.append('signed_xml')
        if invoice.dgii_submitted_at is None and data.get('ncf'):
            invoice.dgii_submitted_at = timezone.now()
            update_fields.append('dgii_submitted_at')

    @staticmethod
    def falta_documento(invoice) -> bool:
        """Sin e-NCF (el estado llegó antes que la respuesta del envío): la consulta trae también el documento
        completo, con su código de seguridad y XML firmado."""
        return not invoice.encf_number

    # ------------------------------------------------------------------
    # Notas de crédito (E34)
    # ------------------------------------------------------------------

    @staticmethod
    def _is_cancellation_note(note, reference) -> bool:
        return mapping.credit_note_indicator(
            list(note.items.all()), list(reference.items.all()),
        ) == mapping.INDICADOR_NC_ANULACION

    def _mark_reference_cancelled(self, note):
        """La E34 de anulación quedó aceptada: la original pasa a anulada.

        NexConnect también manda ``invoice.cancelled`` de la original (webhook);
        esto cubre el polling, que no vuelve a consultar facturas ya aceptadas.
        """
        original = note.reference_invoice
        if original is None or original.status == 'cancelled':
            return
        if not self._is_cancellation_note(note, original):
            return
        previous = original.dgii_response if isinstance(original.dgii_response, dict) else {}
        original.dgii_response = {**previous, 'cancelled_by_ncf': note.encf_number}
        original.status = 'cancelled'
        original.dgii_status = 'cancelled'
        original.save(update_fields=['dgii_response', 'dgii_status', 'status', 'updated_at'])
        self._log(original, 'cancel', status='cancelled',
                  body={'nota_credito': note.encf_number, 'nota_credito_id': str(note.id)})

    @classmethod
    def _live_cancellation_note(cls, original):
        """La E34 de anulación de ``original`` que sigue viva, si la hay."""
        candidates = (
            Invoice.objects
            .filter(reference_invoice=original, ecf_type=CREDIT_NOTE_TYPE)
            .exclude(status__in=DEAD_NOTE_STATUSES)
            .order_by('created_at')
        )
        for note in candidates:
            if cls._is_cancellation_note(note, original):
                return note
        return None

    @staticmethod
    def _credit_note_buyer(original):
        """Comprador de la E34: el de la original o, si no tenía, el cliente.

        NexConnect exige comprador en toda E34. Si la original lo identificaba,
        NexConnect usa el de la original firmada e ignora este; si era una E32 de
        consumo anónima, este es el que sale en la nota.
        """
        rnc, name = original.comprador_rnc, original.comprador_razon_social
        if (not rnc or not name) and original.customer_id:
            customer = original.customer
            rnc = rnc or solo_digitos(customer.id_number)[:11]
            name = name or customer.get_full_name()
        return rnc or '', (name or '')[:255]

    @staticmethod
    def cancellation_text(encf_number, reason: str) -> str:
        """Texto de la anulación; sin e-NCF todavía (original en cola) no lleva referencia."""
        prefijo = f'Anulación de {encf_number}: ' if encf_number else 'Anulación: '
        return f'{prefijo}{reason}'[:mapping.CANCELLATION_REASON_MAX]

    @staticmethod
    def cancellation_reason(notes: str) -> str:
        """Motivo contenido en el texto de una nota de anulación (inverso de `cancellation_text`).

        El e-NCF no lleva espacios ni «:», así que lo primero que sigue a «Anulación[ de e-NCF]: » es el motivo
        completo, aunque este contenga a su vez «: ». Vacío si el texto no tiene ese formato.
        """
        coincidencia = re.match(r'Anulación(?: de \S+?)?: (.*)\Z', notes or '', re.DOTALL)
        return coincidencia.group(1) if coincidencia else ''

    @classmethod
    def _build_cancellation_note(cls, original, reason: str, **extra):
        """E34 local que acredita la original completa (mismas líneas).

        `extra` sobrescribe campos de la nota (la cola de reversos fija origen, estado y próximo envío).
        """
        comprador_rnc, comprador_razon_social = cls._credit_note_buyer(original)
        fields = dict(
            ecf_type=CREDIT_NOTE_TYPE,
            reference_invoice=original,
            customer_id=original.customer_id,
            loan_id=original.loan_id,
            payment_id=original.payment_id,
            emisor_rnc=original.emisor_rnc,
            emisor_razon_social=original.emisor_razon_social,
            comprador_rnc=comprador_rnc,
            comprador_razon_social=comprador_razon_social,
            issue_date=timezone.localdate(),
            # NexConnect solo acepta la E34 al contado.
            payment_method='01',
            subtotal=original.subtotal,
            total_itbis=original.total_itbis,
            total_discount=original.total_discount,
            total=original.total,
            status='draft',
            notes=cls.cancellation_text(original.encf_number, reason),
        )
        fields.update(extra)
        note = Invoice.objects.create(**fields)
        InvoiceItem.objects.bulk_create([
            InvoiceItem(
                invoice=note,
                line_number=item.line_number,
                description=item.description,
                quantity=item.quantity,
                unit_price=item.unit_price,
                discount_amount=item.discount_amount,
                itbis_rate=item.itbis_rate,
                itbis_amount=item.itbis_amount,
                total=item.total,
            )
            for item in original.items.all().order_by('line_number')
        ])
        return note

    # ------------------------------------------------------------------
    # ECFProvider
    # ------------------------------------------------------------------

    def submit_invoice(self, invoice) -> dict:
        existing_id = nexconnect_invoice_id(invoice)
        if existing_id:
            raise ECFProviderError(
                f'La factura ya fue emitida en NexConnect ({invoice.encf_number}); consulte su estado'
            )
        if invoice.status not in EMITTABLE_STATUSES:
            raise ECFProviderError(
                f'No se puede emitir una factura en estado "{invoice.get_status_display()}"'
            )

        try:
            payload = mapping.build_invoice_payload(invoice)
        except ValueError as e:
            raise ECFProviderError(str(e)) from e

        client = self.client
        try:
            data = client.create_invoice(payload, mapping.idempotency_key_for(invoice))
        except NexConnectError as e:
            message = str(e)
            if e.status_code == 409:
                message = (
                    'NexConnect ya recibió esta factura con otros datos (conflicto de '
                    'idempotencia). Revise la factura antes de reintentar.'
                )
            elif e.code == 'clave_de_pruebas':
                message = 'La API key de pruebas no puede emitir sobre un emisor de producción'
            self._log(invoice, 'submit', status='error', body=e.payload,
                      http_status=e.status_code, error=message)
            raise ECFProviderError(message) from e

        invoice.encf_number = data.get('ncf') or invoice.encf_number
        invoice.security_code = (data.get('codigo_seguridad') or invoice.security_code or '')[:6]
        invoice.dgii_submitted_at = timezone.now()
        update_fields = ['encf_number', 'security_code', 'dgii_submitted_at']
        signed_b64 = data.get('xml_signed_b64')
        if signed_b64:
            try:
                invoice.signed_xml = base64.b64decode(signed_b64).decode('utf-8')
                update_fields.append('signed_xml')
            except (binascii.Error, UnicodeDecodeError):
                logger.warning('xml_signed_b64 inválido para factura %s', invoice.id)
        self._apply(invoice, data, update_fields)
        self._log(invoice, 'submit', status=invoice.dgii_status,
                  body=mapping.slim_response(data), http_status=201)

        return {
            'trackid': invoice.dgii_trackid,
            'status': invoice.dgii_status,
            'ncf': invoice.encf_number,
            'message': 'Emitido vía NexConnect; el envío a la DGII sigue en segundo plano',
            'nexconnect_id': data.get('id'),
            'raw_response': mapping.slim_response(data),
        }

    def query_status(self, invoice) -> dict:
        nx_id = nexconnect_invoice_id(invoice)
        if not nx_id:
            raise ECFProviderError('La factura no ha sido emitida por NexConnect')

        try:
            data = self.client.get_invoice_status(nx_id)
        except NexConnectError as e:
            self._log(invoice, 'query_status', status='error', body=e.payload,
                      http_status=e.status_code, error=str(e))
            raise ECFProviderError(str(e)) from e
        if self.falta_documento(invoice):
            # El estado solo no trae el documento: se pide completo (e-NCF, código y XML firmado).
            try:
                data = {**self.client.get_invoice(nx_id), **data}
            except NexConnectError as e:
                logger.warning('No se pudo traer el documento %s de NexConnect: %s', nx_id, e)

        antes = invoice.dgii_status
        self._apply(invoice, data, [])
        if invoice.dgii_status != antes:  # una consulta sin cambio no deja registro (el barrido consulta seguido)
            self._log(invoice, 'query_status', status=invoice.dgii_status,
                      body=mapping.slim_response(data), http_status=200)
        return {
            'status': invoice.dgii_status,
            'ncf': invoice.encf_number,
            'is_final': invoice.dgii_status not in mapping.PENDING_STATUSES,
            'dgii_response': mapping.slim_response(data),
        }

    def cancel_invoice(self, invoice, reason: str) -> dict:
        """Anula un e-CF emitiendo una Nota de Crédito (E34) por el total.

        Idempotente: si ya hay una E34 de anulación viva para la factura no se
        crea otra; si quedó en borrador (falló el envío) se reintenta con el
        mismo Idempotency-Key. La original pasa a ``cancelled`` cuando la E34
        queda aceptada (webhook o polling), no al emitirla.
        """
        reason = (reason or '').strip()
        if not reason:
            raise ECFProviderError('Indique el motivo de la anulación')
        if str(invoice.ecf_type) == CREDIT_NOTE_TYPE:
            raise ECFProviderError(
                'Una nota de crédito no se anula con otra; emita una nota de débito (E33)'
            )
        if not nexconnect_invoice_id(invoice):
            raise ECFProviderError('La factura no ha sido emitida por NexConnect')
        if invoice.status == 'cancelled':
            raise ECFProviderError(f'La factura {invoice.encf_number} ya está anulada')
        if invoice.status not in CANCELLABLE_STATUSES:
            raise ECFProviderError(
                f'Solo se puede anular una factura aceptada por la DGII '
                f'(estado actual: "{invoice.get_status_display()}")'
            )

        with transaction.atomic():
            # Candado sobre la original: dos anulaciones simultáneas no crean dos E34.
            original = Invoice.objects.select_for_update().get(pk=invoice.pk)
            note = self._live_cancellation_note(original)
            created = note is None
            if created:
                note = self._build_cancellation_note(original, reason)

        if note.status == 'queued':
            # Nota de reverso en la cola: sale por la cola (candado e intento fijado), no desde aquí.
            return {
                'status': note.status,
                'ncf': note.encf_number,
                'credit_note_id': str(note.id),
                'created': False,
                'message': 'La anulación ya está en curso: la nota de crédito está en la cola de emisión',
            }
        if nexconnect_invoice_id(note):
            return {
                'status': note.dgii_status,
                'ncf': note.encf_number,
                'credit_note_id': str(note.id),
                'created': False,
                'message': f'La anulación ya está en curso con la nota de crédito {note.encf_number}',
            }

        result = self.submit_credit_note(note, reason=reason, original=invoice)
        result['created'] = created
        return result

    def submit_credit_note(self, note, reason=None, original=None) -> dict:
        """Emite una E34 de anulación ya guardada (borrador o en cola) y lo deja en el registro de la original."""
        original = original or note.reference_invoice
        result = self.submit_invoice(note)
        body = {'nota_credito': note.encf_number, 'nota_credito_id': str(note.id)}
        body['motivo'] = reason or note.notes
        self._log(original, 'cancel', status=note.dgii_status, body=body)
        return {
            'status': note.dgii_status,
            'ncf': note.encf_number,
            'credit_note_id': str(note.id),
            'message': (f'Nota de crédito {note.encf_number} emitida; la factura queda anulada '
                        f'cuando la DGII la acepte'),
            'nexconnect_id': result.get('nexconnect_id'),
        }

    def test_connection(self) -> dict:
        try:
            org = self.client.me()
        except ECFProviderError as e:
            return {'provider': 'NexConnect', 'status': 'not_configured', 'error': str(e)}
        except NexConnectError as e:
            return {
                'provider': 'NexConnect',
                'status': 'error' if e.status_code else 'offline',
                'http_code': e.status_code,
                'error': str(e),
            }
        return {
            'provider': 'NexConnect',
            'environment': self.environment,
            'status': 'online',
            'organization': org.get('legal_name'),
            'emitter_rnc': solo_digitos(org.get('rnc')) or None,
            'test_key': self.client.credentials.is_test_key,
        }
