"""Base de impresión: render con WeasyPrint, fetcher cerrado y membrete del tenant."""
import copy
import io
from decimal import Decimal
from unittest import mock

import pytest
from djmoney.money import Money
from pypdf import PdfReader

from apps.core.printing import render as render_module
from apps.core.printing.context import letterhead
from apps.core.printing.render import pdf_response, render_pdf, safe_fetcher
from apps.core.templatetags.printing import cedula, monto

from .printing_utils import pdf_fonts, pdf_text

SMOKE = "printing/_smoke.html"


def _lh(**extra):
    base = {"name": "Financiera X", "tax_id": "", "address": "", "phone": "", "email": "",
            "logo_path": None, "initials": "FX", "primary_color": "#163300"}
    base.update(extra)
    return base


def _render(**ctx):
    ctx.setdefault("lh", _lh())
    ctx.setdefault("doc_type", "Prueba")
    ctx.setdefault("doc_number", "P-0001")
    ctx.setdefault("texto", "hola")
    ctx.setdefault("monto", Decimal("1"))
    return render_pdf(SMOKE, ctx)


def test_render_pdf_devuelve_pdf():
    assert _render()[:5] == b"%PDF-"


def test_fuentes_whyte_incrustadas():
    fonts = pdf_fonts(_render())
    assert any("Whyte" in f for f in fonts), fonts
    # WeasyPrint escribe el nombre con guiones («ABC-Whyte-Mono»)
    assert any("WhyteMono" in f.replace("-", "").replace(" ", "") for f in fonts), fonts


def test_texto_espanol():
    text = pdf_text(_render(texto="Peña «año» ¿sí?"))
    assert "Peña" in text
    assert "¿sí?" in text


def test_monto_rd():
    assert "RD$ 30,000.00" in pdf_text(_render(monto=Decimal("30000")))


def test_filtro_monto_acepta_tipos():
    assert monto(Money(1234.56, "DOP")) == "RD$ 1,234.56"
    assert monto(Decimal("1234.5")) == "RD$ 1,234.50"  # sin moneda: la por defecto de la financiera
    assert monto(1234.567) == "RD$ 1,234.57"
    assert monto(None) == "RD$ 0.00"
    assert monto("") == "RD$ 0.00"


def test_filtro_monto_usa_la_moneda_del_monto_o_la_indicada():
    assert monto(Money(1000, "USD")) == "US$ 1,000.00"
    assert monto(Money(1000, "DOP"), "USD") == "US$ 1,000.00"  # la moneda del documento manda
    assert monto(Decimal("30"), "EUR") == "€ 30.00"
    assert monto(Decimal("-30"), "EUR") == "\u2212€ 30.00"
    assert monto(Decimal("5"), "CHF") == "CHF 5.00"


def test_monto_en_otra_moneda_en_el_pdf():
    assert "US$ 1,000.00" in pdf_text(_render(monto=Money(1000, "USD")))


def test_filtro_cedula():
    assert cedula("00112345678") == "001-1234567-8"
    assert cedula("001-1234567-8") == "001-1234567-8"
    assert cedula("123") == "123"
    assert cedula(None) == ""


def test_fetcher_rechaza_remoto_y_file_ajeno():
    with pytest.raises(ValueError):
        safe_fetcher("http://evil.test/x.png")
    with pytest.raises(ValueError):
        safe_fetcher("file:///etc/passwd")
    with pytest.raises(ValueError):
        safe_fetcher("file://" + str(render_module.PRINTING_STATIC_DIR) + "/../../../etc/passwd")


def test_fetcher_sirve_estaticos_y_solo_media_declarado(tmp_path):
    css = render_module.PRINTING_STATIC_DIR / "print.css"
    assert b"--tenant-primary" in safe_fetcher(css.as_uri()).read()
    declarado = tmp_path / "firma.png"
    ajeno = tmp_path / "customer_documents" / "cedula.png"
    ajeno.parent.mkdir()
    declarado.write_bytes(b"x")
    ajeno.write_bytes(b"secreto")
    fetcher = render_module.SafeFetcher([declarado])
    resp = fetcher(declarado.as_uri())
    assert resp.read() == b"x"
    assert resp.content_type == "image/png"
    with pytest.raises(ValueError):
        fetcher(ajeno.as_uri())
    with pytest.raises(ValueError):
        safe_fetcher(declarado.as_uri())  # sin declarar -> no


