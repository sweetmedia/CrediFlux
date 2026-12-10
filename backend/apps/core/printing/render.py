"""Render de PDF con WeasyPrint y un cargador de recursos cerrado.

El contenido de los impresos viene de datos del usuario (nombres, plantillas de
contrato). Aunque se autoescapa, el fetcher es la segunda barrera: sólo sirve
archivos locales bajo ``assets/`` y los archivos de media que el render declara. Cualquier otro
esquema (http, ftp, data… salvo imágenes PNG en base64 con la firma PNG y de 64 KB como mucho) o ruta
(``file:///etc/passwd``, ``..``) falla.
"""
import base64
import io
import mimetypes
from collections.abc import Iterable
from pathlib import Path
from urllib.parse import unquote, urlsplit

from django.http import HttpResponse
from django.template.loader import render_to_string
from django.utils import timezone
from weasyprint import CSS, HTML
from weasyprint.urls import URLFetcher, URLFetcherResponse

PNG_DATA_URI_PREFIX = 'data:image/png;base64,'
PNG_FIRMA = b'\x89PNG\r\n\x1a\n'
PNG_INCRUSTADO_MAX = 64 * 1024  # bytes ya decodificados; el QR del recibo pesa ~1 KB
PRINTING_STATIC_DIR = Path(__file__).resolve().parent / 'assets'


class SafeFetcher(URLFetcher):
    """Sólo ``file://`` bajo ``assets/`` o los archivos de media declarados.

    El media del render es una lista cerrada de archivos exactos (logo, firmas), no todo
    ``MEDIA_ROOT`` (que guarda los archivos de todos los tenants). Cualquier otra cosa
    lanza ``ValueError``; WeasyPrint lo registra como aviso y renderiza sin el recurso.

    La ruta se decodifica una sola vez, se valida resuelta y el archivo se abre desde esa
    misma ruta: lo que se comprueba es lo que se lee.
    """

    def __init__(self, media_files=()):
        super().__init__(allowed_protocols=('file',), allow_redirects=False)
        self._static_root = PRINTING_STATIC_DIR.resolve()
        self._media = frozenset(Path(f).resolve() for f in media_files if f)

    def fetch(self, url, headers=None):
        if url.startswith(PNG_DATA_URI_PREFIX):
            # Imagen PNG incrustada (p. ej. el QR del comprobante): sin red ni disco. Se exige la firma PNG
            # (otro formato, como un SVG con referencias, no pasa por el prefijo) y un tope de 64 KB decodificados.
            codificado = url[len(PNG_DATA_URI_PREFIX):]
            if len(codificado) > (PNG_INCRUSTADO_MAX * 4) // 3 + 4:
                raise ValueError('Imagen incrustada demasiado grande para un impreso')
            try:
                datos = base64.b64decode(codificado, validate=True)
            except ValueError as exc:
                raise ValueError('Imagen incrustada no válida en un impreso') from exc
            if len(datos) > PNG_INCRUSTADO_MAX or not datos.startswith(PNG_FIRMA):
                raise ValueError('Imagen incrustada no válida en un impreso')
            return URLFetcherResponse(url, io.BytesIO(datos), {'Content-Type': 'image/png'})
        parts = urlsplit(url)
        if parts.scheme.lower() != 'file' or parts.netloc not in ('', 'localhost'):
            raise ValueError(f'Recurso no permitido en un impreso: {url}')
        path = Path(unquote(parts.path)).resolve()
        if not (path.is_relative_to(self._static_root) or path in self._media):
            raise ValueError(f'Archivo no declarado para este impreso: {url}')
        if not path.is_file():
            raise ValueError(f'No es un archivo: {url}')
        mime = mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
        return URLFetcherResponse(path.as_uri(), path.open('rb'), {'Content-Type': mime})


safe_fetcher = SafeFetcher()  # sin media: sólo los estáticos de impresión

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


def render_pdf(template_name: str, context: dict, media_files: Iterable[str | Path] = ()) -> bytes:
    """Renderiza la plantilla (autoescapada) y la convierte a PDF.

    ``media_files``: archivos de media exactos que el documento puede cargar (firmas…);
    el logo del membrete (``context['lh']['logo_path']``) se incluye solo.
    """
    logo = (context.get('lh') or {}).get('logo_path')
    fetcher = SafeFetcher([*media_files, *([logo] if logo else [])])
    context = {'generated_at': timezone.localtime().strftime('%d/%m/%Y %H:%M'), **context}
    html = render_to_string(template_name, context)
    doc = HTML(string=html, base_url=PRINTING_STATIC_DIR.as_uri() + '/', url_fetcher=fetcher)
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
    response['Cache-Control'] = 'no-store'
    return response
