# Constructora — Plan 3b: rescates del prototipo (backend) y su encaje en el frontend

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Estado:** escrito el 2026-12-07. Juan respondió ese día: **U1 = A** (efectivo sólo en RD$; dólares en billetes entran como depósito a cuenta en US$), **U4 = lo recomendado** (el reporte de comisiones filtra por fecha de separación, rotulado «Ventas separadas entre…»), **U6 = rescatar todo** lo que el prototipo dibuja y el backend no tenía. U3 sigue con la restricción propuesta (el crédito Divisa sólo se oculta si la tasa se escribió a mano) hasta que Juan revise los términos.

**Goal:** Dar backend a los doce recortes de U6 para que las tareas 5–8 y 10–13 del Plan 3 los dibujen desde el principio, sin rehacer pantallas.

**Architecture:** Todo dentro de `apps.constructora` (modelos, servicios, vistas, serializers, impresos, tareas). Los ajustes nuevos son columnas de `ConstructoraSettings` (una fila por tenant) expuestas en `GET/PATCH /api/constructora/settings/`. Cada tarea trae su migración (`0011`…) y sus tests. Las tareas van **en serie** (todas tocan `models.py` y migraciones). Después se ejecutan las tareas 5–8 y 10–13 del Plan 3 con los añadidos de la sección «Encaje en el frontend».

**Tech Stack:** Django + DRF + django-tenants, Celery (+ `setup_periodic_tasks`), WeasyPrint (impresos), pytest contra Postgres.

**Spec:** `docs/superpowers/specs/2026-11-30-constructora-design.md`. Prototipos: `../CrediFlux-v2-design/design-prototypes/_tools/frag/{sale-new,sale-detail,sale-payment,projects-list,project-detail,commissions,settings-constructora,sales-list,leads-list}-main.html`.

## Global Constraints

- Rama `feat/constructora`, encima de `dacc606`. Sin push ni merge.
- Tests: `docker exec cf-constructora pytest <ruta relativa a backend/> -q`. Tras cambiar migraciones, `--create-db` una vez. La suite completa no baja de **4073 passed**.
- Migraciones nuevas numeradas en orden (`0011_…`, `0012_…`), con nombre en español como las existentes; nunca editar una ya creada por otra tarea. Los modelos deben funcionar también con la app en `SHARED_APPS`.
- Todo ajuste nuevo tiene un valor por defecto que **conserva la conducta de hoy**. Un tenant que no toque nada no nota el cambio.
- Toda ruta nueva lleva `ModuleEnabled.de('constructora')` + permiso por código (`permission_codes`) y su caso en `backend/tests/authz_cases.py`.
- Toda acción que cambia dinero o estado deja `AuditLog` en la misma transacción, como el resto del módulo.
- Montos como texto decimal de 2 posiciones; moneda siempre explícita (RD$/US$); nunca «USD» suelto en textos al usuario.
- Archivos subidos: `tenant_upload_to(...)`, validados con `validators.validate_upload` (extensión, tamaño y firma PDF). Nunca se sirven sin autenticación salvo lo que ya es público (fotos del proyecto).
- Errores al usuario en español: `{detail, code}` como el resto del módulo.
- `DIVISA_API_KEY` nunca en repo, fixtures ni logs. `backend/media/` no se agrega a git.
- Un commit por tarea, `feat(constructora): …` en español, con la línea `Co-Authored-By` del entorno.
- Documentar cada ruta o campo nuevo que afecte a la API pública en `docs/constructora/api-publica.md`.

## Decisiones de este plan (R1–R12; valores por defecto, cambiables por Juan)

