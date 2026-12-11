"""URL de consulta de timbre de la DGII (la que lleva el QR del comprobante).

Mismo formato que el generador de QR de NexConnect (`api/cert/builders/ri.py::build_qr_url`):
- E32 por menos de RD$250,000: consulta de facturas de consumo (host `fc`), solo 4 parámetros;
- el resto: consulta de timbre, con comprador (si lo hay), fecha de emisión y `FechaFirma`.
La fecha de firma se escribe tal cual está en el XML firmado (UTC, `dd-MM-yyyy HH:mm:ss`) y los espacios
van como `%20`; la DGII la coteja letra a letra.
"""
from decimal import Decimal
from urllib.parse import quote

from lxml import etree

from apps.billing.constants import DGII_BASE_URLS, DGII_FC_BASE_URLS

ESTADOS_ACEPTADOS = ('accepted', 'conditionally_accepted')
UMBRAL_FACTURA_CONSUMO = Decimal('250000')
# Ruta de la consulta de facturas de consumo por ambiente (la DGII distingue mayúsculas en estos).
_RUTA_FC = {'ecf': '/eCF/ConsultaTimbreFC', 'certecf': '/CerteCF/ConsultaTimbreFC', 'testecf': '/testecf/ConsultaTimbreFC'}
_HOST_FC = 'https://fc.dgii.gov.do'


def fecha_firma_del_xml(xml: str | bytes | None) -> str | None:
    """Texto de `<FechaHoraFirma>` del XML firmado, o `None` si no hay o no se puede leer."""
    if not xml:
        return None
    return _texto_del_xml(xml, 'FechaHoraFirma')


def _texto_del_xml(xml, etiqueta: str) -> str | None:
    if not xml:
        return None
    if isinstance(xml, str):
        xml = xml.strip().encode('utf-8')
    try:
        raiz = etree.fromstring(xml, etree.XMLParser(resolve_entities=False, no_network=True))
    except etree.XMLSyntaxError:
        return None
    nodo = raiz.find(f'.//{{*}}{etiqueta}')
    texto = (nodo.text or '').strip() if nodo is not None else ''
    return texto or None


def fecha_firma_de(invoice) -> str | None:
    """La fecha de firma del comprobante: la guardada al aplicar la respuesta del proveedor o la del XML."""
    respuesta = invoice.dgii_response if isinstance(invoice.dgii_response, dict) else {}
    return respuesta.get('fecha_firma') or fecha_firma_del_xml(invoice.signed_xml)


def _ambiente(ambiente):
    if ambiente:
        return ambiente
    from django.db import connection
    valor = getattr(connection.tenant, 'dgii_environment', None)
    if valor is None:
        # Dentro de `schema_context` (tareas) `connection.tenant` es un FakeTenant sin ese campo: se lee del
        # tenant real, para que un tenant de producción no salga con la consulta de pruebas.
        from apps.tenants.models import Tenant
        valor = (Tenant.objects.filter(schema_name=connection.schema_name)
                 .values_list('dgii_environment', flat=True).first())
    return valor or 'testecf'


def url_consulta(invoice, ambiente: str | None = None) -> str | None:
    """URL de consulta del comprobante en la DGII, o `None` si aún no está aceptado o falta e-NCF o código."""
    if invoice.status not in ESTADOS_ACEPTADOS or not invoice.encf_number or not invoice.security_code:
        return None
    ambiente = _ambiente(ambiente)
    if ambiente not in DGII_BASE_URLS:
        ambiente = 'testecf'
    total = invoice.total.amount
    monto = f'{total:.2f}'
    if str(invoice.ecf_type) == '32' and total < UMBRAL_FACTURA_CONSUMO:
        pares = [
            ('RncEmisor', invoice.emisor_rnc), ('ENCF', invoice.encf_number),
            ('MontoTotal', monto), ('CodigoSeguridad', invoice.security_code),
        ]
        # `testecf` y `certecf`/`ecf` salen de las constantes; la ruta exacta es la que publica la DGII.
        base = f'{DGII_FC_BASE_URLS["testecf"]}/ConsultaTimbreFC' if ambiente == 'testecf' \
            else _HOST_FC + _RUTA_FC[ambiente]
    else:
        fecha_firma = fecha_firma_de(invoice)
        if not fecha_firma:
            return None
        pares = [('RncEmisor', invoice.emisor_rnc)]
        # Sin comprador el par se omite: vacío, el portal responde «No fue encontrada la factura».
        if invoice.comprador_rnc:
            pares.append(('RncComprador', invoice.comprador_rnc))
        pares += [
            ('ENCF', invoice.encf_number), ('FechaEmision', _texto_del_xml(invoice.signed_xml, 'FechaEmision') or invoice.issue_date.strftime('%d-%m-%Y')),
            ('MontoTotal', monto), ('FechaFirma', fecha_firma), ('CodigoSeguridad', invoice.security_code),
        ]
        base = f'{DGII_BASE_URLS[ambiente]}/ConsultaTimbre'
    return base + '?' + '&'.join(f'{k}={quote(str(v), safe=":")}' for k, v in pares)
