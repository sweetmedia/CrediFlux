"""Datos fiscales del cobro: detalle de pago (API) y recibo impreso."""
import re
from datetime import date
from decimal import Decimal

import pytest
from django.utils import timezone
from moneyed import Money

from apps.billing.tests.conftest import (  # noqa: F401
    active_loan, cobro_con_lineas, cobro_factory, customer_factory, invoice_factory, loan_factory,
)
from apps.core.tests.printing_utils import pdf_text

pytestmark = pytest.mark.django_db


def _comprobante(invoice_factory, cobro, **kw):
    datos = dict(
        origin='cobro', payment=cobro, ecf_type='32', status='accepted', encf_number='E320000000077',
        security_code='Zx9Yw8', emisor_rnc='101010101', issue_date=date(2026, 12, 10),
        total=Money(Decimal('1500.00'), 'DOP'), dgii_response={'fecha_firma': '10-12-2026 14:30:05'},
    )
    datos.update(kw)
    return invoice_factory(**datos)


def _detalle(auth_client, pago):
    resp = auth_client.get(f'/api/loans/payments/{pago.id}/')
    assert resp.status_code == 200, resp.content
    return resp.json()


def _texto(pago, formato='media-carta'):
    from apps.loans.printing.receipt import render_receipt

    return pdf_text(render_receipt(pago, formato))


def test_detalle_del_cobro_trae_comprobante_y_facturable(auth_client, cobro_con_lineas, invoice_factory):
    pago = cobro_con_lineas('2000.00', '1000.00', '500.00')
    factura = _comprobante(invoice_factory, pago)
    data = _detalle(auth_client, pago)
    assert data['facturable'] == '1500.00'
    fiscal = data['comprobante_fiscal']
    assert fiscal['id'] == str(factura.id) and fiscal['encf_number'] == 'E320000000077'
    assert fiscal['status'] == 'accepted' and fiscal['security_code'] == 'Zx9Yw8'
    assert fiscal['total'] == '1500.00'
    assert fiscal['url_consulta'].startswith('https://fc.dgii.gov.do/')
    assert fiscal['nota_credito'] is None


def test_detalle_sin_comprobante_trae_null(auth_client, cobro_con_lineas):
    pago = cobro_con_lineas('2000.00', '1000.00', '500.00')
    assert _detalle(auth_client, pago)['comprobante_fiscal'] is None


def test_detalle_tras_reverso_trae_nota_credito(auth_client, cobro_con_lineas, invoice_factory):
    pago = cobro_con_lineas('2000.00', '1000.00', '500.00')
    original = _comprobante(invoice_factory, pago, status='cancelled')
    nota = invoice_factory(
        origin='reverso', ecf_type='34', status='accepted', encf_number='E340000000005',
        reference_invoice=original, loan=pago.loan, payment=pago,
        notes='Anulación de E320000000077: Pago revertido',
    )
    # La nota reutiliza los renglones del original (anulación total).
    for item in original.items.all():
        item.pk = None
        item.invoice = nota
        item.save()
    fiscal = _detalle(auth_client, pago)['comprobante_fiscal']
    assert fiscal['id'] == str(original.id) and fiscal['status'] == 'cancelled'
    assert fiscal['nota_credito'] == {'id': str(nota.id), 'encf_number': 'E340000000005', 'status': 'accepted'}


def test_recibo_aceptado_muestra_encf_y_codigo(cobro_con_lineas, invoice_factory):
    from apps.loans.printing.receipt import receipt_context

    pago = cobro_con_lineas('2000.00', '1000.00', '500.00')
    _comprobante(invoice_factory, pago)
    fiscal = receipt_context(pago)['fiscal']
    assert fiscal['estado'] == 'aceptado' and fiscal['qr_data_uri'].startswith('data:image/svg+xml')
    for formato in ('media-carta', 'ticket'):
        texto = _texto(pago, formato)
        assert 'E320000000077' in texto and 'Zx9Yw8' in texto


def test_recibo_en_cola_dice_en_proceso(cobro_con_lineas, invoice_factory):
    pago = cobro_con_lineas('2000.00', '1000.00', '500.00')
    _comprobante(invoice_factory, pago, status='queued', encf_number='', security_code='')
    for formato in ('media-carta', 'ticket'):
        assert 'Comprobante fiscal en proceso' in _texto(pago, formato)


def test_recibo_anulado_no_muestra_el_encf_como_vigente(cobro_con_lineas, invoice_factory):
    pago = cobro_con_lineas('2000.00', '1000.00', '500.00')
    _comprobante(invoice_factory, pago, status='cancelled', dgii_response={
        'fecha_firma': '10-12-2026 14:30:05', 'cancelled_by_ncf': 'E340000000005'})
    # Cancelado sin nota (nunca llegó a la DGII): no hay comprobante que mostrar.
    assert 'Comprobante fiscal' not in _texto(pago)


def test_recibo_con_nota_aceptada_dice_anulado(cobro_con_lineas, invoice_factory):
    from apps.loans.printing.receipt import receipt_context

    pago = cobro_con_lineas('2000.00', '1000.00', '500.00')
    original = _comprobante(invoice_factory, pago, status='cancelled')
    nota = invoice_factory(
        origin='reverso', ecf_type='34', status='accepted', encf_number='E340000000005',
        reference_invoice=original, loan=pago.loan, payment=pago,
    )
    for item in original.items.all():
        item.pk = None
        item.invoice = nota
        item.save()
    fiscal = receipt_context(pago)['fiscal']
    assert fiscal['estado'] == 'anulado' and fiscal['qr_data_uri'] is None
    texto = _texto(pago)
    assert 'Comprobante fiscal anulado' in texto
    assert 'Código de seguridad' not in texto


def test_recibo_de_capital_puro_no_muestra_bloque(cobro_con_lineas):
    from apps.loans.printing.receipt import receipt_context

    pago = cobro_con_lineas('2000.00', '0.00', '0.00')
    assert receipt_context(pago)['fiscal'] is None
    assert 'Comprobante fiscal' not in _texto(pago)