| # | Rescate | Cómo se hace | Queda fuera / a confirmar |
|---|---|---|---|
| R1 | **Zelle** | Método de pago nuevo `zelle`; destino siempre banco. | — |
| R2 | **Comprobante adjunto** | Un archivo por pago (jpg, png, webp, pdf; máx. 10 MB), subible al registrar o después; descarga con sesión y permiso. | «Tomar del chat» (traerlo de WhatsApp) no se hace: no hay bandeja de chat. |
| R3 | **Co-comprador** | Segundo cliente opcional en la venta; sale en detalle, impresos y promesa. | Uno solo. |
| R4 | **Guardar borrador** (venta) | Borrador del asistente guardado en el servidor por usuario (`SaleDraft`, JSON); no consume número ni bloquea la unidad. El «borrador» de proyecto ya existe: es el estado `planificado`. | — |
| R5 | **Promesa de compraventa** | PDF generado de la venta (partes, unidad, precio, plan) + cláusulas del tenant (texto editable en Configuración); fecha de firma registrable. | **El texto legal lo pone Martinsa/su abogado.** Sale con cláusulas genéricas marcadas «modelo — revisar». |
| R6 | **Recordatorio antes del vencimiento** | Tarea diaria: avisa N días antes (3 por defecto) por los canales del proyecto; apagado por defecto; se apaga por venta con el interruptor que ya existe. | «Estado de cuenta el día 1» no estaba en U6. |
| R7 | **Bloqueo que se libera solo + «Liberar»** | Ajuste `hold_days` (0 = apagado, por defecto 0; el prototipo usa 7). Tarea diaria cancela la venta `separada` vencida **sólo si no tiene ningún pago vigente**; si tiene un pago sin confirmar, se marca «vencida» y la libera una persona. «Liberar» = cancelar con motivo. | **A confirmar:** el prototipo libera también las que tienen depósito por confirmar; aquí no, para no soltar una unidad con dinero recibido. |
| R8 | **Galería de fotos** | Fotos del proyecto (máx. 12), con orden; la primera es la portada. La API pública las devuelve. | — |
| R9 | **Exportar** | CSV (UTF-8 con BOM, abre en Excel) de ventas, prospectos y comisiones con los mismos filtros de la lista. | Excel nativo (.xlsx) no. |
| R10 | **Pagar las ganadas en lote** | Un pago para varias comisiones `ganada` de la misma moneda; todo o nada. | — |
| R11 | **Vendedor externo / de oficina** | Ficha del vendedor por usuario (`externo`/`oficina`); se ve en ventas y comisiones. | **A confirmar:** vendedores externos que **no** son usuarios del sistema no entran; hoy el vendedor es siempre un usuario. |
| R12 | **Interruptores de reglas y monedas aceptadas** | Ajustes del tenant: monedas aceptadas (RD$, US$), de dónde sale la tasa, aplicar al vencimiento más viejo, reacomodo pide motivo, cancelar venta pide código, comisión pide código (U2), ocultar crédito Divisa (U3). | **Euros** no (no hay fuente de tasa). **Interés o mora** no: es otro módulo; el interruptor se dibuja apagado y fijo. «Quién cambia la tasa» sigue por permiso (`constructora.rate.override`). |

---

### Task 1: Pagos — Zelle, comprobante adjunto, monedas aceptadas y regla de aplicación

**Files:**
- Create: `backend/apps/constructora/migrations/0011_zelle_comprobante_y_reglas_de_pago.py`, `backend/apps/constructora/tests/test_rescates_pagos.py`
- Modify: `backend/apps/constructora/{models,payments,serializers,views,validators,printouts,settings_api}.py`, `backend/tests/authz_cases.py`

**Interfaces — Produces:**
- `SalePayment.Method.ZELLE = 'zelle'` («Zelle»). Con `zelle` el destino **debe** ser `banco` (400 `{code: 'zelle_destino'}` si no). Los impresos y avisos lo rotulan «Zelle».
- `SalePayment.voucher` (`FileField`, `tenant_upload_to('constructora/vouchers')`, null). `validators.RULES['comprobante']` = pdf, png, jpg, jpeg, webp, 10 MB.
  - `POST /api/constructora/sales/{id}/payments/` acepta `multipart/form-data` con `voucher` además del JSON de hoy (el JSON sigue igual).
  - `POST /api/constructora/payments/{id}/voucher/` (multipart, `payments.create`): pone o reemplaza; `DELETE` lo quita. No se toca en un pago anulado (400 `ya_anulado`).
  - `GET /api/constructora/payments/{id}/voucher/` (`sales.view`): devuelve el archivo (`Content-Disposition: inline`), 404 si no hay.
  - `SalePaymentSerializer`: `has_voucher: bool`, `voucher_name: str|null` (nunca la URL del medio).
