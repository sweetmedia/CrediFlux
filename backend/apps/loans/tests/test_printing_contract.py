"""Contrato y pagaré (WeasyPrint): cláusulas por reglas, firmas sólo reales, mismas URLs."""
import io

import pytest
from pypdf import PdfReader

from apps.core.tests.printing_utils import pdf_fonts, pdf_text


def _render(contract) -> bytes:
    from django.db import connection

    from apps.loans.printing.contract import render_contract

    return render_contract(contract, connection.tenant)


@pytest.fixture
def contract_factory(loan_factory):
    from apps.loans.models_contracts import Contract

    def _create(content='PRIMERO: El deudor paga.', loan=None, **kw):
        return Contract.objects.create(
            loan=loan or loan_factory(), content=content, status='pending_signature', **kw
        )

    return _create


def _garante(loan, **kw):
    from apps.loans.models_guarantors import Guarantor

    data = dict(
        loan=loan, first_name='Carmen', last_name='Ramírez Guzmán', id_type='cedula',
        id_number='001-2345111-0', phone='+18095550001', address='Calle 2', relationship='friend',
    )
    data.update(kw)
    return Guarantor.objects.create(**data)


def test_contract_blocks_reglas():
    from apps.loans.printing.contract import contract_blocks

    blocks = contract_blocks('CLÁUSULAS\n\nPRIMERO: Que…\n\n2. Pago…\n\nTexto libre')

    assert [b['kind'] for b in blocks] == ['heading', 'clause', 'clause', 'para']
    assert blocks[1]['ordinal'] == 'PRIMERO:' and blocks[1]['text'] == 'Que…'
    assert blocks[2]['ordinal'] == '2.' and blocks[2]['text'] == 'Pago…'
    assert blocks[0]['text'] == 'CLÁUSULAS' and blocks[3]['text'] == 'Texto libre'


def test_contract_blocks_ordinales_de_las_plantillas():
    """Las plantillas del sistema usan «PRIMERO (Objeto):» y femeninos/compuestos."""
    from apps.loans.printing.contract import contract_blocks

    blocks = contract_blocks(
        'PRIMERO (Objeto): La acreedora entrega.\n\nDÉCIMO PRIMERA: Otra.\n\n'
        'SÉPTIMO: Siete.\n\nPRIMERAMENTE se dice algo.\n\nPOR EL DEUDOR:\n\n___\nAna'
    )

    assert [b['kind'] for b in blocks] == ['clause', 'clause', 'clause', 'para', 'heading', 'para']
    assert blocks[0]['ordinal'] == 'PRIMERO (Objeto):'
    assert blocks[0]['text'] == 'La acreedora entrega.'
    assert blocks[1]['ordinal'] == 'DÉCIMO PRIMERA:'
    assert blocks[2]['ordinal'] == 'SÉPTIMO:'


INJECTED = '<img src="file:///etc/passwd" width="10" height="10"/> <font color="red">x</font>'


def test_contrato_escapa_markup(contract_factory, loan_factory, customer_factory):
    from unittest import mock

    from apps.core.printing.render import SafeFetcher

    cliente = customer_factory(first_name='<a href="http://evil.test">Ana</a>')
    contract = contract_factory(
        content=f'Cláusula primera\n{INJECTED}\n\nCláusula segunda & final',
        loan=loan_factory(customer=cliente),
    )
    with mock.patch.object(SafeFetcher, 'fetch', autospec=True, side_effect=SafeFetcher.fetch) as fetch:
        pdf = _render(contract)

    texto = pdf_text(pdf)
    assert '<img' in texto and '<font color="red">x</font>' in texto
    assert 'Cláusula segunda & final' in texto
    assert '<a href="http://evil.test">Ana</a>' in texto
    urls = [c.args[1] for c in fetch.call_args_list]
    assert not any('passwd' in u or 'evil.test' in u for u in urls)
    assert len(PdfReader(io.BytesIO(pdf)).pages[0].images) == 0


