"""Recibo reimpreso: marca «COPIA N», log de impresiones y resumen en el detalle del pago.

El primer PDF que un usuario del cliente genera es el original; los siguientes salen marcados.
Un superusuario (soporte) imprime limpio y no gasta el original.
"""
import pytest
from django.utils import timezone

from apps.core.tests.printing_utils import pdf_text
from apps.loans.models_impresiones import ImpresionDocumento
from apps.loans.tests.test_payment_allocation_flow import (  # noqa: F401
    _pago_ok,
    politica,
    prototipo,
)

RECIBO = ImpresionDocumento.Tipo.RECIBO


def _url(pago, accion='receipt-preview', formato=None):
    q = f'?formato={formato}' if formato else ''
    return f'/api/loans/payments/{pago.pk}/{accion}/{q}'


def _imprimir(client, pago, accion='receipt-preview', formato=None):
    response = client.get(_url(pago, accion, formato))
    assert response.status_code == 200, response.content
    return pdf_text(response.content)


@pytest.fixture
def soporte_client(user_factory):
    """Cliente del mismo tenant autenticado como superusuario de CrediFlux (distinto de `auth_client`)."""
    from rest_framework.test import APIClient

    from conftest import TEST_TENANT_DOMAIN

    client = APIClient(HTTP_HOST=TEST_TENANT_DOMAIN)
    client.force_authenticate(user=user_factory(role='admin', is_superuser=True, is_staff=True))
    return client


@pytest.fixture
def pago(auth_client, prototipo):  # noqa: F811
    return _pago_ok(auth_client, prototipo, '5600.00')


def test_el_primer_recibo_es_original_sin_marca(auth_client, pago):
    texto = _imprimir(auth_client, pago)
    assert 'COPIA' not in texto
    assert 'ORIGINAL' in texto.upper()
    fila = ImpresionDocumento.objects.get()
    assert (fila.tipo, fila.objeto_id, fila.formato) == (RECIBO, pago.pk, 'media-carta')
    assert fila.impreso_por == auth_client.user and fila.de_soporte is False


def test_la_segunda_impresion_lleva_marca_y_numero(auth_client, pago):
    _imprimir(auth_client, pago)
    segunda = _imprimir(auth_client, pago)
    tercera = _imprimir(auth_client, pago, 'receipt-pdf')
    ahora = timezone.localtime().strftime('%d/%m/%Y')

    assert 'COPIA 1 · ' + ahora in segunda
    assert 'ORIGINAL' not in segunda.upper()
    assert 'COPIA 2 · ' + ahora in tercera
    assert ImpresionDocumento.copias_previas(RECIBO, pago.pk) == 3


def test_el_ticket_lleva_la_linea_de_copia(auth_client, pago):
    _imprimir(auth_client, pago, formato='ticket')
    texto = _imprimir(auth_client, pago, formato='ticket')
    assert 'COPIA 1 · ' in texto
    assert ImpresionDocumento.objects.filter(formato='ticket').count() == 2


def test_el_formato_no_reinicia_el_conteo(auth_client, pago):
    _imprimir(auth_client, pago, formato='ticket')
    assert 'COPIA 1' in _imprimir(auth_client, pago, formato='media-carta')


def test_superusuario_imprime_limpio_y_no_gasta_el_original(auth_client, soporte_client, pago):
    api_client = soporte_client
    for _ in range(2):
        assert 'COPIA' not in _imprimir(api_client, pago)
    assert ImpresionDocumento.objects.filter(de_soporte=True).count() == 2
    assert ImpresionDocumento.copias_previas(RECIBO, pago.pk) == 0

    # El original del cliente sigue disponible.
    assert 'COPIA' not in _imprimir(auth_client, pago)
    # Y el soporte no sale marcado aunque el cliente ya imprimió.
    assert 'COPIA' not in _imprimir(api_client, pago)
    assert 'COPIA 1' in _imprimir(auth_client, pago)


def test_recibo_reversado_conserva_el_sello_y_suma_la_copia(auth_client, pago):
    type(pago).objects.filter(pk=pago.pk).update(status='reversed', reversed_at=timezone.now())
    _imprimir(auth_client, pago)
    texto = _imprimir(auth_client, pago)
    assert 'REVERSADO' in texto and 'COPIA 1' in texto