- `ConstructoraSettings.accepted_currencies` (JSON, por defecto `['DOP', 'USD']`; subconjunto no vacío de eso). Un pago en una moneda no aceptada **y distinta de la de la venta** → 400 `{code: 'moneda_no_aceptada'}`. La moneda de la venta siempre se acepta.
- `ConstructoraSettings.allocate_oldest_first` (bool, por defecto `True`). En `False`, registrar un pago sin `item_ids` → 400 `{code: 'elige_cuotas'}`.
- `ConstructoraSettings.rate_side` (`auto` | `sell` | `buy` | `manual`, por defecto `auto` = conducta de hoy). `sell`/`buy` fijan qué lado de la tasa de referencia se precarga y usa; `manual` ignora la de referencia y exige la tasa manual del día. `exchange-rates/today/` devuelve el lado ya resuelto.
- `GET/PATCH settings/` exponen los tres campos con validación.

- [ ] **Step 1: Tests que fallan** (`test_rescates_pagos.py`): pago `zelle` a banco crea movimiento de banco y queda por confirmar; `zelle` a caja → 400 `zelle_destino`; recibo PDF de un pago Zelle contiene «Zelle»; alta multipart con `voucher` PDF válido lo guarda y `has_voucher` es true; un `.exe` o un PDF sin firma `%PDF` → 400 y **no** se crea el pago; `GET voucher/` sin sesión 401, sin `sales.view` 403, con permiso 200 y bytes iguales; reemplazar y borrar; pago anulado no admite subir; `accepted_currencies=['USD']` rechaza un pago en DOP a venta en USD y acepta DOP a venta en DOP; PATCH con `['EUR']` o `[]` → 400; `allocate_oldest_first=False` sin `item_ids` → 400 `elige_cuotas`, con `item_ids` pasa; `rate_side='buy'` hace que `today/` devuelva el lado compra; `manual` sin tasa manual → 400 `sin_tasa`; con los valores por defecto, los tests existentes de pagos pasan sin cambios; casos de autorización de las rutas nuevas.
- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar (modelo + migración, servicio, vistas, serializers, impresos).
- [ ] **Step 4:** `docker exec cf-constructora pytest apps/constructora -q --create-db` → PASS; luego la suite completa.
- [ ] **Step 5:** Commit `feat(constructora): Zelle, comprobante del pago, monedas aceptadas y regla de aplicación`.

### Task 2: Ventas — co-comprador, borradores, promesa de compraventa y códigos opcionales

**Files:**
- Create: `backend/apps/constructora/migrations/0012_cocomprador_borradores_y_promesa.py`, `backend/apps/constructora/drafts.py`, `backend/apps/constructora/tests/test_rescates_ventas.py`, plantilla del impreso junto a las existentes
- Modify: `backend/apps/constructora/{models,sales,replan,serializers,views,urls,printouts,settings_api}.py`, `backend/tests/authz_cases.py`

