"""Render de PDF con WeasyPrint y un cargador de recursos cerrado.

El contenido de los impresos viene de datos del usuario (nombres, plantillas de
contrato). Aunque se autoescapa, el fetcher es la segunda barrera: sólo sirve
archivos locales bajo ``static/printing/`` o ``MEDIA_ROOT``. Cualquier otro
esquema (http, ftp, data…) o ruta (``file:///etc/passwd``, ``..``) falla.
"""
from pathlib import Path
from urllib.parse import unquote, urlsplit
from urllib.request import url2pathname

from django.conf import settings
from django.http import HttpResponse
from django.template.loader import render_to_string
from django.utils import timezone
from weasyprint import CSS, HTML
from weasyprint.urls import URLFetcher

PRINTING_STATIC_DIR = Path(settings.BASE_DIR) / 'static' / 'printing'


def _allowed_roots():
    return (PRINTING_STATIC_DIR.resolve(), Path(settings.MEDIA_ROOT).resolve())


class SafeFetcher(URLFetcher):
    """Sólo ``file://`` bajo ``static/printing/`` o ``MEDIA_ROOT``; si no, ``ValueError``.

    WeasyPrint registra el fallo como aviso y renderiza sin el recurso.
    """

    def __init__(self):
        super().__init__(allowed_protocols=('file',), allow_redirects=False)

    def fetch(self, url, headers=None):
        parts = urlsplit(url)
        if parts.scheme.lower() != 'file' or parts.netloc not in ('', 'localhost'):
            raise ValueError(f'Recurso no permitido en un impreso: {url}')
        path = Path(url2pathname(unquote(parts.path))).resolve()
        if not any(path.is_relative_to(root) for root in _allowed_roots()):
            raise ValueError(f'Ruta fuera de static/printing y del media: {url}')
        return super().fetch(url, headers)


safe_fetcher = SafeFetcher()

# Una plantilla que lleve este atributo en <html> pide un PDF de una sola página con la
# altura justa del contenido (tickets de 80 mm: CSS no admite `size: 80mm auto`).
FIT_HEIGHT_MARKER = 'data-fit-height'
TICKET_MAX_HEIGHT_MM = 1200


def _content_height_mm(document) -> float | None:
    """Alto del contenido de la primera página (mm), midiendo la caja de <body>.

    Usa la caja de página de WeasyPrint (API interna): si cambia, devuelve None y el
    llamador conserva la altura de partida.
    """
    try:
        page = document.pages[0]._page_box
        html_box = page.children[0]
        body = html_box.children[0]
        return (body.position_y + body.margin_height() + page.margin_bottom) * 25.4 / 96
    except (AttributeError, IndexError, TypeError):
        return None


def render_pdf(template_name: str, context: dict) -> bytes:
    """Renderiza la plantilla (autoescapada) y la convierte a PDF."""
    context = {'generated_at': timezone.localtime().strftime('%d/%m/%Y %H:%M'), **context}
    html = render_to_string(template_name, context)
    doc = HTML(string=html, base_url=PRINTING_STATIC_DIR.as_uri() + '/', url_fetcher=safe_fetcher)
    if FIT_HEIGHT_MARKER not in html[:400]:
        return doc.write_pdf()
    # Ticket: se mide el contenido en una página muy alta y se vuelve a paginar a esa altura.
    tall = CSS(string=f'@page {{ size: 80mm {TICKET_MAX_HEIGHT_MM}mm !important }}')
    height = _content_height_mm(doc.render(stylesheets=[tall]))
    if height is None:
        return doc.write_pdf(stylesheets=[tall])
    fit = CSS(string=f'@page {{ size: 80mm {max(height + 2, 30):.2f}mm !important }}')
    return doc.write_pdf(stylesheets=[fit])


def pdf_response(pdf: bytes, filename: str, inline: bool = True) -> HttpResponse:
    disposition = 'inline' if inline else 'attachment'
    response = HttpResponse(pdf, content_type='application/pdf')
    response['Content-Disposition'] = f'{disposition}; filename="{filename}"'
    return response
