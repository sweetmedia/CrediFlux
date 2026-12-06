# Impresos de CrediFlux con WeasyPrint — diseño

Fecha: 2026-12-05 · Rama: `feat/impresos` (desde `feat/f3-pagos`, 731d972)

## Intención

Los impresos diseñados en el canvas «CrediFlux — Pantallas V1», página «12 · Impresos»
(prototipos `design-prototypes/print-*.html` + `ds/print.css`, 21-oct), nunca llegaron al
código. Hoy el backend dibuja 4 PDFs a mano con ReportLab (`apps/loans/reports.py`,
`apps/loans/utils_pdf.py`) que no se parecen al diseño: Juan abrió un recibo y no era el
del canvas. El objetivo es que lo que la app imprime y envía sea lo diseñado.

## Metas

- Los PDFs del sistema salen de plantillas HTML/CSS portadas de los prototipos, convertidas
  a PDF en el servidor con WeasyPrint. Un solo origen por documento para vista previa,
  descarga, adjunto de WhatsApp/correo e impresión.
- Membrete por tenant: nombre, RNC, dirección, teléfono, `logo` y `primary_color`
  (`apps.tenants` → `Tenant`), como en el membrete `.lh` del prototipo.
- Fuentes del diseño: ABC Whyte, ABC Whyte Mono y EB Garamond (contrato), incrustadas
  en el PDF. Dancing Script no se usa (ver Firmas).
- Montos siempre en RD$ (regla del proyecto).

## No-metas

- Impresión directa ESC/POS a impresoras térmicas. El ticket de 80 mm es un PDF de 80 mm
  de ancho que se imprime desde el navegador/visor.
- Impresos de la constructora (`feat/constructora`, `printouts.py`): se migran cuando esa
  rama se una; la base que se construye aquí debe servirles sin cambios.
- Editor visual de impresos o personalización por tenant más allá de logo y color.
- Reportes de cobranza que hoy imprime el frontend con `window.print()`.

## Anti-metas

- Un PDF que no se parece al canvas (lo que pasa hoy).
- Dos versiones del mismo documento (una HTML y otra ReportLab) que divergen.
- Cambiar montos, reparto de pagos o permisos: las cifras salen de los mismos servicios y
  campos que usan hoy los reportes ReportLab; esto es solo presentación.
- Romper las URLs actuales (`receipt-pdf`, `receipt-preview`, `statement-pdf`,
  balance de cuotas, `download_pdf`/`view_pdf` de contrato) ni sus tests de seguridad
  (`test_security_pdf.py`, autorización).

## Restricciones

- django-tenants: el render corre en el schema del tenant; logo y fuentes se resuelven
  sin peticiones HTTP externas (WeasyPrint con `url_fetcher` restringido a archivos
  locales/media del tenant: nada de SSRF por contenido del usuario).
- Contenido del contrato viene de plantillas editables por el usuario: se autoescapa.
- La imagen `docker/backend/Dockerfile` necesita las librerías de sistema de WeasyPrint
  (pango, harfbuzz, fontconfig…). Despliegue en el VPS y luego Sevalla con esa imagen.
- Dependencia con uv: `uv add weasyprint`.

## Enfoques considerados

- **A. Plantillas HTML + WeasyPrint en el servidor — elegido por Juan.** Fiel al canvas,
  un origen para todo, soporta tamaño de página de 80 mm. Costo: librerías de sistema en
  Docker.
- B. Seguir con ReportLab y redibujar: sin dependencias, pero nunca fiel y cada cambio
  del canvas es rehacer coordenadas — es lo que ya falló.
- C. Páginas de impresión en el frontend con `print.css`: fiel y rápido, pero sin PDF en
  servidor para WhatsApp/correo; obligaría a mantener ReportLab en paralelo.

## Decisiones de Juan

- Enfoque A (WeasyPrint).
- **Fuentes: ABC Whyte desde ya** en los PDFs, sabiendo que el paquete es de prueba y el
  PDF lleva la fuente incrustada. La familia se define en un solo lugar del CSS de
  impresión para poder cambiarla.

## Diseño

**Estructura.** Un módulo compartido (propuesta: `apps/core/printing/`) con:
- `render_pdf(template, context, request=None) -> bytes` sobre WeasyPrint, con
  `url_fetcher` que solo sirve `apps/core/printing/assets/` y el media del tenant.