**Interfaces — Produces:**
- `Sale.co_buyer` (FK a cliente, null, `PROTECT`). `create_sale(..., co_buyer=None)`; 400 si es el mismo que `customer`. `POST sales/` acepta `co_buyer`; `PATCH sales/{id}/co-buyer/` (`sales.create`) `{co_buyer: <uuid>|null}` lo pone o quita mientras la venta no esté `entregada`/`cancelada`. Serializers de venta: `co_buyer` (id) y `co_buyer_detail` (mismo formato que el comprador). Balance, estado de cuenta y promesa nombran a ambos. La búsqueda de la lista de ventas también encuentra por co-comprador.
- `SaleDraft` (`owner` FK usuario, `label` ≤120, `data` JSON ≤ 20 KB, `lead` FK null `SET_NULL`). `GET/POST /api/constructora/sale-drafts/`, `GET/PATCH/DELETE sale-drafts/{id}/` (`sales.create`); cada usuario ve **sólo los suyos**; máx. 20 por usuario (400 `demasiados_borradores`). `POST sales/` acepta `draft: <uuid>` y lo borra en la misma transacción al crear la venta. El borrador no bloquea la unidad ni consume número.
- Promesa: `ConstructoraSettings.promise_clauses` (texto, ≤ 20 000; vacío = cláusulas modelo con la marca «MODELO — revisar con su abogado»), `Sale.promise_signed_on` (fecha, null).
  - `GET /api/constructora/sales/{id}/promise.pdf` (`sales.view`): partes (vendedor = razón social del tenant; comprador y co-comprador con documento), unidad, precio en letras y números, plan de pagos completo, saldo a la entrega, cláusulas, bloque de firmas. No se genera para una venta `cancelada` (400).
  - `POST sales/{id}/promise-signed/` (`sales.create`) `{date}` (no futura, ≥ fecha de separación); `{date: null}` la borra. En el serializer: `promise_signed_on`.
- `ConstructoraSettings.cancel_requires_totp` (bool, por defecto `False`). En `True`, `POST sales/{id}/cancel/` exige `authorizer_id` + `code` con `authorize_with_totp` (mismas reglas que anular un pago: 3 fallos = bloqueo; se valida motivo y estado **antes** de gastar el código).
- `ConstructoraSettings.replan_requires_reason` (bool, por defecto `True`). En `False`, el reacomodo admite motivo vacío (se guarda «Sin motivo»).
- `settings/` expone `promise_clauses`, `cancel_requires_totp`, `replan_requires_reason`.

- [ ] **Step 1: Tests que fallan** (`test_rescates_ventas.py`): venta con co-comprador lo devuelve en detalle y lista; mismo cliente dos veces → 400; el PDF de balance contiene ambos nombres; quitar co-comprador; no se cambia en venta cancelada; borradores: A no ve ni borra los de B (404); el 21.º → 400; `data` de 30 KB → 400; crear venta con `draft` lo borra y, si la venta falla, el borrador sigue; promesa: 200 `application/pdf` con número de venta, ambos nombres, 40 cuotas y la marca «MODELO» cuando no hay cláusulas; con cláusulas propias no sale la marca; venta cancelada → 400; `promise-signed` con fecha futura o anterior a la separación → 400; `cancel_requires_totp=True`: sin código 400, código malo cuenta intento y la venta no cambia, código bueno cancela y audita al autorizador; con `False` cancela como hoy; `replan_requires_reason=False` acepta motivo vacío; autorización de rutas nuevas.
- [ ] **Step 2–4:** FAIL → implementar → PASS (`--create-db` una vez) y suite completa.
- [ ] **Step 5:** Commit `feat(constructora): co-comprador, borradores de venta, promesa de compraventa y códigos opcionales`.

### Task 3: Inventario — galería de fotos y bloqueo que se libera solo

**Files:**
- Create: `backend/apps/constructora/migrations/0013_galeria_y_vencimiento_del_bloqueo.py`, `backend/apps/constructora/holds.py`, `backend/apps/constructora/tests/test_rescates_inventario.py`
- Modify: `backend/apps/constructora/{models,sales,serializers,views,urls,public,tasks,settings_api}.py`, `backend/apps/core/management/commands/setup_periodic_tasks.py`, `docs/constructora/api-publica.md`, `docs/constructora/despliegue.md`, `backend/tests/authz_cases.py`

**Interfaces — Produces:**
- `ProjectPhoto` (`project` FK `CASCADE`, `image` `tenant_upload_to('constructora/projects')` validada como `foto`, `caption` ≤120, `order`). Máx. 12 por proyecto (400 `demasiadas_fotos`).
  - `GET/POST /api/constructora/projects/{id}/photos/` (`projects.view` / `projects.manage`; POST multipart), `PATCH/DELETE projects/{id}/photos/{photo_id}/`, `POST projects/{id}/photos/reorder/` `{ids: [...]}` (debe traer exactamente las del proyecto).
  - `ProjectSerializer.photos` (`[{id, url, caption, order}]`, ordenadas). `Project.photo` sigue siendo la portada: al subir la primera foto de la galería sin portada, se copia como portada; no se borra nada existente.
  - API pública: cada proyecto trae `photos: [url, …]`. Documentado.
