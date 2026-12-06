# Personalización de Reportes PDF

Los PDF de CrediFlux se generan con WeasyPrint a partir de plantillas HTML y CSS.

## Dónde está cada cosa

```
backend/apps/core/printing/
  render.py          render_pdf(plantilla, contexto) -> bytes (WeasyPrint) y el cargador de recursos cerrado
  context.py         letterhead(tenant): datos del membrete (nombre, RNC, logo, color, iniciales)
  assets/            print.css, fonts.css y fonts/ (fuera de STATICFILES_DIRS: no se publican)
backend/templates/printing/
  base.html          carta / media carta con membrete y pie
  base_ticket.html   ticket de 80 mm
  loans/, cashbox/   una plantilla HTML por documento
backend/apps/loans/printing/*.py y backend/apps/cashbox/printing.py
                     una función por documento que arma el contexto (los montos vienen de los servicios, no de la plantilla)
```

Documentos: recibo (media carta o ticket), estado de cuenta, balance de cuotas (carta o ticket), tabla de
amortización, contrato, intimación de pago, comprobante de desembolso, compromiso de pago y cierre de caja
(carta o ticket). Las URLs de descarga y de vista previa no cambian; el formato se elige con `?formato=`.

## Qué se puede personalizar

- **Logo, nombre, RNC, teléfono, dirección y color:** salen del tenant (Admin, configuración del tenant). El
  color debe ser `#rrggbb`; si no, se usa el verde por defecto. Sin logo, el membrete usa las iniciales.
- **Estilos:** `assets/print.css` (tokens `--ink`, `--tenant-primary`, tamaños, tablas, sellos, firmas).
- **Fuentes:** se declaran una sola vez en `assets/fonts.css` (`--font-display`, `--font-body`, `--font-mono`,
  `--font-legal`). Las ABC Whyte son de prueba: no las muevas a `static/` ni las publiques.
- **Textos y disposición:** la plantilla HTML del documento en `templates/printing/`.
- **Contratos e intimación:** el texto legal vive en las plantillas de contrato del tenant y en
  `apps/loans/contract_templates/intimacion.txt`; sólo se sustituyen las variables `{{...}}`.

## Crear un documento nuevo

1. Plantilla en `templates/printing/<app>/mi_documento.html` que extienda `printing/base.html` (carta) o
   `printing/base_ticket.html` (80 mm; el alto se ajusta al contenido).
2. Una función que arme el contexto con `letterhead(connection.tenant)`, `doc_type` y `doc_number`, y llame a
   `render_pdf('printing/...', contexto)`. Reutiliza los servicios de montos (por ejemplo `atajos` de
   `payment_allocation`) en vez de recalcular en la plantilla.
3. Una vista que devuelva el PDF con `Content-Disposition` (`attachment` para descargar, `inline` para vista
   previa) y su permiso en `permission_codes`.
4. Un test que lea el texto del PDF (`apps.core.tests.printing_utils.pdf_text`).

## Seguridad

Las plantillas autoescapan los datos del usuario. El cargador de WeasyPrint sólo sirve archivos de `assets/` y
los archivos de media que el render declara (logo y firmas): nada remoto ni fuera de esa lista. No marques como
seguro (`|safe`, `mark_safe`) texto que venga de un cliente, préstamo o plantilla.

## Pruebas

```bash
docker compose exec backend pytest apps/core/tests/test_printing.py apps/loans/tests/test_printing_*.py apps/cashbox/tests/test_printing_close.py
```
