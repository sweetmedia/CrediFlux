# Moneda por objeto (barrido de «RD$» fijo, parte 1) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada monto que pertenece a UN objeto (préstamo, cuota, pago, garantía, condonación, promesa, cliente) se guarda y se muestra en SU moneda, y se puede prestar en una moneda admitida distinta de la por defecto.

**Architecture:** Primero se arregla la escritura (un pago, una promesa, un ingreso nunca caen a DOP por el `default_currency='DOP'` del MoneyField), luego los serializers exponen la moneda de cada objeto y los textos del backend (WhatsApp, contratos, PDFs, errores, IA por objeto) la usan. En el frontend, `money()` pasa a exigir la moneda, de modo que `tsc` señala cada llamada que falta. Los TOTALES de varios objetos quedan para la parte 2 (`2026-12-09-moneda-2-totales.md`).

**Tech Stack:** Django 5 + DRF + djmoney (MoneyField con columna `<campo>_currency`), django-tenants; Vite + React 19 + TanStack Query; vitest, pytest.

**Spec:** este plan + inventario `/private/tmp/claude-501/-Users-JuanPerez-Documents-Django-Projects-CrediFlux-v2/13e9cfec-d142-4fb3-b008-5f3c2114fff0/scratchpad/moneda-inventario.md` (copiarlo a `docs/superpowers/plans/2026-12-09-moneda-inventario.md` en la tarea 1). Decisiones de Juan: DOP por defecto; la financiera presta en varias monedas; «RD$» fijo o «USD» suelto es bug; nunca se suman monedas distintas (parte 2).

## Global Constraints

- Rama `fix/moneda-resto` en el worktree `/Users/JuanPerez/Documents/Django Projects/CrediFlux-v2-f3-nucleo`, desde `feat/f3-ui` f719cbe. Sin push ni deploy. No commitear `backend/media/`.
- Commits en español al estilo del repo (`fix(pagos): …`), cada uno termina con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Símbolos: los de `SIMBOLOS_MONEDA` (backend `apps/tenants/currency.py`, frontend `lib/utils/currency.ts`): DOP «RD$», USD «US$», EUR «€», GBP «£»; código desconocido → el propio código. Formato: símbolo + espacio + monto (`RD$ 1,234.00`).
- La moneda de un préstamo es `loan.principal_amount.currency` (ya expuesta como `currency` en `LoanSerializer`/`LoanListSerializer`). Todo lo que cuelga de un préstamo (cuotas, pagos, condonaciones, promesas) va en esa moneda.
- Ingresos de cliente y garante, garantías y movimientos manuales de caja: moneda por defecto de la financiera (`tenant.default_currency`).
- LEGIT, no tocar: facturación e-CF/DGII (por ley en DOP; `billing/*`, `ecf_provider.py`), precios del plan SaaS en `register/page.tsx`, denominaciones de caja, plantillas de ejemplo de Meta en `whatsapp_templates.py`, seeds, fallbacks `?? 'DOP'`, la tabla de símbolos, el selector de moneda de políticas.
- `frontend/app/billing/dgii-reports/page.tsx` muestra cifras DOP: su símbolo es «RD$» fijo a propósito (hoy usa `config.currency_symbol`, que es un bug si la por defecto no es DOP).
- Cada rama deja su entrada `changelog.d/moneda-por-objeto.md` (ver `changelog.d/README.md`; una línea por viñeta, sin enlaces ni `<!--`). Validar con `node scripts/release/release.mjs --revisar`.
- Bases de pruebas: vitest 860 + 1 fallo esperado; pytest `apps/loans` 1143 y `apps/tenants` 192 por separado (juntos fallan 10 previos por contaminación de estado: no es de esta rama).

## Review Focus

1. Un pago a un préstamo en US$ se guarda en USD con sus `principal_paid/interest_paid/late_fee_paid` y sus líneas `PaymentAllocation` en USD, y el movimiento de caja que genera también (tarea 1).
2. Un préstamo en US$ creado desde el asistente valida contra los topes de US$ (`policy_for(tenant, 'USD')`) y no contra los de DOP (tarea 9).
3. Un cliente cuya financiera tiene por defecto USD: el ingreso tecleado en el alta se guarda en USD y se ve «US$» al editarlo (tareas 1 y 5).
4. El contrato de un préstamo en US$ dice «DÓLARES ESTADOUNIDENSES» en letras y «US$» en cifras, incluida la cláusula de mora fija (que sale de la política de esa moneda) (tarea 3).
5. Un préstamo cuya moneda ya no está admitida en la política sigue mostrándose y cobrándose en su moneda (nada filtra por moneda admitida al LEER) (tareas 2, 4).