- `ConstructoraSettings.hold_days` (0–90, por defecto `0` = no vence).
  - `holds.hold_expires_on(sale, hold_days)` → fecha (`reservation_date + hold_days`) o `None` (venta no `separada` o `hold_days == 0`). Serializers de venta y de unidad bloqueada: `hold_expires_on`, `hold_expired: bool`.
  - `holds.release_expired(today=None)` → cancela (vía `sales.cancel_sale`, motivo «Separación vencida: N días sin pago», `user=None`) cada venta `separada` vencida **sin ningún pago `completado`**; devuelve `{released: n, pending_review: n}` (las vencidas que sí tienen pago no se tocan). Idempotente; nunca lanza por una venta: registra y sigue.
  - Tarea `constructora.release_expired_holds` (diaria 06:00): recorre los tenants con el módulo `constructora`; registrada en `setup_periodic_tasks`.
  - `GET /api/constructora/sales/?hold=expired|active` filtra las `separada` según el vencimiento.
- `cancel_sale` acepta `user=None` (sistema) y lo audita como automático.

- [ ] **Step 1: Tests que fallan** (`test_rescates_inventario.py`): subir 2 fotos, listar en orden, reordenar, `reorder` con un id ajeno → 400; la 13.ª → 400; un `.svg` → 400; la primera foto se vuelve portada si no había; la API pública devuelve `photos` sólo de proyectos publicados; `hold_days=0` → `hold_expires_on` null y la tarea no cancela nada; `hold_days=7`: venta separada hace 8 días sin pagos → cancelada, unidad `disponible`, comisión pendiente cancelada, `AuditLog` sin usuario; con un pago a banco sin confirmar → **no** se cancela y cuenta en `pending_review`; separada hace 6 días → intacta; venta `activa` vieja → intacta; correr dos veces no falla; un tenant sin el módulo se salta; el filtro `?hold=expired`; autorización de rutas nuevas.
- [ ] **Step 2–4:** FAIL → implementar → PASS y suite completa.
- [ ] **Step 5:** Commit `feat(constructora): galería de fotos del proyecto y bloqueo que se libera solo`.

### Task 4: Avisos — recordatorio antes del vencimiento

**Files:**
- Create: `backend/apps/constructora/migrations/0014_recordatorio_de_vencimiento.py`, `backend/apps/constructora/tests/test_rescates_recordatorio.py`
- Modify: `backend/apps/constructora/{models,notifications,tasks,serializers,settings_api}.py`, `backend/apps/core/management/commands/setup_periodic_tasks.py`, `docs/constructora/despliegue.md`

**Interfaces — Produces:**
- `ConstructoraSettings.reminder_enabled` (bool, por defecto `False`) y `reminder_days` (1–15, por defecto 3).
- `SaleNotification.Kind.RECORDATORIO = 'recordatorio'` y `SaleNotification.item` (FK `PlanItem`, null, `SET_NULL`).
- `notifications.send_due_reminders(today=None)` → por cada ítem cobrable (no `entrega`) con pendiente > 0 y `due_date == today + reminder_days`, en ventas `separada`/`activa` con avisos encendidos (proyecto y venta): envía por los canales del proyecto un texto con concepto («Cuota 7 de 40»), fecha, monto pendiente con símbolo de moneda y nombre del negocio; registra un `SaleNotification` por canal. **No repite**: si ya hay un registro `recordatorio` `enviado` de ese ítem por ese canal, se salta. Devuelve `{sent, skipped, failed}`.
- Tarea `constructora.send_due_reminders` (diaria 09:00, hora local del proyecto Django), por tenant con el módulo y `reminder_enabled`; nunca lanza; sin datos del comprador en el log.
- La lista de avisos de la venta (`GET sales/{id}/notifications/`) incluye los recordatorios con `item` y su etiqueta; `settings/` expone los dos campos.
- El detalle de venta devuelve `next_reminder: {item, date} | null` (cuándo sale el próximo, si aplica).

