"""Ayudas de prueba para los impresos (PDF de WeasyPrint)."""
import io

from pypdf import PdfReader


def pdf_text(pdf: bytes) -> str:
    """Texto de todas las páginas del PDF."""
    reader = PdfReader(io.BytesIO(pdf))
    return "\n".join(page.extract_text() or "" for page in reader.pages)


def pdf_fonts(pdf: bytes) -> set[str]:
    """Nombres `BaseFont` (sin el prefijo de subconjunto) de las fuentes de todas las páginas."""
    reader = PdfReader(io.BytesIO(pdf))
    names: set[str] = set()
    for page in reader.pages:
        fonts = (page.get("/Resources") or {}).get("/Font") or {}
        for ref in fonts.values():
            base = str(ref.get_object().get("/BaseFont", ""))
            names.add(base.lstrip("/").split("+", 1)[-1])
    return names