def test_monto_en_negrita_sin_romper_escape(contract_factory):
    pdf = _render(contract_factory(content='PRIMERO: Monto de RD$ 45,000.00 <b>x</b>'))
    texto = pdf_text(pdf)
    assert 'RD$ 45,000.00' in texto
    assert '<b>x</b>' in texto


def test_filtro_montos_escapa_antes_de_resaltar():
    from apps.core.templatetags.printing import legal_text

    out = legal_text('Pago de RD$ 1,500.00 y RD$900 <script>x</script>\notra línea')
    assert out == (
        'Pago de <b>RD$ 1,500.00</b> y <b>RD$900</b> &lt;script&gt;x&lt;/script&gt;<br>otra línea'
    )


def test_filtro_montos_resalta_todos_los_simbolos_de_moneda():
    from apps.core.templatetags.printing import legal_text

    out = legal_text('Pagará US$ 1,000.00, € 20.50 y £5 o RD$ 3,000.00')
    assert out == 'Pagará <b>US$ 1,000.00</b>, <b>€ 20.50</b> y <b>£5</b> o <b>RD$ 3,000.00</b>'


def test_firmas_sin_firmar_no_usa_cursiva(contract_factory):
    contract = contract_factory()
    pdf = _render(contract)

    fuentes = pdf_fonts(pdf)
    assert not any('Dancing' in f for f in fuentes)
    assert any('Garamond' in f for f in fuentes), fuentes  # cuerpo .legal en EB Garamond
    texto = pdf_text(pdf)
    assert 'FIRMAS' in texto.upper()
    assert contract.loan.customer.get_full_name() in texto
    assert 'huella' in texto.lower()
    assert len(PdfReader(io.BytesIO(pdf)).pages[-1].images) == 0


def test_firma_guardada_se_incrusta(contract_factory, tmp_path, settings):
    from django.utils import timezone
    from PIL import Image

    settings.MEDIA_ROOT = tmp_path
    (tmp_path / 'firmas').mkdir()
    Image.new('RGB', (10, 10), '#1d2a12').save(tmp_path / 'firmas' / 'cliente.png')
    contract = contract_factory(
        customer_signature='firmas/cliente.png', customer_signed_at=timezone.now(),
    )

    pdf = _render(contract)

    assert sum(len(p.images) for p in PdfReader(io.BytesIO(pdf)).pages) >= 1
    texto = pdf_text(pdf)
    assert contract.loan.customer.get_full_name() in texto
    assert 'Firmado el' in texto


def test_firma_con_archivo_ausente_sale_sin_firmar(contract_factory, tmp_path, settings):
    settings.MEDIA_ROOT = tmp_path
    contract = contract_factory(customer_signature='firmas/no-existe.png')

    pdf = _render(contract)

    assert sum(len(p.images) for p in PdfReader(io.BytesIO(pdf)).pages) == 0
    assert 'huella' in pdf_text(pdf).lower()


def test_bloque_garante(contract_factory, loan_factory):
    loan = loan_factory()
    _garante(loan)
    texto = pdf_text(_render(contract_factory(loan=loan)))

    assert 'Carmen Ramírez Guzmán' in texto
    assert 'GARANTE' in texto.upper()


def test_plantilla_con_firmas_propias_omite_bloque(contract_factory):
    from apps.loans.models_contracts import ContractTemplate

    plantilla = ContractTemplate.objects.create(
        name='Pagaré', content='x', is_active=True, includes_signatures=True,
    )
    from apps.loans.printing.contract import contract_context

    contract = contract_factory(
        content='PAGARÉ NOTARIAL\n\nPRIMERO: Que deben.\n\nPOR EL DEUDOR:\n\n___\nAna', template=plantilla,
    )
    texto = pdf_text(_render(contract))

    assert contract_context(contract)['doc_type'] == 'Pagaré'

    assert 'FIRMAS' not in texto.upper()
    assert 'huella' not in texto.lower()
    assert 'POR EL DEUDOR' in texto.upper()
    assert 'FIRMAS ELECTRÓNICAS' not in texto.upper()  # nadie firmó: no se añade nada