- [ ] **Step 1: Tests que fallan**: apagado por defecto no envía; encendido con 3 días: la cuota que vence en 3 días se avisa por correo (bandeja en memoria) y WhatsApp simulado, la de 2 y la de 4 no; segunda corrida el mismo día no repite; una cuota ya pagada no avisa; una parcial avisa por el pendiente; venta con `notify_buyer=False` o proyecto con avisos apagados no avisa ni registra; venta `cancelada`/`entregada` no avisa; el texto lleva `US$ 511.84` y nunca «USD»; un fallo de envío queda `fallido` y **sí** se reintenta al día siguiente sólo si la fecha aún coincide (no hay reintento retroactivo); `reminder_days=20` → 400; `next_reminder` del detalle.
- [ ] **Step 2–4:** FAIL → implementar → PASS y suite completa.
- [ ] **Step 5:** Commit `feat(constructora): recordatorio al comprador antes del vencimiento`.

### Task 5: Comisiones — vendedor externo o de oficina, pago en lote y código opcional

**Files:**
- Create: `backend/apps/constructora/migrations/0015_ficha_del_vendedor_y_pago_en_lote.py`, `backend/apps/constructora/tests/test_rescates_comisiones.py`
- Modify: `backend/apps/constructora/{models,commissions,serializers,views,urls,settings_api}.py`, `backend/tests/authz_cases.py`

**Interfaces — Produces:**
- `SellerProfile` (`user` OneToOne, `kind`: `oficina` (por defecto) | `externo`, `notes` ≤255). Sin ficha = `oficina`.
  - `GET /api/constructora/sellers/` (`sales.view`): los usuarios del equipo que pueden vender, con `{id, name, kind, active_sales, has_profile}`; `PUT sellers/{user_id}/` (`constructora.settings`) `{kind, notes}`.
  - Serializers de venta y de comisión: `seller_kind`. `commissions/summary/` añade `sellers: {externo: n, oficina: n}` (vendedores con comisión en el filtro). Filtro `?seller_kind=` en comisiones.
- `ConstructoraSettings.commission_pay_requires_totp` (bool, por defecto `False`; es la U2). En `True`, `pay` y `pay-batch` exigen `authorizer_id` + `code` (`authorize_with_totp`; validar todo lo demás antes de gastar el código).
- `POST /api/constructora/commissions/pay-batch/` (`commissions.manage`): `{ids: [...] (1–100), destination, bank_account?, reference?, date}`. Todas `ganada` y de la **misma moneda** (400 `monedas_mezcladas`, `no_ganada` con la lista de ids culpables); una sola transacción: o se pagan todas o ninguna; un movimiento de caja/banco por comisión, con la misma referencia; U1: en US$ sólo banco. Responde `{paid: n, total, currency, commissions: [...]}`.

- [ ] **Step 1: Tests que fallan**: sin ficha el vendedor sale `oficina`; `PUT` a `externo` cambia `seller_kind` en venta y comisión; sin `constructora.settings` → 403; resumen cuenta externos y de oficina; lote de 3 ganadas en US$ a banco → 3 pagadas, 3 movimientos, total correcto; una `pendiente` en el lote → 400 y **ninguna** pagada; mezcla US$/RD$ → 400; lote en US$ a caja → 400 (mismo código que el pago individual); ids repetidos se rechazan; con `commission_pay_requires_totp=True`: sin código 400, código malo no paga nada y cuenta intento, bueno paga y audita autorizador; con `False` paga como hoy; autorización de rutas nuevas.
- [ ] **Step 2–4:** FAIL → implementar → PASS y suite completa.
- [ ] **Step 5:** Commit `feat(constructora): ficha del vendedor, pago de comisiones en lote y código opcional`.