---

### Task 1: La escritura nunca cae a DOP por omisión

**Files:**
- Modify: `backend/apps/loans/serializers.py` (`LoanPaymentCreateSerializer` ~547, `CollectionContactCreateSerializer` ~1179, `CustomerSerializer` ~128)
- Modify: `backend/apps/loans/services/payment_allocation.py` (si las líneas no heredan la moneda del pago)
- Create: `backend/apps/loans/management/commands/revisar_monedas.py`
- Test: `backend/apps/loans/tests/test_moneda_escritura.py`
- Copy: inventario → `docs/superpowers/plans/2026-12-09-moneda-inventario.md`

**Interfaces:**
- Produces: pagos, asignaciones, promesas e ingresos siempre con moneda explícita; comando `revisar_monedas [--corregir]`.

- [ ] **Step 1: Write the failing tests** en `test_moneda_escritura.py` (usar fábricas de `backend/tests/factories.py`, fixtures `tenant_schema`, `auth_client`):
  - `test_pago_toma_la_moneda_del_prestamo`: préstamo con `principal_amount=Money(1000,'USD')`, POST a `/api/loans/payments/` con `amount` plano (sin `amount_currency`) → `payment.amount.currency.code == 'USD'`, y `principal_paid`, `interest_paid`, `late_fee_paid` y cada `PaymentAllocation` del pago en `'USD'`.
  - `test_pago_con_moneda_distinta_se_rechaza`: mismo préstamo, `amount_currency='DOP'` → 400 con mensaje que nombra «US$».
  - `test_promesa_toma_la_moneda_del_prestamo`: POST de gestión con `promise_amount` → `promise_amount.currency.code == 'USD'`.
  - `test_ingreso_del_cliente_en_moneda_por_defecto`: tenant con `default_currency='USD'`, POST de cliente con `monthly_income` → `'USD'`; un PATCH no cambia la moneda de un ingreso ya guardado.
  - `test_revisar_monedas_lista_y_corrige`: pago en DOP sobre préstamo USD (creado a mano con la ORM) → `call_command('revisar_monedas')` imprime el pago y no cambia nada; con `--corregir` el pago y sus asignaciones quedan en USD.
- [ ] **Step 2:** `cd backend && uv run pytest apps/loans/tests/test_moneda_escritura.py -q` → FAIL.
- [ ] **Step 3: Implement.** En `LoanPaymentCreateSerializer.validate`/`create`: la moneda es la del préstamo; si viene `amount_currency` distinta → `ValidationError({'amount': 'El préstamo es en {símbolo}; el pago va en esa moneda.'})`. Asegurar que `allocate()`/`PaymentAllocation` y los campos `*_paid` del pago usan esa moneda. Promesa: igual patrón con `loan`. Cliente: igual que `GuarantorSerializer.create` (~1438), sólo en `create`. Comando `revisar_monedas`: recorre los esquemas de tenant (`tenant_context`), lista pagos/asignaciones/promesas/cuotas cuya moneda ≠ la del préstamo; `--corregir` las reescribe a la del préstamo dentro de `transaction.atomic`.
- [ ] **Step 4:** tests PASS; `uv run pytest apps/loans -q` sin nuevos fallos.
- [ ] **Step 5: Commit** `fix(pagos): un pago, sus asignaciones y una promesa van en la moneda del préstamo y el ingreso del cliente en la moneda por defecto; comando revisar_monedas`.

### Task 2: Los serializers exponen la moneda de cada objeto

**Files:**
- Modify: `backend/apps/loans/serializers.py` — `LoanScheduleSerializer` (~392), `LoanPaymentSerializer` (~423), `LoanPaymentDetailSerializer` (~497, incl. sus `allocations`), `CollateralSerializer` (~306), `LateFeeWaiverSerializer` (~1538), `CollectionContactSerializer` (~1157)
- Modify: `backend/apps/cashbox/serializers.py` — `CashMovementSerializer`, `CashSessionSerializer`
- Test: `backend/apps/loans/tests/test_moneda_serializers.py`, `backend/apps/cashbox/tests/test_moneda_serializers.py`

**Interfaces:**
- Produces (campo `currency: str`, código ISO, sólo lectura, en cada objeto): schedule, payment (lista, detalle y cada línea de `allocations`), collateral, waiver, collection contact, cash movement, cash session. TS: añadir `currency: string` a los tipos correspondientes en `frontend/types/index.ts` (y `lib/api/*` si definen los suyos).