def test_fetcher_no_decodifica_dos_veces(tmp_path):
    """Regresión: %252F/%252e se decodificaban dos veces al validar y una al abrir."""
    media = tmp_path / "media"
    (media / "a%2Fb").mkdir(parents=True)
    secreto = tmp_path / "secret.txt"
    secreto.write_text("secreto")
    permitido = media / "logo.png"
    permitido.write_bytes(b"x")
    fetcher = render_module.SafeFetcher([permitido])
    for url in (
        f"file://{media}/a%252Fb/../../secret.txt",
        f"file://{media}/%252e%252e/secret.txt",
        f"file://{media}/..%2Fsecret.txt",
        f"file://{media}/../secret.txt",
    ):
        with pytest.raises(ValueError):
            fetcher(url)


def test_render_pdf_media_files_declarado_se_sirve(tmp_path):
    img = tmp_path / "firma.png"
    _png(img)
    html_ctx = {"lh": _lh(), "doc_type": "P", "doc_number": "1", "texto": "x", "monto": 1}
    # El logo declarado en lh y un archivo en media_files llegan al fetcher
    otro = tmp_path / "otro.png"
    _png(otro)
    visto = []
    original = render_module.SafeFetcher.fetch

    def spy(self, url, headers=None):
        try:
            return original(self, url, headers)
        except ValueError:
            visto.append(url)
            raise

    with mock.patch.object(render_module.SafeFetcher, "fetch", spy):
        render_pdf("printing/_smoke_media.html", {**html_ctx, "img": img.as_uri(), "otro": otro.as_uri()},
                   media_files=[img])
    assert len(visto) == 1 and visto[0] == otro.as_uri()


def test_markup_de_usuario_es_texto():
    """El markup del usuario sale como texto y el fetcher del render no ve /etc/passwd."""
    original = render_module.SafeFetcher.fetch
    with mock.patch.object(render_module.SafeFetcher, "fetch", autospec=True, side_effect=original) as spy:
        pdf = _render(texto='<img src="file:///etc/passwd">')
    assert "<img" in pdf_text(pdf)
    assert not any("/etc/passwd" in str(c.args[1]) for c in spy.call_args_list)


def _tenant_copy(tenant_schema):
    """Copia en memoria: el tenant de la fixture es de sesión y no se debe mutar."""
    return copy.copy(tenant_schema)


def test_membrete_tenant_incompleto(tenant_schema):
    t = _tenant_copy(tenant_schema)
    t.tax_id = None
    t.address = None
    t.phone = None
    t.logo = None
    lh = letterhead(t)
    assert lh["tax_id"] == ""
    assert lh["address"] == ""
    assert lh["logo_path"] is None
    assert len(lh["initials"]) == 2
    assert lh["primary_color"]
    assert all(v is not None for k, v in lh.items() if k != "logo_path")
    text = pdf_text(render_pdf(SMOKE, {"lh": lh, "doc_type": "Prueba", "doc_number": "P-1",
                                       "texto": "x", "monto": 1}))
    assert "None" not in text
    assert "RNC None" not in text


def test_membrete_completo(tenant_schema):
    t = _tenant_copy(tenant_schema)
    t.tax_id = "1-31-24587-3"
    t.phone = "809-582-4410"
    t.address = "Calle 1, Santo Domingo"
    lh = letterhead(t)
    assert lh["tax_id"] == "1-31-24587-3"
    text = pdf_text(render_pdf(SMOKE, {"lh": lh, "doc_type": "Prueba", "doc_number": "P-1",
                                       "texto": "x", "monto": 1}))
    assert "RNC 1-31-24587-3" in text
    assert "Generado por CrediFlux" in text
    assert "Página 1 de 1" in text


def test_membrete_sub_lines_sin_vacios(tenant_schema):
    t = _tenant_copy(tenant_schema)
    t.tax_id, t.phone, t.address, t.email = "1-31-24587-3", "", "", "a@b.do"
    assert letterhead(t)["sub_lines"] == ["RNC 1-31-24587-3", "a@b.do"]
    t.tax_id, t.phone, t.address, t.email = "", "", "", ""
    assert letterhead(t)["sub_lines"] == []


def test_pdf_response_inline_y_attachment():
    r = pdf_response(b"%PDF-x", "recibo.pdf", inline=True)
    assert r["Content-Type"] == "application/pdf"
    assert r["Content-Disposition"] == 'inline; filename="recibo.pdf"'
    r = pdf_response(b"%PDF-x", "recibo.pdf", inline=False)
    assert r["Content-Disposition"] == 'attachment; filename="recibo.pdf"'
    assert r.content == b"%PDF-x"


