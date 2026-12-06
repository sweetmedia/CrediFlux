# Impresos con WeasyPrint — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que los PDFs de CrediFlux salgan de plantillas HTML portadas de los prototipos del canvas («12 · Impresos»), renderizadas con WeasyPrint, en lugar de ReportLab dibujado a mano.

**Architecture:** Un paquete `apps/core/printing/` con `render_pdf()` (WeasyPrint + `url_fetcher` cerrado), plantillas Django bajo `templates/printing/` y CSS/fuentes bajo `apps/core/printing/assets/`. Cada documento es una plantilla + una función que arma su contexto con los mismos campos que hoy usa `apps/loans/reports.py`. Las URLs existentes no cambian; solo cambia qué genera el PDF.

**Tech Stack:** Django/DRF, django-tenants, WeasyPrint, pypdf (solo tests), pytest-django, React/Vite (botones).

**Spec:** `docs/superpowers/specs/2026-12-05-impresos-weasyprint-design.md` (léelo antes de cada tarea).

**Worktree / rama:** `/Users/JuanPerez/Documents/Django Projects/CrediFlux-v2-impresos`, rama `feat/impresos` (desde `feat/f3-pagos`). Tests: `docker compose exec backend pytest …` desde ese worktree, o `cd backend && uv run pytest …`.

**Prototipos:** `design-prototypes/print-receipt.html`, `print-thermal.html`, `print-statement.html`, `print-amortization.html`, `print-contract.html`, `print-intimacion.html`, `print-cashbox-close.html`, y `design-prototypes/ds/print.css` (+ `ds/tokens.css`, `branding/tokens.css`). Versión más reciente en `../CrediFlux-v2-design/design-prototypes/` si difiere.

## Global Constraints