- [ ] **Step 1: Failing tests** — uno por serializer: objeto en USD → `data['currency'] == 'USD'`; garantía creada en la moneda por defecto aunque el préstamo sea de otra → su propia moneda.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** `currency = serializers.SerializerMethodField()` leyendo la columna djmoney del campo principal (`total_amount`, `amount`, `estimated_value`, `promise_amount`, `opening_balance`); para `promise_amount` nulo, la del préstamo.
- [ ] **Step 4:** PASS; `npm run typecheck` limpio tras añadir los tipos.
- [ ] **Step 5: Commit** `feat(api): cuotas, pagos, garantías, condonaciones, gestiones y caja exponen su moneda`.

### Task 3: Textos del backend en la moneda del objeto

**Files:**
- Modify: `backend/apps/tenants/currency.py` — añadir `nombre_moneda_letras(codigo) -> str`
- Modify: `backend/apps/loans/utils_whatsapp.py` (71-177), `utils_contracts.py` (84, 133, 177-179, 224, 279, 324-340, 425), `utils_pdf.py` (45, 188, 241), `reports.py` (`PaymentReceiptReport._fmt_money` 441, `CustomerStatementReport._fmt_money` 729 por préstamo, `LoanBalanceReport` cabecera, `SimulationReport._money` 1068), `views.py:900`, `services/payment_allocation.py:59,218`, `backend/apps/core/views.py:530`
- Test: `backend/apps/loans/tests/test_moneda_textos.py`

**Interfaces:**
- Consumes: `formato_monto(valor, moneda)`, `simbolo_moneda(codigo)` (existentes en `apps/tenants/currency.py`).
- Produces: `nombre_moneda_letras('DOP') == 'PESOS DOMINICANOS'`, `'USD' -> 'DÓLARES ESTADOUNIDENSES'`, `'EUR' -> 'EUROS'`, `'GBP' -> 'LIBRAS ESTERLINAS'`, otro → el código. `SimulationReport` recibe `currency` en `data` (la añade la tarea 6).

- [ ] **Step 1: Failing tests**: recordatorio de WhatsApp de una cuota USD contiene «US$» y no «RD$»; contrato de préstamo USD contiene «DÓLARES ESTADOUNIDENSES» y «US$», y la cláusula de mora fija usa el `late_fee_fixed_amount` de `policy_for(tenant,'USD')`; el texto de recibo PDF (extraer con `pypdf` como hacen las pruebas de impresos existentes, o probar `_fmt_money` directamente) dice «US$»; error de `MontoExcedido` sobre préstamo USD nombra «US$»; error de condonar mora (views.py:900) nombra la moneda de la cuota; subtítulo de búsqueda global de un pago USD.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** sustituir cada `tenant.currency_symbol`/`'RD$'` por `formato_monto(x, moneda_del_objeto)`; `amount_to_words_es(..., nombre_moneda_letras(moneda))`. El estado de cuenta: cada préstamo con su moneda; sus 4 totales generales son de la parte 2: no tocarlos aquí.
- [ ] **Step 4:** PASS; `uv run pytest apps/loans -q` sin nuevos fallos.
- [ ] **Step 5: Commit** `fix(textos): WhatsApp, contratos, PDFs y errores usan la moneda del préstamo, el pago o la cuota`.

### Task 4: Frontend — `money()` exige moneda; préstamos y pagos

**Files:**
- Modify: `frontend/app/customers/format.ts:31` (`money`), re-exportes en `app/loans/format.ts`, `app/payments/format.ts`
- Modify: `app/loans/page.tsx` (cabeceras 100/134 y filas; NO los KPIs, parte 2), `app/loans/PrestamosMovil.tsx`, `app/loans/[id]/page.tsx`, `app/loans/[id]/tabs.tsx`, `app/loans/[id]/PrestamoMovil.tsx`, `app/payments/page.tsx` (filas y cabecera 117; NO los KPIs), `app/payments/[id]/page.tsx`, `app/payments/new/page.tsx` (incl. prefijo del input 651), `components/payments/ReversePaymentDialog.tsx:119`
- Test: `frontend/app/customers/format.test.ts` (o el existente), pruebas de página existentes de loans/payments

**Interfaces:**
- Produces: `money(n: number|string|null|undefined, moneda: string, decimals = 2): string` → `formatMoney(n, simboloMoneda(moneda) + ' ', decimals)`. La moneda es OBLIGATORIA (sin default) para que `tsc` marque cada llamada. `amount()` no cambia. Cabeceras de columna sin símbolo («Monto», «Balance», «Cuota», «Saldo»): el símbolo va en cada celda.
- Consumes: `currency` de la tarea 2.