### Task 6: Exportar a CSV y crédito de la tasa opcional

**Files:**
- Create: `backend/apps/constructora/exports.py`, `backend/apps/constructora/migrations/0016_credito_de_la_tasa.py`, `backend/apps/constructora/tests/test_rescates_exportar.py`
- Modify: `backend/apps/constructora/{models,views,serializers,printouts,rates,settings_api}.py`, `backend/tests/authz_cases.py`

**Interfaces — Produces:**
- `GET /api/constructora/{sales,leads,commissions}/export/` → `text/csv; charset=utf-8` con BOM, `Content-Disposition: attachment; filename="ventas-AAAA-MM-DD.csv"` (`prospectos-…`, `comisiones-…`). Mismos filtros, búsqueda y permisos que la lista correspondiente; sin paginar, tope 5 000 filas (400 `demasiadas_filas` si pasa: «filtra para exportar»). Cabeceras en español; montos con 2 decimales y **columna de moneda aparte** (`DOP`/`USD` aquí sí, es dato). Celdas que empiezan con `=`, `+`, `-`, `@`, tab o retorno se prefijan con `'` (inyección de fórmulas).
  - Ventas: número, fecha de separación, estado, proyecto, edificio, unidad, comprador, documento, co-comprador, vendedor, tipo de vendedor, moneda, precio, inicial, pagado, pendiente del inicial, atrasado, cuotas atrasadas, próxima fecha, saldo a la entrega.
  - Prospectos: llegó, nombre, teléfono, correo, proyecto, unidad, origen, estado, lo atiende, contactado el, venta, motivo de descarte.
  - Comisiones: venta, fecha de separación, vendedor, tipo de vendedor, comprador, proyecto, unidad, moneda, precio, regla, comisión, estado, ganada el, pagada el, referencia.
- `ConstructoraSettings.show_rate_credit` (bool, por defecto `True`; es la U3). El crédito «Tasa: Divisa» (`credit` en `exchange-rates/today/` y en el pago; línea en el recibo PDF y en el reporte) se muestra si `show_rate_credit` **o** la tasa usada vino de la referencia (`rate_source == 'bcrd'` y no editada). Es decir: sólo se oculta cuando el tenant lo apagó **y** la tasa se escribió a mano. El recibo PDF gana la línea de crédito bajo esa misma regla.

- [ ] **Step 1: Tests que fallan**: cada export responde CSV con BOM y nombre de archivo; respeta `status`, proyecto y `search`; un cajero sin `commissions.view` → 403 en comisiones; un nombre `=HYPERLINK(...)` sale prefijado; 5 001 filas (con el tope bajado en el test) → 400; montos `133894.00` y moneda `USD` en su columna; crédito: por defecto el recibo de un pago con tasa de referencia lleva «Tasa: Divisa»; con `show_rate_credit=False` y tasa de referencia **sigue** saliendo; con `False` y tasa manual no sale ni en el PDF ni en `credit`; autorización de rutas nuevas.
- [ ] **Step 2–4:** FAIL → implementar → PASS y suite completa.
- [ ] **Step 5:** Commit `feat(constructora): exportar ventas, prospectos y comisiones a CSV; crédito de la tasa opcional`.

---

## Encaje en el frontend (añadidos a las tareas del Plan 3)

Las tareas 5–8 y 10–13 del Plan 3 se ejecutan después de las seis de arriba, con su texto original **más** lo siguiente. Donde el Plan 3 diga «U6: no entra», manda esta sección.