- Montos siempre `RD$ 1,234.56` (símbolo RD$, separador de miles «,», 2 decimales). Ningún «USD» ni «$» suelto.
- Fuentes: ABC Whyte (Regular/Medium/Bold/Black) y ABC Whyte Mono, incrustadas en el PDF; EB Garamond en el cuerpo `.legal` del contrato y la intimación. La familia se declara **una sola vez** en `apps/core/printing/assets/fonts.css` (variables `--font-display`, `--font-body`, `--font-mono`, `--font-legal`).
- **No** se usa Dancing Script ni ninguna fuente cursiva para simular firmas.
- Nada de recursos remotos: el `url_fetcher` solo sirve `apps/core/printing/assets/` y archivos del storage de media del tenant (logo, firmas). Todo lo demás lanza error y no se descarga.
- Texto de usuario (nombres, contenido de contrato, referencias) siempre autoescapado por Django; nada de `|safe` sobre datos del usuario.
- URLs existentes intactas: `customers/{id}/statement-pdf|statement-preview`, `loans/{id}/balance_report`, `payments/{id}/receipt-pdf|receipt-preview`, `contracts/{id}/download_pdf|view_pdf`. Mismos permisos y mismo `Content-Disposition`/nombres de archivo.
- `?formato=media-carta|ticket` en recibo y balance; sin parámetro → recibo media carta, balance carta. Valor inválido → 400.
- No se toca cálculo de montos, reparto de pagos ni permisos.
- La dependencia `reportlab` se queda en `pyproject.toml` (la usa `feat/constructora`); solo se borra el código ReportLab de `apps/loans`.
- Commits en español, estilo del repo (`feat(impresos): …`), con la línea `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Markup en datos del usuario** (nombre de cliente `<a href=…>`, contrato con `<img src="file:///etc/passwd">`): debe salir como texto literal y no cargar nada → test en Task 1 (fetcher) y Task 5 (contrato).
2. **Tenant incompleto** (sin logo, sin RNC, sin dirección): el membrete no muestra «RNC None» ni huecos; el logo cae a las iniciales en el recuadro `.lh__logo` → test en Task 1.
3. **Pago sin cuota ni reparto** (pago antiguo sin `allocations`, préstamo sin cronograma): el recibo se genera y dice «Aplicación general» → test en Task 2 (se conserva `test_recibo_sin_cronograma_sigue_igual`).
4. **Contrato largo** (más de 2 páginas): pagina sin cortar cláusulas a mitad de línea de firma, con folio «Página X de Y» en el pie → test en Task 5.
5. **Caracteres del español** (ñ, á, «», ¿) en Whyte: se ven y se extraen bien del PDF → test en Task 1.

---

### Task 1: Base de impresión (dependencia, Docker, render, membrete, CSS, fuentes)

**Files:**
- Modify: `backend/pyproject.toml`, `backend/uv.lock` (`uv add weasyprint`; `uv add --dev pypdf`)
- Modify: `docker/backend/Dockerfile` (apt: `libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz0b libharfbuzz-subset0 fontconfig shared-mime-info`)
- Create: `backend/apps/core/printing/__init__.py`, `render.py`, `context.py`
- Create: `backend/apps/core/templatetags/printing.py`
- Create: `backend/templates/printing/base.html`, `base_ticket.html`, `_letterhead.html`, `_footer.html`
- Create: `backend/apps/core/printing/assets/print.css`, `fonts.css`, `fonts/*`
- Create: `backend/apps/core/tests/test_printing.py`, `backend/apps/core/tests/printing_utils.py`

**Interfaces:**
- Produces:
  - `render_pdf(template_name: str, context: dict) -> bytes` en `apps/core/printing/render.py`. Usa `django.template.loader.render_to_string`, `weasyprint.HTML(string=…, base_url=<static/printing dir>, url_fetcher=safe_fetcher).write_pdf()`.
  - `safe_fetcher(url: str) -> dict` en el mismo archivo: acepta solo `file://` bajo `apps/core/printing/assets/` o bajo `MEDIA_ROOT`; cualquier otro esquema/ruta → `ValueError`.
  - `pdf_response(pdf: bytes, filename: str, inline: bool) -> HttpResponse` (`application/pdf`, `Content-Disposition: inline|attachment; filename="…"`).
  - `letterhead(tenant) -> dict` en `context.py`: claves `name`, `tax_id`, `address`, `phone`, `email`, `logo_path` (ruta de archivo o `None`), `initials` (2 letras), `primary_color` (default `#163300`). Valores vacíos → `""`, nunca `None`.
  - Filtro `{% load printing %}` → `{{ value|rd }}` → `"RD$ 1,234.56"` (acepta `Money`, `Decimal`, `float`, `None` → `"RD$ 0.00"`). Filtro `|cedula` → `XXX-XXXXXXX-X` si tiene 11 dígitos.
  - Plantillas: `printing/base.html` con bloques `page_size` (default `letter`), `title`, `content`; incluye `_letterhead.html` (recibe `lh`, `doc_type`, `doc_number`) y `_footer.html` («Generado por CrediFlux — dd/mm/aaaa hh:mm · Página X de Y» con `counter(page)`/`counter(pages)`). `printing/base_ticket.html`: `@page { size: 80mm auto; margin: 4mm }`, mismo contexto `lh`.
  - `printing_utils.pdf_text(pdf: bytes) -> str` (pypdf, todas las páginas) y `pdf_fonts(pdf: bytes) -> set[str]` (nombres `BaseFont` de todas las páginas) para los tests de todas las tareas.

- [ ] **Step 1: Write the failing tests** en `apps/core/tests/test_printing.py`, usando una plantilla de prueba `templates/printing/_smoke.html` (extiende `base.html`, muestra `{{ texto }}` y `{{ monto|rd }}`):
  - `test_render_pdf_devuelve_pdf`: `render_pdf(...)[:5] == b"%PDF-"`.
  - `test_fuentes_whyte_incrustadas`: algún nombre de `pdf_fonts(pdf)` contiene `"Whyte"` y alguno `"WhyteMono"` (o `"Whyte Mono"`, según el nombre interno).
  - `test_texto_espanol`: con `texto="Peña «año» ¿sí?"` → `"Peña" in pdf_text(pdf)` y `"¿sí?" in pdf_text(pdf)`.
  - `test_monto_rd`: `monto=Decimal("30000")` → `"RD$ 30,000.00" in pdf_text(pdf)`.
  - `test_fetcher_rechaza_remoto_y_file_ajeno`: `safe_fetcher("http://evil.test/x.png")` y `safe_fetcher("file:///etc/passwd")` lanzan `ValueError`.
  - `test_markup_de_usuario_es_texto`: `texto='<img src="file:///etc/passwd">'` → el PDF contiene `"<img"` como texto y `safe_fetcher` no fue llamado con `/etc/passwd` (mock con `wraps`).
  - `test_membrete_tenant_incompleto` (fixture `tenant_schema`, tenant con `tax_id=None`, `address=None`, sin `logo`): `letterhead(t)["tax_id"] == ""`, `logo_path is None`, `initials` de 2 letras; el PDF no contiene `"None"` ni `"RNC None"`.
  - `test_pdf_response_inline_y_attachment`.

- [ ] **Step 2: Run tests, verify they fail**
  Run: `docker compose exec backend pytest apps/core/tests/test_printing.py -v` → FAIL (`ModuleNotFoundError: apps.core.printing` / weasyprint no instalado).

- [ ] **Step 3: Dependencias y Docker.** `uv add weasyprint` y `uv add --dev pypdf` en `backend/`; agregar los paquetes apt al `RUN apt-get` existente del Dockerfile; `docker compose build backend celery celery-beat`.

- [ ] **Step 4: Fuentes.** Copiar a `backend/apps/core/printing/assets/fonts/` los `.woff2` de Whyte de `frontend/app/fonts/` (`ABCWhyte-{Regular,Medium,Bold,Black}-Trial.woff2`, `ABCWhyteMonoInktrapVariable-Trial.woff2`). Si WeasyPrint no aplica bien el peso de la variable mono (comprobar el test de fuentes y un vistazo al PDF), usar los `.otf` estáticos de Whyte Mono del paquete oficial `/Users/JuanPerez/Documents/NexConnect Solutions/Crediflux/Fonts/ABC Whyte/`. EB Garamond (OFL): **pedir a Juan permiso para descargarla** de Google Fonts (archivo y tamaño) antes de bajarla; se necesita para Task 5 y 7. `fonts.css` con los `@font-face` y las 4 variables.

- [ ] **Step 5: Implementar** `render.py`, `context.py`, filtros, plantillas base y `print.css` portado de `ds/print.css`: copiar las reglas de documento (`.lh*`, `.eb`, `.mono`, `.amt`, `.big`, `.pt*`, `.legal*`, `.doc-title`, `.doc-sub`, `.sig*` salvo `.sig__drawn`) y los tokens que usen; **no** copiar `body.print-desk` ni `.desk__*` (son la mesa de la maqueta). `.lh__logo` usa `var(--tenant-primary)` = `lh.primary_color`.

- [ ] **Step 6: Run tests, verify they pass** (mismo comando) → PASS.

- [ ] **Step 7: Commit** `feat(impresos): base de impresión con WeasyPrint (render con fetcher cerrado, membrete del tenant, CSS del canvas y fuentes Whyte)`.

---

### Task 2: Recibo de pago (media carta y ticket 80 mm)

**Files:**
- Create: `backend/apps/loans/printing/__init__.py`, `backend/apps/loans/printing/receipt.py`
- Create: `backend/templates/printing/loans/receipt_half_letter.html`, `receipt_ticket.html`
- Modify: `backend/apps/loans/views.py:1659-1685` (`receipt_pdf`, `receipt_preview`)
- Modify: `backend/apps/loans/tests/test_payment_receipt_f3b.py` (pasar de texto ReportLab a `pdf_text`)

**Interfaces:**
- Consumes: `render_pdf`, `pdf_response`, `letterhead`, `|rd`, `|cedula`, `pdf_text` (Task 1).
- Produces: `receipt_context(payment) -> dict` y `render_receipt(payment, formato: str = "media-carta") -> bytes` en `apps/loans/printing/receipt.py`; `formato ∈ {"media-carta", "ticket"}`, otro → `ValueError`. Helper compartido `parse_formato(request, default: str, allowed: set[str]) -> str` en `apps/loans/printing/__init__.py` que lanza `ValidationError` (→ 400).

- [ ] **Step 1: Reescribir los tests** de `test_payment_receipt_f3b.py` que llaman `PaymentReceiptReport(...).generate()` para usar `pdf_text(render_receipt(pago))` con las mismas aserciones de cifras (`'RD$ 30,000.00'`, «Cuota 3», «Cuota 4», «TOTAL», «Nuevo balance», nota de reparto). La aserción de octal `\\267` pasa a `"Cuota 3 · mora" in texto`. Agregar:
  - `test_recibo_ticket`: `render_receipt(pago, "ticket")` → página de 80 mm de ancho (`pypdf` `mediabox.width ≈ 226.8 pt ± 1`) y contiene el número de recibo y el total.
  - `test_receipt_pdf_formato_por_defecto_media_carta`: GET `receipt-pdf/` → `application/pdf`, ancho de página = media carta (`5.5in = 396 pt ± 1`, alto `612 pt`).
  - `test_receipt_pdf_formato_invalido_400`: `?formato=a4` → 400.
  - Se conserva `test_recibo_sin_cronograma_sigue_igual` (Review Focus 3): debe contener «Aplicación general».

- [ ] **Step 2: Run** `docker compose exec backend pytest apps/loans/tests/test_payment_receipt_f3b.py -v` → FAIL (`render_receipt` no existe).

- [ ] **Step 3: Implementar** `receipt_context` con exactamente los datos que hoy lee `PaymentReceiptReport.generate()` (`reports.py:459-712`: cliente, cédula, préstamo, método con `PAYMENT_METHOD_LABELS`, referencia, cuota aplicada «N de M» o «Aplicación general», filas de `payment.allocations` por cuota y concepto, total, nuevo balance, nota de reparto según la política, «Atendió»). Mover `PAYMENT_METHOD_LABELS` a `apps/loans/printing/receipt.py`. Plantillas según `print-receipt.html` (media carta, `@page size: 5.5in 8.5in`) y el ticket «Recibo» de `print-thermal.html`. Las vistas llaman `parse_formato(request, "media-carta", {"media-carta","ticket"})` y `pdf_response(render_receipt(...), f"recibo-{payment.payment_number}.pdf", inline=…)`.

- [ ] **Step 4: Run** el mismo archivo + `apps/loans/tests/test_security_loans_authz.py` → PASS.

- [ ] **Step 5: Comparación visual.** Guardar el PDF de un pago del tenant demo en el scratchpad y mirarlo junto a `print-receipt.html`; anotar diferencias y corregirlas antes del commit.

- [ ] **Step 6: Commit** `feat(impresos): recibo de pago en media carta y ticket de 80 mm con el diseño del canvas`.

---

### Task 3: Estado de cuenta del cliente

**Files:**
- Create: `backend/apps/loans/printing/statement.py`, `backend/templates/printing/loans/statement.html`
- Modify: `backend/apps/loans/views.py:227-252` (`statement_pdf`, `statement_preview`)
- Test: `backend/apps/loans/tests/test_printing_statement.py`

**Interfaces:**
- Produces: `render_statement(customer) -> bytes`.

- [ ] **Step 1: Tests**: `test_estado_cuenta_lista_prestamos_y_saldos` (cliente con 2 préstamos del `loan_factory`: ambos números de préstamo y el saldo total `|rd` en `pdf_text`), `test_statement_pdf_attachment_nombre` (`filename="estado_cuenta_{customer.customer_id}.pdf"`), `test_statement_preview_inline`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implementar** con los datos de `CustomerStatementReport.generate()` (`reports.py:770-…`) y el layout de `print-statement.html` (carta).
- [ ] **Step 4: Run** → PASS. **Step 5:** comparación visual con el prototipo. **Step 6: Commit** `feat(impresos): estado de cuenta con el diseño del canvas`.

---

### Task 4: Balance de cuotas (carta y ticket)

**Files:**
- Create: `backend/apps/loans/printing/balance.py`, `templates/printing/loans/balance.html`, `balance_ticket.html`
- Modify: `backend/apps/loans/views.py:792-810` (`balance_report`)
- Test: `backend/apps/loans/tests/test_printing_balance.py`

**Interfaces:**
- Produces: `render_balance(loan, formato: str = "carta") -> bytes`, `formato ∈ {"carta","ticket"}`.

- [ ] **Step 1: Tests**: `test_balance_carta_lista_cuotas` (cada `installment_number` y el saldo pendiente), `test_balance_ticket_80mm` (ancho 226.8 pt ± 1), `test_balance_report_nombre_archivo` (`balance_cuotas_{loan.loan_number}.pdf`), `test_balance_formato_invalido_400`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implementar** con los datos de `LoanBalanceReport.generate()` (`reports.py:85-…`). Carta: membrete + tabla `.pt` con el estilo de `print-statement.html` (no hay prototipo de página propio). Ticket: «Consulta de balance» de `print-thermal.html`.
- [ ] **Step 4: Run** → PASS. **Step 5:** comparación visual. **Step 6: Commit** `feat(impresos): balance de cuotas en carta y ticket`.

---

### Task 5: Contrato (y pagaré)

**Files:**
- Create: `backend/apps/loans/printing/contract.py`, `templates/printing/loans/contract.html`, `_signatures.html`
- Modify: `backend/apps/loans/views.py:2993-3030` (`download_pdf`, `view_pdf`)
- Modify: `backend/apps/loans/tests/test_security_pdf.py` (dejar de espiar `utils_pdf.Paragraph`)
- Test: `backend/apps/loans/tests/test_printing_contract.py`

**Interfaces:**
- Produces: `render_contract(contract, tenant) -> bytes`; `contract_blocks(content: str) -> list[dict]` con `{"kind": "heading"|"clause"|"para", "ordinal": str, "text": str}`.

Reglas de `contract_blocks` (la spec las fija): se parte `content` en párrafos por línea en blanco; párrafo de una sola línea todo en MAYÚSCULAS (letras) → `heading`; párrafo que empieza con ordinal en mayúsculas seguido de «:» (`PRIMERO:`, `PRIMERA:`, `SEGUNDO:` … `DÉCIMO`…) o con `\d+\.` → `clause` con `ordinal` separado; resto → `para`. El texto **no** se marca como seguro: la plantilla pone `ordinal` en `<b>` y el texto autoescapado; los montos `RD$ …` en negrita se hacen con un filtro que primero escapa y luego envuelve las coincidencias de `RD\$\s?[\d,]+(\.\d{2})?` en `<b>` (único `mark_safe`, sobre texto ya escapado).

Firmas (`_signatures.html`), solo si `not (contract.template and contract.template.includes_signatures)`: bloques Cliente / Oficial / Garante (este último si `contract.loan.guarantors.exists()`, uno por garante). Con imagen guardada (`customer_signature`, `officer_signature`) → `<img>` de esa imagen (ruta de media, la sirve `safe_fetcher`) + nombre + fecha de firma; sin imagen → línea en blanco, nombre impreso debajo y recuadro de huella. Nunca texto en cursiva como firma. El pagaré es un `Contract` de su propia plantilla con `includes_signatures=True`: sale con su propio texto y sus líneas de firma, sin bloque genérico.

- [ ] **Step 1: Tests**:
  - `test_contract_blocks_reglas`: `"CLÁUSULAS\n\nPRIMERO: Que…\n\n2. Pago…\n\nTexto libre"` → kinds `["heading","clause","clause","para"]`, ordinales `"PRIMERO:"`, `"2."`.
  - `test_contrato_escapa_markup` (mueve la intención de `test_contract_pdf_escapes_user_markup`): con el `INJECTED` del test actual, `"<img" in pdf_text(pdf)` y `safe_fetcher` nunca recibió `/etc/passwd`; nombre de cliente `<a href=…>Ana` aparece literal.
  - `test_monto_en_negrita_sin_romper_escape`: contenido `"RD$ 45,000.00 <b>x</b>"` → `"<b>x</b>"` aparece literal en el texto extraído.
  - `test_firmas_sin_firmar_no_usa_cursiva`: ninguna fuente de `pdf_fonts` contiene `"Dancing"`; el texto contiene el nombre del cliente bajo la línea.
  - `test_firma_guardada_se_incrusta`: con `customer_signature` (PNG 10×10 del fixture) → el PDF tiene al menos una imagen (`pypdf` `page.images`).
  - `test_bloque_garante`: préstamo con un `Guarantor` → su nombre aparece.
  - `test_plantilla_con_firmas_propias_omite_bloque`: `includes_signatures=True` → no aparece el rótulo «FIRMAS» del bloque genérico.
  - `test_contrato_largo_pagina_y_folio` (Review Focus 4): 60 cláusulas → `len(pages) >= 3` y `"Página 3 de"` en el texto.
  - `test_download_pdf_nombre` (`{contract.contract_number}.pdf`) y `test_view_pdf_inline`.
- [ ] **Step 2: Run** `pytest apps/loans/tests/test_printing_contract.py apps/loans/tests/test_security_pdf.py -v` → FAIL.
- [ ] **Step 3: Implementar** según `print-contract.html`: membrete, bloque de datos (expediente, monto, cliente, fecha), cuerpo `.legal` en EB Garamond, firmas. CSS: `.cl { break-inside: avoid }`, `.sig { break-inside: avoid }`.
- [ ] **Step 4: Run** los dos archivos + los `test_security_contract_*` → PASS.
- [ ] **Step 5:** comparación visual con un contrato y un pagaré del tenant demo.
- [ ] **Step 6: Commit** `feat(impresos): contrato y pagaré con el diseño del canvas (cláusulas por reglas, firmas solo reales)`.

---

### Task 6: Tabla de amortización (nuevo)

**Files:**
- Create: `backend/apps/loans/printing/amortization.py`, `templates/printing/loans/amortization.html`
- Modify: `backend/apps/loans/views.py` (acción `amortization_pdf` en el viewset de préstamos, `url_path='amortization-pdf'`, mismos permisos que `balance_report`)
- Test: `backend/apps/loans/tests/test_printing_amortization.py`

**Interfaces:**
- Produces: `render_amortization(loan) -> bytes`; endpoint `GET /api/loans/{id}/amortization-pdf/` → attachment `amortizacion_{loan.loan_number}.pdf`, `?inline=1` → inline.

- [ ] **Step 1: Tests**: filas = `loan.payment_schedules.count()`, suma de cuotas `|rd` en el texto; `test_amortizacion_sin_permiso_403` con el usuario sin permiso que usan los tests de `balance_report`.
- [ ] **Step 2–4:** fail → implementar según `print-amortization.html` (columnas del prototipo con los campos de `LoanSchedule`) → pass.
- [ ] **Step 5: Commit** `feat(impresos): tabla de amortización en PDF`.

---

### Task 7: Intimación de pago (nuevo)

**Files:**
- Create: `backend/apps/loans/printing/intimacion.py`, `templates/printing/loans/intimacion.html`
- Modify: `backend/apps/loans/views.py` (acción `intimacion_pdf`, `url_path='intimacion-pdf'`, mismo permiso que generar contratos)
- Test: `backend/apps/loans/tests/test_printing_intimacion.py`

**Interfaces:**
- Consumes: `replace_contract_variables(template_content, loan, tenant)` de `apps/loans/utils_contracts.py:230`.
- Produces: `render_intimacion(loan, tenant) -> bytes`.

El texto es el de `backend/MODELO_CONTRATO_INTIMACION.md`, guardado como `apps/loans/contract_templates/intimacion.txt` y pasado por `replace_contract_variables` + `contract_blocks` (Task 5). Las variables que el modelo usa y `replace_contract_variables` no conoce (`{{ciudad}}`, `{{dia}}`, `{{mes}}`, `{{año}}`, `{{total_amount}}`) se agregan allí con test en `test_contract_variables.py`.

- [ ] **Step 1: Tests**: nombre y cédula del cliente, número de préstamo y `total_amount` `|rd` en el texto; ningún `{{` queda en el texto extraído.
- [ ] **Step 2–4:** fail → implementar según `print-intimacion.html` → pass.
- [ ] **Step 5: Commit** `feat(impresos): acto de intimación de pago en PDF`.

---

### Task 8: Cierre de caja (carta y ticket) y tickets restantes

**Files:**
- Create: `backend/apps/cashbox/printing.py`, `templates/printing/cashbox/session_close.html`, `session_close_ticket.html`
- Modify: `backend/apps/cashbox/views.py` (acción `close_pdf` en el viewset de sesiones, `url_path='close-pdf'`, `?formato=carta|ticket`)
- Test: `backend/apps/cashbox/tests/test_printing_close.py`

**Interfaces:**
- Produces: `session_summary_data(session) -> dict` (extraído de `session_summary` en `cashbox/views.py:167-202`, que pasa a usarlo: mismas claves, sin `float` en lo que va al PDF) y `render_session_close(session, formato) -> bytes`.

- [ ] **Step 1: Tests**: esperado = apertura + entradas − salidas, diferencia y conteo por `DenominationCount` en el texto; `session_summary` sigue devolviendo exactamente las mismas claves y valores (test de regresión); ticket de 80 mm; sesión abierta → 400 («La caja sigue abierta»).
- [ ] **Step 2–4:** fail → implementar según `print-cashbox-close.html` y el ticket «Cierre de caja» de `print-thermal.html` → pass.
- [ ] **Step 5: Tickets restantes** de `print-thermal.html` (cierre de jornada, desembolso, compromiso de pago): para cada uno, buscar en el código el modelo/servicio que tenga sus datos. Si existe, mismo patrón (render + endpoint + test de cifras). Si no existe, **no inventar el modelo**: listarlo en el informe final como pendiente con qué dato falta.
- [ ] **Step 6: Commit(s)** `feat(impresos): cierre de caja en carta y ticket` (+ uno por ticket hecho).

---

### Task 9: Frontend — botones

**Files:**
- Modify: `frontend/lib/api/loans.ts:449-470` (`downloadReceipt(id, formato?: 'media-carta' | 'ticket')`), `frontend/app/payments/[id]/page.tsx:235`, `frontend/app/payments/[id]/payment-detail.test.tsx`
- Modify: pantallas de préstamo y caja para los nuevos (amortización, intimación, cierre de caja)

- [ ] **Step 1: Test** en `payment-detail.test.tsx`: el botón de recibo ofrece «Media carta» y «Ticket 80 mm»; elegir ticket llama `downloadReceipt('p-1', 'ticket')`; el clic por defecto sigue llamando `downloadReceipt('p-1')`.
- [ ] **Step 2–4:** fail → implementar con el menú desplegable del DS (clases `cf-*`) → `npm test` PASS y `npm run typecheck` sin errores nuevos.
- [ ] **Step 5:** botones de descarga para amortización (detalle de préstamo), intimación (detalle de préstamo, solo con permiso de contratos) y cierre de caja (sesión cerrada); un test por botón que verifica la URL llamada.
- [ ] **Step 6: Commit** `feat(impresos): botones de impresión (recibo en media carta o ticket, amortización, intimación, cierre de caja)`.

---

### Task 10: Retirar ReportLab de `apps/loans` y verificación final

**Files:**
- Delete: `backend/apps/loans/reports.py`, `backend/apps/loans/utils_pdf.py`
- Modify: `backend/apps/loans/apps.py` (quitar `_harden_reportlab`)

- [ ] **Step 1:** `grep -rn "reports import\|utils_pdf\|_harden_reportlab\|rl_config" backend/apps` → solo coincidencias a borrar.
- [ ] **Step 2:** borrar y limpiar imports.
- [ ] **Step 3: Run** `docker compose exec backend pytest` completo → mismo número de fallos que en `feat/f3-pagos` antes de empezar (anotar la línea base al iniciar Task 1) y ninguno nuevo.
- [ ] **Step 4:** `cd frontend && npm test && npm run typecheck`.
- [ ] **Step 5:** recorrido manual en el tenant demo: recibo (ambos formatos), estado de cuenta, balance, contrato, pagaré, amortización, intimación, cierre de caja; cada PDF junto a su prototipo del canvas.
- [ ] **Step 6: Commit** `refactor(impresos): retira los PDF de ReportLab de préstamos`.