def test_recibo_reversado_original_solo_lleva_el_sello(auth_client, pago):
    type(pago).objects.filter(pk=pago.pk).update(status='reversed', reversed_at=timezone.now())
    texto = _imprimir(auth_client, pago)
    assert 'REVERSADO' in texto and 'COPIA' not in texto


def test_formato_invalido_no_registra_impresion(auth_client, pago):
    response = auth_client.get(_url(pago, formato='a4'))
    assert response.status_code == 400
    assert ImpresionDocumento.objects.count() == 0


def test_si_el_render_falla_no_queda_fila(pago, admin_user, monkeypatch):
    from apps.loans.printing import receipt

    def roto(*args, **kwargs):
        raise RuntimeError('weasyprint')

    monkeypatch.setattr(receipt, 'render_receipt', roto)
    with pytest.raises(RuntimeError):
        receipt.print_receipt(pago, 'media-carta', admin_user)
    assert ImpresionDocumento.objects.count() == 0


def test_render_sin_registrar_no_cuenta(pago):
    from apps.loans.printing.receipt import render_receipt

    render_receipt(pago)
    render_receipt(pago, 'ticket')
    assert ImpresionDocumento.objects.count() == 0


def test_el_detalle_del_pago_trae_el_conteo_y_la_ultima(auth_client, pago):
    url = f'/api/loans/payments/{pago.pk}/'
    assert auth_client.get(url).json()['impresiones'] == {'count': 0, 'ultima': None}

    _imprimir(auth_client, pago)
    _imprimir(auth_client, pago, formato='ticket')
    impresiones = auth_client.get(url).json()['impresiones']
    assert impresiones['count'] == 2
    assert impresiones['ultima']['por'] == auth_client.user.get_full_name()
    assert impresiones['ultima']['en']


def test_ver_el_detalle_no_cuenta_como_impresion(auth_client, pago):
    for _ in range(3):
        auth_client.get(f'/api/loans/payments/{pago.pk}/')
    assert ImpresionDocumento.objects.count() == 0


def test_el_conteo_del_detalle_ignora_al_soporte(auth_client, soporte_client, pago):
    _imprimir(soporte_client, pago)
    assert auth_client.get(f'/api/loans/payments/{pago.pk}/').json()['impresiones'] == {'count': 0, 'ultima': None}


@pytest.mark.parametrize('formato', ['media-carta', 'ticket'])
def test_la_marca_no_agrega_paginas(pago, formato):
    import io

    from pypdf import PdfReader

    from apps.loans.printing.receipt import render_receipt

    original = PdfReader(io.BytesIO(render_receipt(pago, formato)))
    copia = PdfReader(io.BytesIO(render_receipt(pago, formato, copia_n=3)))
    assert len(copia.pages) == len(original.pages) == 1


def test_head_no_imprime_ni_cuenta(auth_client, pago):
    for accion in ('receipt-preview', 'receipt-pdf'):
        assert auth_client.head(_url(pago, accion)).status_code == 405
    assert ImpresionDocumento.objects.count() == 0
    assert 'COPIA' not in _imprimir(auth_client, pago)


def test_el_pdf_no_se_cachea(auth_client, pago):
    assert auth_client.get(_url(pago)).headers['Cache-Control'] == 'no-store'


def test_impresiones_solo_con_permiso_de_recibo(auth_client, pago, monkeypatch):
    _imprimir(auth_client, pago)
    url = f'/api/loans/payments/{pago.pk}/'
    assert auth_client.get(url).json()['impresiones']['count'] == 1
    monkeypatch.setattr('apps.loans.serializers.has_perm', lambda user, code: code != 'payments.receipt')
    assert auth_client.get(url).json()['impresiones'] is None


def test_la_impresion_de_soporte_dice_soporte_y_no_original(auth_client, soporte_client, pago):
    assert 'ORIGINAL' in _imprimir(auth_client, pago, formato='media-carta').upper()
    texto = _imprimir(soporte_client, pago, formato='media-carta').upper()
    assert 'SOPORTE' in texto and 'ORIGINAL' not in texto