- [ ] **Step 1: Failing tests**: `money(1234.5,'USD') === 'US$ 1,234.50'` (ojo: `formatMoney` usa locale `es-DO`; fijar la expectativa a lo que devuelve hoy para DOP con el nuevo símbolo); prueba de render del detalle de un préstamo con `currency:'USD'` → «US$» en KPIs, cronograma y pagos, sin «RD$»; `payments/new` con préstamo USD → prefijo del monto «US$».
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** cambiar la firma y arreglar las llamadas que señale `npm run typecheck` en los archivos de esta tarea. Las llamadas de dashboard/clientes/cobranza que `tsc` señale fuera de esta tarea: pasar la moneda del objeto si la fila la trae; si es un TOTAL, pasar `monedaDefecto` de `useConfig().config.currency` con comentario `// parte 2: total por moneda` — así compila y la parte 2 lo encuentra.
- [ ] **Step 4:** `npm test` y `npm run typecheck` verdes.
- [ ] **Step 5: Commit** `fix(prestamos): préstamos y pagos muestran cada monto con la moneda de su préstamo o su pago`.

### Task 5: Frontend — clientes, cobranza por fila, cobrador, caja por objeto

**Files:**
- Modify: `app/customers/page.tsx` (sólo cabecera; el balance por cliente es parte 2), `app/customers/[id]/page.tsx` (próxima cuota, ingreso: `monthly_income_currency`), `app/customers/[id]/tabs.tsx`, `app/customers/[id]/ClienteMovil.tsx` (139), `app/customers/[id]/edit/form.ts:179`, `app/customers/[id]/edit/page.tsx:428`, `app/customers/new/steps/Laboral.tsx:54`, `app/customers/new/steps/Confirmar.tsx:96`, `app/collections/contacts/page.tsx`, `app/collections/contacts/new/page.tsx`, `app/collections/reminders/new/page.tsx`, `app/collections/reports/estado-cuenta/page.tsx`, `app/collections/reports/clientes/page.tsx` (ingreso), `app/collector/page.tsx` (filas: `schedule.currency`, quitar el fantasma `total_amount_currency`), `app/cashbox/page.tsx` (montos de movimientos y sesión con su `currency`; alta manual con `amount_currency` = moneda de la sesión en vez de `'DOP'`), `app/billing/dgii-reports/page.tsx:99-104` («RD$» fijo, ver Global Constraints)
- Test: pruebas de página existentes + nuevas donde no haya

**Interfaces:**
- Consumes: tareas 2 y 4. Ingresos: la moneda por defecto para inputs nuevos (`useConfig().config.currency`), la guardada (`monthly_income_currency`) para mostrar/editar.

- [ ] **Step 1: Failing tests**: alta de cliente con financiera USD → prefijo «US$» en Laboral y Confirmar; ficha de cliente con préstamo USD → próxima cuota «US$»; nueva gestión sobre préstamo USD → prefijo del monto prometido «US$»; cobrador con cuota USD → «US$»; caja con movimiento USD → «US$».
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementar; los TOTALES (sumas JS) de estas páginas se dejan con la moneda por defecto y el comentario `// parte 2: total por moneda`.
- [ ] **Step 4:** verde. `grep -rnE "RD\\\$" frontend/app frontend/components | grep -vE "test|novedades"` sólo deja LEGIT y totales marcados `parte 2`.
- [ ] **Step 5: Commit** `fix(clientes): clientes, gestiones, cobrador y caja muestran cada monto en su moneda`.

### Task 6: Calculadora en la moneda elegida

**Files:**
- Modify: `frontend/app/calculator/page.tsx` (28, 97-143, 313, 401), `backend/apps/loans/serializers.py` (`CalculatorInputSerializer`: `currency` opcional, por defecto `tenant.default_currency`, debe estar admitida), `backend/apps/loans/views.py` (`LoanCalculatorView` y el PDF pasan `currency` a `SimulationReport`)
- Test: `frontend/app/calculator/page.test.tsx` (existente o nuevo), `backend/apps/loans/tests/test_calculadora_moneda.py`

**Interfaces:**
- Consumes: `/api/loans/policy/` (`default_currency`, monedas admitidas — ver `app/settings/loans/useBorradorPolitica.ts` para el nombre del campo), `simboloMoneda`.
- Produces: `POST /api/loans/calculate/` y `/calculate/pdf/` aceptan `currency`.