def _plantilla_con_firmas():
    from apps.loans.models_contracts import ContractTemplate

    return ContractTemplate.objects.create(name='Modelo', content='x', is_active=True, includes_signatures=True)


def test_plantilla_con_firmas_propias_incluye_firmas_electronicas(contract_factory, tmp_path, settings):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from PIL import Image

    settings.MEDIA_ROOT = tmp_path
    (tmp_path / 'firmas').mkdir()
    Image.new('RGB', (10, 10), '#1d2a12').save(tmp_path / 'firmas' / 'cliente.png')
    firmado = datetime(2026, 11, 20, 10, 15, tzinfo=ZoneInfo(settings.TIME_ZONE))
    contract = contract_factory(
        content='CONTRATO\n\nPRIMERO: Paga.\n\nPOR EL DEUDOR:\n\n___\nAna',
        template=_plantilla_con_firmas(),
        customer_signature='firmas/cliente.png', customer_signed_at=firmado,
    )

    pdf = _render(contract)
    texto = pdf_text(pdf)

    assert 'FIRMAS ELECTRÓNICAS' in texto.upper()
    assert sum(len(p.images) for p in PdfReader(io.BytesIO(pdf)).pages) >= 1
    assert contract.loan.customer.get_full_name() in texto
    assert 'Firmado el 20/11/2026' in texto
    # Sólo quien firmó: ni el oficial sin firma, ni huella, ni el bloque genérico.
    assert 'OFICIAL' not in texto.upper()
    assert 'huella' not in texto.lower()


def test_plantilla_con_firmas_propias_sin_firmas_no_añade_bloque(contract_factory, tmp_path, settings):
    settings.MEDIA_ROOT = tmp_path
    contract = contract_factory(
        template=_plantilla_con_firmas(), customer_signature='firmas/no-existe.png',
    )
    pdf = _render(contract)

    assert 'FIRMAS ELECTRÓNICAS' not in pdf_text(pdf).upper()
    assert sum(len(p.images) for p in PdfReader(io.BytesIO(pdf)).pages) == 0


def test_contrato_largo_pagina_y_folio(contract_factory):
    clausulas = '\n\n'.join(
        f'{n}. Cláusula número {n}: ' + 'texto legal de relleno para ocupar espacio en la página. ' * 6
        for n in range(1, 61)
    )
    pdf = _render(contract_factory(content=clausulas))

    assert len(PdfReader(io.BytesIO(pdf)).pages) >= 3
    assert 'Página 3 de' in pdf_text(pdf)


def test_contrato_sin_contenido(contract_factory):
    texto = pdf_text(_render(contract_factory(content='')))
    assert 'no tiene contenido' in texto


def test_download_pdf_nombre(auth_client, contract_factory):
    contract = contract_factory()
    response = auth_client.get(f'/api/loans/contracts/{contract.id}/download_pdf/')

    assert response.status_code == 200, response.content[:300]
    assert response['Content-Type'] == 'application/pdf'
    assert response['Content-Disposition'] == f'attachment; filename="{contract.contract_number}.pdf"'
    assert response.content.startswith(b'%PDF')
    assert contract.contract_number in pdf_text(response.content)


def test_view_pdf_inline(auth_client, contract_factory):
    contract = contract_factory()
    response = auth_client.get(f'/api/loans/contracts/{contract.id}/view_pdf/')

    assert response.status_code == 200
    assert response['Content-Disposition'] == f'inline; filename="{contract.contract_number}.pdf"'
    assert response.content.startswith(b'%PDF')


def test_pdf_sin_sesion_rechazado(api_client, contract_factory):
    contract = contract_factory()
    for action in ('download_pdf', 'view_pdf'):
        response = api_client.get(f'/api/loans/contracts/{contract.id}/{action}/')
        assert response.status_code in (401, 403), action


def test_legal_text_resalta_montos_con_codigo_de_moneda():
    from apps.core.templatetags.printing import legal_text

    assert '<b>CAD 1,000.00</b>' in legal_text('Pagará CAD 1,000.00 hoy')
    assert '<script>' not in legal_text('<script>CAD 5</script>')