| Tarea del Plan 3 | Añadidos |
|---|---|
| **5 · Ventas: lista y asistente** | Botón «Exportar» en la lista (descarga con los filtros puestos). Paso 1: «Agregar co-comprador» (segundo `CustomerPicker`, no puede ser el mismo cliente) y el vendedor con su tipo («Carlos Tejada · externo»), desde `sellers/`. «Guardar borrador» en todos los pasos (crea o actualiza `sale-drafts/`), lista «Borradores» en la página de ventas con «Continuar» y «Borrar»; `?draft=<id>` reabre el asistente donde quedó y al confirmar manda `draft`. Paso 4: casilla «Abrir la promesa de compraventa al confirmar». En la lista, las `separada` muestran «vence el …» o «vencida» (`hold_expires_on`, `hold_expired`) y el filtro «Bloqueos vencidos». |
| **6 · Detalle de venta** | Co-comprador en la cabecera (poner/quitar con `sales.create`). Bloque «Promesa de compraventa»: «Generar» (PDF) y «Marcar firmada» con fecha / «firmada el …». En «Avisos»: «Recordatorio N días antes — cuota 7 · se envía el 27 abr» (`next_reminder`), o «apagado» con enlace a Configuración. «Vendedor · externo/oficina». En una `separada`: «Liberar unidad» (= `CancelSaleDialog` con el motivo precargado «Separación liberada») y el vencimiento del bloqueo. `CancelSaleDialog` pide código (`TotpAuthorizationDialog`) si `cancel_requires_totp`. `PaymentsTable`: método «Zelle» y enlace «Comprobante» si `has_voucher`. |
| **7 · Pagos** | Método «Zelle» (siempre a banco). Campo «Comprobante» (foto o PDF, ≤10 MB, validado en cliente; se manda multipart) y, en el detalle, «Subir/Cambiar comprobante» en pagos que no lo tienen. Sólo las monedas de `accepted_currencies` (más la de la venta). Con `allocate_oldest_first=false` no hay «al vencimiento más viejo»: se entra directo a «Elegir a mano». La tasa precargada es la que devuelve `today/` (ya resuelve `rate_side`); con `manual` y sin tasa del día se explica. U1 = A: efectivo fijo en RD$ con el texto del Plan 3. |
| **8 · Reacomodo** | Motivo opcional si `replan_requires_reason=false`. |
| **10 · Comisiones** | Columna y filtro «Tipo» (externo/oficina) y KPI «Vendedores: 2 externos · 1 de oficina». Selección de filas + «Pagar las ganadas» (`pay-batch`; sólo `ganada` de una misma moneda; el diálogo muestra cuántas y el total). «Exportar». `PayCommissionDialog` (individual y lote) pide código si `commission_pay_requires_totp`. Fechas rotuladas «Ventas separadas entre» (U4). |
| **11 · Configuración** | Secciones nuevas o ampliadas: **Monedas y tasa** (monedas aceptadas RD$/US$; «De dónde sale la tasa»: automática, venta, compra, la pone la oficina; «Mostrar el crédito de la tasa» con la nota de cuándo se puede ocultar). **Reglas de las ventas** (aplicar al vencimiento más viejo; reacomodo pide motivo; cancelar venta pide código; pagar comisión pide código; días de bloqueo, 0 = no vence; recordatorio encendido + días; «Cobrar interés o mora» dibujado apagado y fijo con «No disponible»). **Promesa de compraventa** (editor de cláusulas con aviso «modelo — revisar con su abogado» y «Ver ejemplo»). **Vendedores** (lista con tipo externo/oficina). El resto como el Plan 3. |
| **3/4 · Proyectos (retoque)** | Galería en el detalle de proyecto: subir, ordenar, quitar, pie de foto; la primera es la portada. En la lista de proyectos, tabla «Separadas por confirmar» con «vence el …», «Liberar» y «Confirmar depósito»; pestaña «Borradores» = proyectos `planificado`; en «Nuevo proyecto», «Guardar como borrador» crea el proyecto `planificado` sin unidades. «Exportar» en Prospectos (retoque de la tarea 9). Va como tarea propia **«Task 4b»**, después de la 8. |
| **12 · Página pública** | Carrusel con `photos` del proyecto. |
| **13 · Barrido** | El e2e registra un pago por Zelle con comprobante; la tabla de permisos incluye las rutas nuevas; capturas de las pantallas con los añadidos. |

## Después de la última tarea

Como en el Plan 3: revisión final de toda la rama (`e16655e..HEAD`), una ola de arreglos, re-revisión, memoria y ClickUp. Sin push ni merge hasta que Juan lo diga.
