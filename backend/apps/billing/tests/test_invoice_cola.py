"""Invoice como cola de emisión: origen, reintentos y un solo comprobante vivo por cobro."""

import pytest
from django.db import IntegrityError, transaction

from apps.billing.models import Invoice
from apps.billing.services.ecf_provider import EMITTABLE_STATUSES


def test_origen_por_defecto_es_manual(invoice_factory):
    factura = invoice_factory()
    assert factura.origin == 'manual'
    assert factura.emit_attempts == 0
    assert factura.next_attempt_at is None
    assert factura.last_error == ''
    assert factura.status == 'draft'


def test_dos_comprobantes_vivos_del_mismo_cobro_violan_restriccion(invoice_factory, cobro):
    invoice_factory(payment=cobro, origin='cobro', status='queued')
    with pytest.raises(IntegrityError):
        with transaction.atomic():
            invoice_factory(payment=cobro, origin='cobro', status='queued')


def test_cancelado_no_bloquea_uno_nuevo(invoice_factory, cobro):
    invoice_factory(payment=cobro, origin='cobro', status='cancelled')
    nueva = invoice_factory(payment=cobro, origin='cobro', status='queued')
    assert Invoice.objects.filter(payment=cobro, origin='cobro').count() == 2
    assert nueva.status == 'queued'


def test_manuales_del_mismo_pago_no_chocan(invoice_factory, cobro):
    invoice_factory(payment=cobro, origin='manual')
    invoice_factory(payment=cobro, origin='manual')
    assert Invoice.objects.filter(payment=cobro, origin='manual').count() == 2


def test_reverso_no_choca_con_el_comprobante_del_cobro(invoice_factory, cobro):
    """La restricción «un comprobante vivo por cobro» solo mira el origen `cobro`: la E34 del reverso convive."""
    del_cobro = invoice_factory(payment=cobro, origin='cobro', status='queued')
    nota = invoice_factory(payment=cobro, origin='reverso', status='queued', ecf_type='34', reference_invoice=del_cobro)

    vivos = Invoice.objects.filter(payment=cobro).exclude(status='cancelled')
    assert set(vivos.values_list('origin', flat=True)) == {'cobro', 'reverso'}
    assert vivos.count() == 2 and nota.reference_invoice_id == del_cobro.pk


def test_queued_es_emitible_y_va_despues_de_draft():
    from apps.billing.constants import INVOICE_STATUS_CHOICES

    assert 'queued' in EMITTABLE_STATUSES
    claves = [k for k, _ in INVOICE_STATUS_CHOICES]
    assert claves[claves.index('draft') + 1] == 'queued'
    assert dict(INVOICE_STATUS_CHOICES)['queued'] == 'Por emitir'


def test_origin_sale_en_serializadores_y_filtra_el_listado(auth_client, invoice_factory, cobro):
    invoice_factory(payment=cobro, origin='cobro', status='queued')
    manual = invoice_factory()
    resp = auth_client.get('/api/billing/invoices/')
    assert resp.status_code == 200, resp.content
    assert {r['origin'] for r in resp.data['results']} == {'cobro', 'manual'}
    resp = auth_client.get('/api/billing/invoices/?origin=manual')
    assert [r['id'] for r in resp.data['results']] == [str(manual.id)]
    detalle = auth_client.get(f'/api/billing/invoices/{manual.id}/')
    assert detalle.data['origin'] == 'manual'