- [ ] **Step 1: Failing tests**: financiera con DOP+USD → la calculadora ofrece selector de moneda (sólo si hay más de una admitida), al elegir USD los prefijos y resultados dicen «US$»; con una sola moneda no hay selector. Backend: `currency` no admitida → 400; PDF con `currency='USD'` contiene «US$».
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `feat(calculadora): simula en cualquiera de las monedas admitidas`.

### Task 7: Asistente de IA — montos de un objeto en su moneda

**Files:**
- Modify: `backend/apps/ai/tools.py` (resumen_cliente 124-154 por préstamo, analizar_riesgo_cliente 241-242 con `monthly_income_currency`, clientes_en_mora 335 por fila, calcular_prestamo 391-398 en moneda por defecto, docstring 347), `backend/apps/ai/agents.py:57,81` (el prompt deja de decir «Usa RD$»: «Cada monto lleva el símbolo de su moneda; no sumes monedas distintas»), `frontend/app/ai/page.tsx:26`, `frontend/components/AIChatBubble.tsx:23` (ejemplos sin moneda fija: «un préstamo de 50,000»)
- Test: `backend/apps/ai/tests/test_moneda_tools.py`

**Interfaces:** Los totales de `dashboard_resumen`, `proyeccion_cobros` y los sumatorios de `resumen_cliente` son de la parte 2: aquí no se tocan.

- [ ] **Step 1:** tests: `resumen_cliente` de un cliente con préstamo USD lista ese préstamo con «US$»; `analizar_riesgo_cliente` muestra el ingreso con su símbolo; prompt sin «RD$».
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `fix(ia): las herramientas del asistente dan cada monto en su moneda`.

### Task 8: Préstamo nuevo en otra moneda admitida

**Files:**
- Modify: `frontend/app/loans/new/schema.ts` (draft gana `moneda: string`, por defecto `policy.default_currency`; `simboloPolitica` pasa a `simboloDe(draft, policy)`; los topes salen de la vista de esa moneda), `frontend/app/loans/new/steps/Prestamo.tsx` (selector de moneda sólo si hay más de una admitida), `frontend/app/loans/new/page.tsx` y los pasos que usan `simboloPolitica` (envían `principal_amount_currency`), `backend/apps/loans/serializers.py` (`LoanCreateSerializer.to_internal_value` ~1032: respeta `principal_amount_currency` si está admitida; si no, 400 con `MonedaNoAdmitida`), `backend/apps/loans/views.py` (`calculate` del asistente: pasar la moneda)
- Test: `frontend/app/loans/new/schema.test.ts`, prueba de página del asistente, `backend/apps/loans/tests/test_prestamo_otra_moneda.py`

**Interfaces:**
- Consumes: `policy_for(tenant, moneda)` y `MonedaNoAdmitida` (backend `apps/tenants/currency.py`); en el frontend, la forma de los topes por moneda que expone `/api/loans/policy/` (mirar `useBorradorPolitica.vista(moneda)` para el mapeo; si la política del préstamo sólo expone los de la moneda por defecto, añadir `currency_limits` a la respuesta de `views_policy.py`).
- Produces: `validateStep(..., policy)` valida contra los topes de `draft.moneda`.

- [ ] **Step 1: Failing tests**: financiera DOP+USD con tope USD 5,000 → monto USD 6,000 da el error «El monto pasa el máximo de la política (US$ 5,000)»; con DOP no; con una sola moneda no aparece selector; backend: crear con `principal_amount_currency='USD'` guarda USD y aplica los topes de USD; con moneda no admitida → 400.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `feat(prestamos): el asistente presta en cualquiera de las monedas admitidas`.

### Task 9: Entrada de changelog y verificación de la parte 1

**Files:**
- Create: `changelog.d/moneda-por-objeto.md` (`tipo: mejora` porque las tareas 6 y 8 añaden funciones; `area: Préstamos`)

- [ ] **Step 1:** escribir la entrada (Changelog: pagos en la moneda del préstamo; montos con su símbolo en préstamos, pagos, clientes, cobranza, caja, contratos, WhatsApp, PDFs; calculadora y préstamo nuevo en otra moneda admitida. Interno: tareas, comando `revisar_monedas` y nota de despliegue: correrlo en producción tras desplegar, primero sin `--corregir`).
- [ ] **Step 2:** `node scripts/release/release.mjs --revisar` OK; `cd frontend && npm test && npm run typecheck`; `cd backend && uv run pytest apps/loans -q && uv run pytest apps/tenants -q && uv run pytest apps/cashbox apps/ai -q`.
- [ ] **Step 3: Commit** `docs(changelog): entrada de la moneda por objeto`.
