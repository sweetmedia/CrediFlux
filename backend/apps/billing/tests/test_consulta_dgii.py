"""URL de consulta de timbre de la DGII (QR) y descarga del XML firmado."""
import base64
from datetime import date
from decimal import Decimal
from urllib.parse import quote

import pytest
from django.utils import timezone
from moneyed import Money

from apps.billing.constants import DGII_BASE_URLS, DGII_FC_BASE_URLS
from apps.billing.services.consulta_dgii import url_consulta

pytestmark = pytest.mark.django_db

FECHA_FIRMA = '10-12-2026 14:30:05'


def _factura(invoice_factory, **kw):
    datos = dict(
        ecf_type='32', status='accepted', encf_number='E320000000001', security_code='AbC123',
        emisor_rnc='101010101', comprador_rnc='00112345678', issue_date=date(2026, 12, 10),
        total=Money(Decimal('1500.00'), 'DOP'),
        dgii_response={'fecha_firma': FECHA_FIRMA},
    )
    datos.update(kw)
    return invoice_factory(**datos)


def test_url_consulta_e32_menor_250k_usa_consulta_fc(invoice_factory):
    url = url_consulta(_factura(invoice_factory), 'testecf')
    assert url.startswith(DGII_FC_BASE_URLS['testecf'])
    assert 'ConsultaTimbreFC' in url
    assert 'ENCF=E320000000001' in url and 'CodigoSeguridad=AbC123' in url
    assert 'MontoTotal=1500.00' in url and 'RncEmisor=101010101' in url
    assert 'FechaFirma' not in url and 'RncComprador' not in url


def test_url_consulta_e31_usa_timbre_con_fecha_firma(invoice_factory):
    factura = _factura(invoice_factory, ecf_type='31', encf_number='E310000000009')
    url = url_consulta(factura, 'testecf')
    assert url.startswith(f'{DGII_BASE_URLS["testecf"]}/ConsultaTimbre?')
    assert 'RncComprador=00112345678' in url
    assert 'FechaEmision=10-12-2026' in url
    assert f'FechaFirma={quote(FECHA_FIRMA, safe=":")}' in url and '%20' in url
    assert url.endswith('CodigoSeguridad=AbC123')


def test_url_consulta_e32_de_250k_o_mas_usa_timbre(invoice_factory):
    factura = _factura(invoice_factory, total=Money(Decimal('250000.00'), 'DOP'))
    assert url_consulta(factura, 'testecf').startswith(f'{DGII_BASE_URLS["testecf"]}/ConsultaTimbre?')


def test_url_consulta_toma_la_fecha_firma_del_xml_si_no_esta_guardada(invoice_factory):
    xml = f'<ECF><FechaHoraFirma>{FECHA_FIRMA}</FechaHoraFirma></ECF>'
    factura = _factura(invoice_factory, ecf_type='31', dgii_response={}, signed_xml=xml)
    assert 'FechaFirma=10-12-2026%2014:30:05' in url_consulta(factura, 'testecf')


@pytest.mark.parametrize('campo,valor', [
    ('status', 'queued'), ('status', 'submitted'), ('encf_number', ''), ('security_code', ''),
])
def test_url_consulta_none_si_no_aceptado(invoice_factory, campo, valor):
    assert url_consulta(_factura(invoice_factory, **{campo: valor}), 'testecf') is None


def test_apply_guarda_la_fecha_de_firma_del_xml_firmado(invoice_factory):
    from apps.billing.services.nexconnect.provider import NexConnectProvider

    factura = _factura(invoice_factory, status='submitted', dgii_response={})
    xml = f'<ECF><FechaHoraFirma>{FECHA_FIRMA}</FechaHoraFirma></ECF>'
    NexConnectProvider(tenant=None)._apply(
        factura, {'status': 'accepted', 'xml_signed_b64': base64.b64encode(xml.encode()).decode()}, [],
    )
    factura.refresh_from_db()
    assert factura.dgii_response['fecha_firma'] == FECHA_FIRMA
    assert 'xml_signed_b64' not in factura.dgii_response


def test_xml_descarga_y_404_si_vacio(auth_client, invoice_factory):
    con_xml = _factura(invoice_factory, signed_xml='<ECF/>')
    resp = auth_client.get(f'/api/billing/invoices/{con_xml.id}/xml/')
    assert resp.status_code == 200
    assert resp['Content-Type'].startswith('application/xml')
    assert 'E320000000001.xml' in resp['Content-Disposition']
    assert resp.content == b'<ECF/>'

    sin_xml = _factura(invoice_factory, encf_number='E320000000002', signed_xml='')
    assert auth_client.get(f'/api/billing/invoices/{sin_xml.id}/xml/').status_code == 404


def test_url_consulta_conditionally_accepted_da_url(invoice_factory):
    assert url_consulta(_factura(invoice_factory, status='conditionally_accepted'), 'testecf')


@pytest.mark.parametrize('ambiente,inicio', [
    ('certecf', 'https://fc.dgii.gov.do/CerteCF/ConsultaTimbreFC?'),
    ('ecf', 'https://fc.dgii.gov.do/eCF/ConsultaTimbreFC?'),
])
def test_url_consulta_fc_de_certificacion_y_produccion(invoice_factory, ambiente, inicio):
    assert url_consulta(_factura(invoice_factory), ambiente).startswith(inicio)


@pytest.mark.parametrize('ambiente,inicio', [
    ('certecf', 'https://ecf.dgii.gov.do/certecf/ConsultaTimbre?'),
    ('ecf', 'https://ecf.dgii.gov.do/ecf/ConsultaTimbre?'),
])
def test_url_consulta_timbre_de_certificacion_y_produccion(invoice_factory, ambiente, inicio):
    assert url_consulta(_factura(invoice_factory, ecf_type='31'), ambiente).startswith(inicio)


def test_url_consulta_timbre_toma_la_fecha_de_emision_del_xml(invoice_factory):
    xml = '<ECF><FechaEmision>09-12-2026</FechaEmision></ECF>'
    factura = _factura(invoice_factory, ecf_type='31', signed_xml=xml)
    assert 'FechaEmision=09-12-2026' in url_consulta(factura, 'testecf')


def test_xml_sin_billing_view_da_403(api_client, user_factory, tenant_schema, invoice_factory):
    from tests.authz_helpers import cambiar_rol

    factura = _factura(invoice_factory, signed_xml='<ECF/>')
    cambiar_rol(tenant_schema, 'accountant', quitar=['billing.view'])
    api_client.force_authenticate(user=user_factory(role='accountant'))
    resp = api_client.get(f'/api/billing/invoices/{factura.id}/xml/')
    assert resp.status_code == 403 and resp.json()['required_permission'] == 'billing.view'