def test_ticket_80mm():
    pdf = render_pdf("printing/_smoke_ticket.html", {"lh": _lh(), "doc_type": "T", "doc_number": "1",
                                                     "texto": "x", "monto": 1})
    reader = PdfReader(io.BytesIO(pdf))
    box = reader.pages[0].mediabox
    mm = 25.4 / 72
    assert len(reader.pages) == 1
    assert abs(float(box.width) * mm - 80) < 0.5
    # Alto justo del contenido (un ticket corto no sale en una hoja de 297 mm)
    assert 30 <= float(box.height) * mm < 120
    assert "RD$ 1.00" in pdf_text(pdf)


def _png(path):
    from PIL import Image
    Image.new("RGB", (8, 8), "#2d5a10").save(path)


def test_membrete_con_logo_en_media(tenant_schema, tmp_path, settings):
    settings.MEDIA_ROOT = tmp_path
    (tmp_path / "public" / "tenant_logos").mkdir(parents=True)
    _png(tmp_path / "public" / "tenant_logos" / "logo.png")
    t = _tenant_copy(tenant_schema)
    t.logo = "public/tenant_logos/logo.png"
    lh = letterhead(t)
    assert lh["logo_path"] == str((tmp_path / "public" / "tenant_logos" / "logo.png").resolve())
    pdf = render_pdf(SMOKE, {"lh": lh, "doc_type": "P", "doc_number": "1", "texto": "x", "monto": 1})
    page = PdfReader(io.BytesIO(pdf)).pages[0]
    assert len(page.images) == 1


def test_color_invalido_cae_al_default(tenant_schema):
    t = _tenant_copy(tenant_schema)
    t.primary_color = "red;} body{display:none"
    assert letterhead(t)["primary_color"] == "#163300"


def test_fuentes_de_prueba_no_se_publican_por_collectstatic():
    """Las Whyte de prueba no están licenciadas para redistribuirse: no deben ser un estático."""
    from django.contrib.staticfiles import finders

    assert finders.find("printing/fonts/ABCWhyte-Regular-Trial.woff2") is None
    assert finders.find("printing/fonts.css") is None
    assert (render_module.PRINTING_STATIC_DIR / "fonts" / "ABCWhyte-Regular-Trial.woff2").is_file()
    # y el render las sigue incrustando
    assert any("Whyte" in f for f in pdf_fonts(_render()))


def test_fetcher_sirve_png_incrustado_y_rechaza_otros_data_uri():
    import base64

    png = base64.b64encode(b'\x89PNG\r\n\x1a\n').decode()
    respuesta = safe_fetcher(f'data:image/png;base64,{png}')
    assert respuesta.read() == b'\x89PNG\r\n\x1a\n'
    with pytest.raises(ValueError):
        safe_fetcher(f'data:image/svg+xml;base64,{png}')
    with pytest.raises(ValueError):
        safe_fetcher('data:text/html;base64,PGI+')
    with pytest.raises(ValueError):
        safe_fetcher('data:image/png;base64,@@@')


def _qr_png(texto='https://ecf.dgii.gov.do/ecf/ConsultaTimbre?RncEmisor=131000002'):
    import qrcode

    qr = qrcode.QRCode(box_size=6, border=1, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(texto)
    qr.make(fit=True)
    salida = io.BytesIO()
    qr.make_image(fill_color='black', back_color='white').save(salida, format='PNG')
    return salida.getvalue()


def test_fetcher_rechaza_svg_bajo_el_prefijo_png():
    """I8: el prefijo `data:image/png` no basta; los bytes deben empezar con la firma PNG."""
    import base64

    svg = base64.b64encode(b'<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>')
    with pytest.raises(ValueError):
        safe_fetcher(f'data:image/png;base64,{svg.decode()}')


def test_fetcher_rechaza_png_de_mas_de_64_kb():
    import base64

    grande = b'\x89PNG\r\n\x1a\n' + b'\x00' * (render_module.PNG_INCRUSTADO_MAX)
    with pytest.raises(ValueError):
        safe_fetcher(f'data:image/png;base64,{base64.b64encode(grande).decode()}')


def test_fetcher_acepta_el_qr_real_del_recibo():
    import base64

    png = _qr_png()
    assert len(png) <= render_module.PNG_INCRUSTADO_MAX
    assert safe_fetcher(f'data:image/png;base64,{base64.b64encode(png).decode()}').read() == png