- `templates/printing/base.html` (A4/carta/media carta según documento) y
  `base_thermal.html` (`@page { size: 80mm auto }`), membrete `_letterhead.html`,
  pie con folio y fecha de emisión.
- `apps/core/printing/assets/print.css` portado de `design-prototypes/ds/print.css` + los tokens
  que use (`branding/tokens.css`, `ds/tokens.css`), sin el «escritorio» de la maqueta
  (`body.print-desk`, `.desk__*`).
- `apps/core/printing/assets/fonts/` con los .woff2/.otf de Whyte, Whyte Mono, EB Garamond,
  Dancing Script, declarados con `@font-face`.

**Documentos, en orden de entrega.**
1. Base: dependencia, Dockerfile, `render_pdf`, CSS, membrete, test de humo.
2. Los 4 que existen, sustituyendo ReportLab detrás de las mismas URLs:
   recibo de pago (carta/media carta + ticket 80 mm), estado de cuenta, balance de
   cuotas, contrato (+ pagaré).
3. Los nuevos con datos ya disponibles: tabla de amortización, intimación
   (de `backend/MODELO_CONTRATO_INTIMACION.md`), cierre de caja, y los tickets 80 mm
   restantes (cierre de caja, cierre de jornada, balance, desembolso, compromiso de pago).
   Cada uno con su endpoint; el que no tenga datos suficientes se reporta y se deja fuera.
4. Retirar `reports.py`/`utils_pdf.py` cuando nada los use.

**Frontend.** Los botones que hoy abren `receipt-pdf` siguen igual. Para los documentos
nuevos, botón de descarga/vista en la pantalla correspondiente (préstamo, pago, caja),
con las clases cf-* del DS.

**Pruebas.** Por documento: el endpoint responde `application/pdf`, el texto extraído
contiene las cifras esperadas (cliente, montos RD$, número), las fuentes incrustadas son
Whyte, y los tests de autorización existentes siguen pasando. Comparación visual con el
prototipo hecha a ojo (captura del PDF junto al canvas) antes de cerrar cada documento.

**Recibo de pago — formato (decisión de Juan).** `receipt-pdf`/`receipt-preview` aceptan
`?formato=media-carta|ticket`; sin parámetro devuelven **media carta**, así los llamadores
actuales (frontend, WhatsApp) no cambian. El botón de imprimir recibo del frontend ofrece
las dos opciones. Sin campo nuevo por tenant.

**Contrato — mapeo del texto (decisión del diseñador, corregible).** `Contract.content`
sigue siendo texto plano; no cambia el formato de `ContractTemplate` ni el editor. El
render aplica reglas sobre el texto ya escapado: línea en MAYÚSCULAS sola → `<h2>`;
párrafo que empieza con ordinal («PRIMERO:», «1.», «PRIMERA:») → cláusula `.cl` con el
ordinal en `<b>`; montos «RD$ …» → negrita. Lo que no encaja queda como párrafo `.legal`.
Un editor con marcado queda como trabajo aparte.

**Pagaré (decisión del diseñador).** Es un `Contract` de su propia plantilla
(`contract_templates/pagare_notarial_codeudor.txt`, `includes_signatures=True`): sale como
documento propio con sus líneas de firma y sin el bloque genérico. No se inventa texto legal.

**Firmas (decisión del diseñador).** Firmado → imágenes guardadas
(`customer_signature`, `officer_signature`). Sin firmar → línea en blanco, nombre impreso
debajo y recuadro de huella. **Nunca** se pinta el nombre en Dancing Script como si fuera
una firma. Tercer bloque para el garante si el préstamo lo tiene.

**Balance de cuotas (decisión del diseñador).** Sin prototipo de página: la URL actual
devuelve carta con el estilo general (membrete + tabla `.pt` como el estado de cuenta);
la variante ticket «Consulta de balance» de `print-thermal.html` va con
`?formato=ticket`.

## Queda al constructor

- Nombres exactos de módulo, plantillas y endpoints nuevos.
- Cómo portar los tokens CSS (copiar el subconjunto necesario está bien).
- Qué tamaño de papel lleva cada documento, tomándolo del prototipo.
