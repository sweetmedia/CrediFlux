"""Base de impresión: render con WeasyPrint, fetcher cerrado y membrete del tenant."""
import copy
import io
from decimal import Decimal
from unittest import mock

import pytest
from django.conf import settings
from djmoney.money import Money
from pypdf import PdfReader

from apps.core.printing import render as render_module
from apps.core.printing.context import letterhead
from apps.core.printing.render import pdf_response, render_pdf, safe_fetcher
from apps.core.templatetags.printing import cedula, rd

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


def test_filtro_rd_acepta_tipos():
    assert rd(Money(1234.56, "DOP")) == "RD$ 1,234.56"
    assert rd(Decimal("1234.5")) == "RD$ 1,234.50"
    assert rd(1234.567) == "RD$ 1,234.57"
    assert rd(None) == "RD$ 0.00"
    assert rd("") == "RD$ 0.00"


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


def test_fetcher_acepta_estaticos_y_media(tmp_path, settings):
    css = render_module.PRINTING_STATIC_DIR / "print.css"
    assert b"--tenant-primary" in safe_fetcher(css.as_uri()).read()
    settings.MEDIA_ROOT = tmp_path
    img = tmp_path / "logo.png"
    img.write_bytes(b"x")
    resp = safe_fetcher(img.as_uri())
    assert resp.read() == b"x"


def test_markup_de_usuario_es_texto():
    with mock.patch.object(render_module, "safe_fetcher", wraps=safe_fetcher) as spy:
        pdf = _render(texto='<img src="file:///etc/passwd">')
    assert "<img" in pdf_text(pdf)
    assert not any("/etc/passwd" in str(c.args[0]) for c in spy.call_args_list)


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
