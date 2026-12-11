"""
Prueba manual contra el sandbox de NexConnect (TesteCF) para la etapa 0 de «e-CF por cobro».

    python manage.py ecf_probe --schema probe --caso e32-exento --cedula-comprador <cédula>

Crea una factura manual de prueba, la emite con ``NexConnectProvider`` y espera la respuesta
final de la DGII. Se niega a correr salvo que el tenant use NexConnect, el ambiente ``testecf``
y una key de pruebas (``nxc_test_…``): nunca puede emitir un comprobante de producción.
"""
import time
import uuid
from datetime import timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone
from django_tenants.utils import get_tenant_model, schema_context
from djmoney.money import Money

from apps.billing.models import Invoice, InvoiceItem
from apps.billing.services import solo_digitos
from apps.billing.services.ecf_provider import ECFProviderError
from apps.billing.services.nexconnect import mapping
from apps.billing.services.nexconnect.client import NexConnectError
from apps.billing.services.nexconnect.credentials import (
    NexConnectCredentialsError,
    credentials_for_tenant,
)
from apps.billing.services.nexconnect.provider import PROVIDER_KEY, NexConnectProvider
from apps.tenants.timezones import use_tenant_timezone

CASOS = (
    'e32-exento', 'e32-sin-id', 'e32-grande', 'e31', 'e34-total', 'fecha-atrasada',
    'reintento-identico',
)

NOMBRE_COMPRADOR = 'CLIENTE DE PRUEBA ECF'
NOMBRE_EMPRESA = 'EMPRESA DE PRUEBA ECF'
DESC_INTERES = 'Intereses préstamo PRUEBA'
DESC_MORA = 'Mora préstamo PRUEBA'
D = Decimal


def check_guard(tenant):
    """Rechaza todo tenant que no sea de pruebas en NexConnect con una key de pruebas."""
    if getattr(tenant, 'ecf_provider', None) != PROVIDER_KEY:
        raise CommandError('El tenant no usa NexConnect como proveedor e-CF.')
    if getattr(tenant, 'dgii_environment', None) != 'testecf':
        raise CommandError('El ambiente DGII del tenant no es testecf: no se emite nada.')
    try:
        credentials = credentials_for_tenant(tenant)
    except NexConnectCredentialsError as e:
        raise CommandError(f'El tenant no tiene una key de NexConnect utilizable: {e}') from e
    if not credentials.is_test_key:
        raise CommandError('La key de NexConnect del tenant no es de pruebas (nxc_test_…): no se emite nada.')


def make_provider(tenant):
    return NexConnectProvider(tenant)


def get_probe_customer():
    from apps.loans.models import Customer
    customer, _ = Customer.objects.get_or_create(
        id_number='PRUEBA-ECF',
        defaults=dict(
            first_name='CLIENTE DE PRUEBA', last_name='ECF', date_of_birth='1990-01-01',
            phone='+18095550100', address_line1='Calle de prueba 1', city='Santo Domingo',
            state='Distrito Nacional', id_type='cedula',
        ),
    )
    return customer


def build_invoice(tenant, caso, *, rnc_comprador='', cedula_comprador=''):
    """Factura manual de prueba (con sus líneas) para ``caso``. Va dentro de ``schema_context``."""
    today = timezone.localdate()
    ecf_type, issue_date = '32', today
    comprador, razon = cedula_comprador, NOMBRE_COMPRADOR
    lines = [(DESC_INTERES, D('1200.00')), (DESC_MORA, D('300.00'))]

    if caso == 'e32-sin-id':
        comprador, razon = '', ''
    elif caso == 'e32-grande':
        lines = [(DESC_INTERES, D('260000.00'))]
    elif caso == 'e31':
        ecf_type, comprador, razon = '31', rnc_comprador, NOMBRE_EMPRESA
    elif caso == 'fecha-atrasada':
        issue_date = today - timedelta(days=3)
    elif caso not in ('e32-exento', 'reintento-identico'):
        raise CommandError(f'Caso sin factura propia: {caso}')

    digits = solo_digitos(tenant.tax_id)[:11]
    invoice = Invoice.objects.create(
        customer=get_probe_customer(),
        ecf_type=ecf_type,
        emisor_rnc=digits,
        emisor_razon_social=(tenant.business_name or tenant.name)[:255],
        comprador_rnc=comprador,
        comprador_razon_social=razon,
        issue_date=issue_date,
        payment_method='01',
        status='draft',
        notes=f'Prueba TesteCF: {caso}',
    )
    InvoiceItem.objects.bulk_create([
        InvoiceItem(invoice=invoice, line_number=n, description=desc, quantity=D('1'),
                    unit_price=Money(amount, 'DOP'), itbis_rate='0')
        for n, (desc, amount) in enumerate(lines, start=1)
    ])
    invoice.recalculate_totals()
    return invoice


class Command(BaseCommand):
    help = 'Emite facturas de prueba contra NexConnect/TesteCF (solo tenants con key nxc_test_)'

    def add_arguments(self, parser):
        parser.add_argument('--schema', required=True, help='schema_name del tenant de pruebas')
        parser.add_argument('--caso', required=True, choices=CASOS)
        parser.add_argument('--espera', type=int, default=90,
                            help='Segundos máximos esperando la respuesta final de la DGII (90)')
        parser.add_argument('--rnc-comprador', default='', help='RNC del comprador (caso e31)')
        parser.add_argument('--cedula-comprador', default='', help='Cédula del comprador')
        parser.add_argument('--original', default='',
                            help='UUID de la factura a anular (caso e34-total)')

    def handle(self, *args, schema, caso, espera, rnc_comprador, cedula_comprador, original, **options):
        Tenant = get_tenant_model()
        try:
            tenant = Tenant.objects.get(schema_name=schema)
        except Tenant.DoesNotExist:
            raise CommandError(f'No existe el tenant con schema "{schema}"') from None
        check_guard(tenant)

        if caso == 'e31' and not rnc_comprador:
            raise CommandError('El caso e31 necesita --rnc-comprador')
        if caso in ('e32-exento', 'e32-grande', 'fecha-atrasada') and not cedula_comprador:
            raise CommandError(f'El caso {caso} necesita --cedula-comprador')
        if caso == 'e34-total':
            try:
                original = uuid.UUID(original)
            except ValueError:
                raise CommandError('El caso e34-total necesita --original <uuid de la factura>') from None

        provider = make_provider(tenant)
        with schema_context(tenant.schema_name), use_tenant_timezone(tenant):
            try:
                if caso == 'e34-total':
                    self._anular(provider, original, espera)
                elif caso == 'reintento-identico':
                    self._reintento(provider, tenant, caso, cedula_comprador)
                else:
                    invoice = build_invoice(tenant, caso, rnc_comprador=rnc_comprador,
                                            cedula_comprador=cedula_comprador)
                    provider.submit_invoice(invoice)
                    self._esperar(provider, invoice, espera)
                    self._imprimir(caso, invoice)
            except (ECFProviderError, NexConnectError) as e:
                raise CommandError(f'Falló el caso {caso}: {e}') from e

    def _esperar(self, provider, invoice, espera):
        """Consulta el estado hasta que sea final o venza la espera."""
        deadline = time.monotonic() + espera
        while invoice.dgii_status in mapping.PENDING_STATUSES or not invoice.dgii_status:
            if time.monotonic() >= deadline:
                self.stdout.write(self.style.WARNING('Venció la espera sin respuesta final de la DGII.'))
                break
            time.sleep(3)
            try:
                provider.query_status(invoice)
            except ECFProviderError as e:
                self.stdout.write(self.style.WARNING(f'Consulta de estado fallida: {e}'))

    def _imprimir(self, caso, invoice):
        invoice.refresh_from_db()
        response = invoice.dgii_response if isinstance(invoice.dgii_response, dict) else {}
        motivo = (response.get('rejection_reason') or response.get('motivo_rechazo')
                  or response.get('error') or response.get('dgii_message') or '')
        rows = [
            ('caso', caso), ('factura', invoice.id), ('tipo', f'E{invoice.ecf_type}'),
            ('e-NCF', invoice.encf_number or '-'), ('estado local', invoice.status),
            ('estado DGII', invoice.dgii_status or '-'), ('motivo de rechazo', motivo or '-'),
            ('id en NexConnect', response.get('id') or '-'), ('fecha de emisión', invoice.issue_date),
            ('total', invoice.total.amount),
        ]
        for label, value in rows:
            self.stdout.write(f'{label}: {value}')
        self.stdout.write(f'respuesta: {response}')

    def _anular(self, provider, original_id, espera):
        try:
            original = Invoice.objects.get(pk=original_id)
        except Invoice.DoesNotExist:
            raise CommandError(f'No existe la factura {original_id}') from None
        result = provider.cancel_invoice(original, 'Prueba de anulación')
        note = Invoice.objects.get(pk=result['credit_note_id'])
        self._esperar(provider, note, espera)
        self._imprimir('e34-total (nota de crédito)', note)
        original.refresh_from_db()
        self.stdout.write(f'original {original.encf_number}: estado local {original.status}, '
                          f'estado DGII {original.dgii_status or "-"}')

    def _reintento(self, provider, tenant, caso, cedula_comprador):
        """Dos POST idénticos (misma key, mismo cuerpo): NexConnect debe devolver el mismo e-NCF."""
        invoice = build_invoice(tenant, caso, cedula_comprador=cedula_comprador)
        payload = mapping.build_invoice_payload(invoice)
        key = mapping.idempotency_key_for(invoice)
        client = provider.client
        first = client.create_invoice(payload, key)
        second = client.create_invoice(payload, key)
        self.stdout.write(f'caso: {caso}\nfactura: {invoice.id}\nidempotency-key: {key}')
        for n, data in enumerate((first, second), start=1):
            self.stdout.write(f'envío {n}: id={data.get("id")} ncf={data.get("ncf")} '
                              f'estado={data.get("status")}')
        mismo = first.get('id') == second.get('id') and first.get('ncf') == second.get('ncf')
        self.stdout.write(f'mismo comprobante: {"sí" if mismo else "NO"}')
