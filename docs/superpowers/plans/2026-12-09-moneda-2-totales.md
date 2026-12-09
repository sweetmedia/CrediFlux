# Totales por moneda (barrido de «RD$» fijo, parte 2) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ningún total de CrediFlux suma montos de monedas distintas: cada KPI da un total por moneda («RD$ 1.2M · US$ 15K») y cada gráfico o tabla de un tablero se calcula para una moneda, con selector si hay más de una.

**Architecture:** Un helper de backend agrupa cualquier agregado por la columna `*_currency` que le toca y devuelve un diccionario por moneda (la por defecto primero). Los KPIs reciben ese diccionario; los gráficos y tablas de los tableros aceptan `?moneda=` y devuelven `monedas` (las que tienen datos). En el frontend, un componente `MontosPorMoneda` pinta el diccionario, `SelectorMoneda` aparece sólo con dos o más monedas, y `sumarPorMoneda` sustituye los `reduce` de las páginas que suman en JS.

**Tech Stack:** Django ORM (`.values('<campo>_currency').annotate(Sum(...))`), DRF; React 19, TanStack Query; vitest, pytest.

**Spec:** este plan + parte 1 (`2026-12-09-moneda-1-por-objeto.md`, debe estar terminada: da `currency` por objeto) + inventario `2026-12-09-moneda-inventario.md` §3 (lista de endpoints agregados con su forma actual). Decisión de Juan (9-dic): «Un total por moneda: si sólo hay una moneda se ve igual que hoy con su símbolo; si hay varias, el KPI enseña «RD$ 1.2M · US$ 15K» y los reportes agrupan por moneda.»

## Global Constraints

- Mismas que la parte 1 (rama `fix/moneda-resto`, commits con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, sin push, símbolos, LEGIT).
- Forma de un total monetario en la API: `{"DOP": "1200000.00", "USD": "15000.00"}` — claves = código ISO, valores = texto con 2 decimales, la moneda por defecto de la financiera primero y luego por código; una moneda sin datos no aparece; sin ninguna, `{}` (el frontend pinta «RD$ 0» con la por defecto).
- Los conteos (préstamos, clientes, cuotas) siguen siendo un número total: no dependen de la moneda.
- Porcentajes (PAR, % de cartera, eficiencia, pct por tramo) se calculan DENTRO de una moneda. En KPIs que son porcentaje se usa la moneda seleccionada del tablero (por defecto, la por defecto de la financiera).
- Gráficos y tablas de tableros: parámetro `?moneda=XXX` (por defecto `tenant.default_currency`); la respuesta añade `monedas: ["DOP","USD"]` (las que tienen datos en el ámbito del tablero, la por defecto siempre incluida) y `moneda` (la usada).
- Campos de moneda por modelo: Loan `principal_amount_currency`; LoanSchedule `total_amount_currency` (o `loan__principal_amount_currency`); LoanPayment `amount_currency`; PaymentAllocation `payment__amount_currency`; CollectionContact `promise_amount_currency`; CashMovement `amount_currency`; Customer.balance → `loans__principal_amount_currency`. Las expresiones anotadas (`_saldo`, `_p`, `_debe`, `_vencido`, `_mora`) son Decimal: agrupar por la columna de moneda del modelo base.
- Orden de clientes por balance (`?ordering=balance`): por el balance en la moneda por defecto.
- No se convierte entre monedas (no hay tasas).
- Changelog: `changelog.d/moneda-totales.md`, `tipo: corregido`, `area: Tableros y reportes`.

## Review Focus

1. Financiera con una sola moneda: cada pantalla se ve igual que antes salvo el símbolo correcto (sin «·», sin selector) — pinear con una prueba por tablero.
2. Financiera con préstamos sólo en USD aunque la por defecto sea DOP: los KPIs dicen «US$ …», no «RD$ 0 · US$ …» (la por defecto sólo aparece si tiene datos; «RD$ 0» sólo cuando ninguna moneda tiene datos) — test en la tarea 1 (`formatMontos({USD:'5'},'DOP')` → `'US$ 5'`).
3. PAR y % sobre cartera con dos monedas: el % de cada moneda usa sólo su cartera (no el total mezclado).
4. Cierre de caja con un cobro en US$ en una sesión en RD$: el esperado y la diferencia sólo cuentan RD$; el cobro en US$ aparece aparte y no descuadra la caja.
5. «Neto» de recaudado vs desembolsado se calcula por moneda, nunca restando monedas distintas.

---

### Task 1: Helpers de totales por moneda (backend y frontend)

**Files:**
- Create: `backend/apps/core/montos.py`
- Create: `frontend/lib/utils/montos.ts`, `frontend/components/cf/MontosPorMoneda.tsx`, `frontend/components/cf/SelectorMoneda.tsx`
- Test: `backend/apps/core/tests/test_montos.py`, `frontend/lib/utils/montos.test.ts`, `frontend/components/cf/MontosPorMoneda.test.tsx`, `frontend/components/cf/SelectorMoneda.test.tsx`

**Interfaces:**
- Produces (backend):
  - `sumar_por_moneda(qs, campo_moneda: str, expr, *, defecto: str) -> dict[str, str]` — `qs.values(campo_moneda).annotate(t=Sum(expr))`, descarta totales nulos o 0, ordena con `defecto` primero, valores `f'{t:.2f}'`.
  - `agregados_por_moneda(qs, campo_moneda, *, defecto, **aggs) -> dict[str, dict[str, Decimal]]` para varios Sum a la vez (lo usan las tareas 2–6).
  - `monedas_con_datos(qs, campo_moneda, *, defecto) -> list[str]` (la por defecto siempre incluida, primero).
  - `moneda_de_request(request, *, defecto) -> str` — lee `?moneda=`, 400 (`ValidationError`) si no es un código de 3 letras mayúsculas.
- Produces (frontend):
  - `type Montos = Record<string, string | number>`
  - `sumarPorMoneda<T>(filas: T[], moneda: (f: T) => string, monto: (f: T) => number | string | null | undefined): Montos` (orden: primera aparición; `ordenarMontos(m, defecto)` lo pone primero).
  - `formatMontos(m: Montos, defecto: string, opts?: { corto?: boolean; decimales?: number }): string` → `'RD$ 1.2M · US$ 15K'` con `corto` (usar `lib/format/montoCorto.ts`), `'RD$ 0'` si vacío.
  - `<MontosPorMoneda montos={m} corto? />` (usa `useConfig().config.currency` como defecto) y `<SelectorMoneda monedas={string[]} value onChange />` (no renderiza nada con menos de 2; tabs con `cf-*`, accesible: `role="tablist"`).

- [ ] **Step 1: Failing tests**: backend con préstamos DOP 100 y USD 50, defecto DOP → `{'DOP':'100.00','USD':'50.00'}`; defecto USD → USD primero; sin filas → `{}`; `moneda_de_request` con `moneda=usd` → 400. Frontend: `formatMontos({USD:'15000',DOP:'1200000'},'DOP',{corto:true})` → `'RD$ 1.2M · US$ 15K'`; `formatMontos({},'DOP')` → `'RD$ 0'`; `SelectorMoneda` con 1 moneda no renderiza; con 2 cambia con clic.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `feat(montos): helpers de totales por moneda en backend y frontend`.

### Task 2: Listas de préstamos, pagos y clientes

**Files:**
- Modify: `backend/apps/loans/views.py` — `LoanViewSet.stats` (~1092: `active_balance`, `pending_amount`, `overdue_30_amount`, `disbursed_month_amount` pasan a forma Montos), `LoanViewSet.statistics` (~1058: `total_disbursed`, `total_outstanding`, `total_collected`), `LoanPaymentViewSet.stats` (~1487: `today.amount`, `month.amount`, `month.late_fee_amount`, `reversed_month.amount`, `methods[].amount` → por moneda; `methods[].pct` dentro de la moneda por defecto), `CustomerViewSet._annotate_list` (~112) y `CustomerListSerializer.get_total_balance` (~262: `total_balance` → Montos; `_total_balance` para ordenar = moneda por defecto)
- Modify: `frontend/app/loans/page.tsx` (KpiStrip 292-311), `frontend/app/payments/page.tsx` (298-348), `frontend/app/customers/page.tsx` + `ClientesMovil.tsx` (columna Balance), tipos en `lib/api/*`
- Test: `backend/apps/loans/tests/test_totales_listas.py`; pruebas de página de loans/payments/customers

**Interfaces:** Consumes tarea 1. Los KPIs pasan `value={<MontosPorMoneda montos=… corto />}` y dejan de pasar `currency`.

- [ ] **Step 1: Failing tests** (backend: cada endpoint con datos DOP+USD da los dos totales separados; frontend: KPI con dos monedas muestra «RD$ … · US$ …», con una sólo su símbolo).
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `fix(totales): préstamos, pagos y clientes totalizan por moneda`.

### Task 3: Tablero de mora

**Files:**
- Modify: `backend/apps/loans/services/overdue_board.py` (`resumen` ~174: `saldo_en_riesgo`, `vencido`, `mora`, `promesas.monto` → Montos; `pct_cartera` → `{moneda: pct}`; `_fila` ~51 y `views_overdue.py` añaden `moneda` por fila)
- Modify: `frontend/app/loans/overdue/page.tsx` (cabeceras sin símbolo, celdas con `money(x, fila.moneda)`, KPIs 353-368, barra de seleccionados 460 + `sumaVencido` 47-49 → `sumarPorMoneda`), `frontend/app/loans/overdue/MoraMovil.tsx`
- Test: `backend/apps/loans/tests/test_overdue_board_monedas.py`, prueba de la página

- [ ] **Step 1: Failing tests**: dos préstamos vencidos (DOP, USD) → `resumen.vencido == {'DOP':…, 'USD':…}`, cada fila con su `moneda`; seleccionar ambos en la UI → «2 seleccionados · RD$ … · US$ …».
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `fix(mora): el tablero de mora totaliza por moneda y cada fila lleva la suya`.

### Task 4: Dashboard de gerencia

**Files:**
- Modify: `backend/apps/loans/views_dashboard.py` (`ManagerDashboardView`: lee `moneda_de_request`, responde `moneda` y `monedas`; `_solicitudes` ~107: `monto` → Montos, filas con `moneda`), `backend/apps/loans/services/portfolio.py` (`cartera` ~208 → `bruta` Montos; `antiguedad` ~233, `par` ~253, `por_tipo` ~361, `eficiencia` ~274, `recaudado_vs_desembolsado` ~299, `programado_vs_cobrado` ~316 reciben `moneda` y filtran por ella), `backend/apps/loans/services/collections_desk.py` (`cuotas_hoy` ~386 `total/cobrado` → Montos, filas con `moneda`; `sin_gestion` filas con `moneda`)
- Modify: `frontend/app/dashboard/Gerencia.tsx` (hero 391 → `MontosPorMoneda`; `SelectorMoneda` junto al título de la sección de gráficos; cabeceras 121/163/639 sin «RD$»), `frontend/app/dashboard/InicioMovil.tsx` (`Rd` 19 y KPIs), `frontend/app/dashboard/comun.tsx` (161-183), `components/cf/charts/BarChart.tsx`/`HBars.tsx` sólo si necesitan recibir el formateador con la moneda (ya aceptan `format`)
- Test: `backend/apps/loans/tests/test_dashboard_monedas.py`, pruebas de `Gerencia`/`InicioMovil`

**Interfaces:** query `['dashboard','manager', moneda]`; el selector cambia `moneda` y refetch.

- [ ] **Step 1: Failing tests**: cartera DOP+USD → `cartera.bruta` con ambos; `?moneda=USD` → `antiguedad`, `par`, `programado_vs_cobrado` sólo con préstamos USD y `monedas == ['DOP','USD']`; UI: con dos monedas hay selector y el hero muestra ambas; con una, ni selector ni «·».
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `fix(dashboard): gerencia totaliza por moneda y sus gráficos se ven por moneda`.

### Task 5: Dashboard de cobranza

**Files:**
- Modify: `backend/apps/loans/views_dashboard.py` (`CollectionsDashboardView`, `_alerta` ~99: `vencido` → `sumar` por `fila['moneda']`), `backend/apps/loans/services/collections_desk.py` (`vencido` ~153 → Montos; `mora_por_tramo` ~187 por `moneda` seleccionada; `cola` ~317 `en_juego` → Montos y filas con `moneda`; `_fila` ~135 con `moneda`)
- Modify: `frontend/app/dashboard/Cobranza.tsx` (KpiStrip 369-378, cabecera 215, filas 444-506, 560, 620-632)
- Test: `backend/apps/loans/tests/test_dashboard_cobranza_monedas.py`, prueba de `Cobranza`

- [ ] **Step 1–4:** como la tarea 4 para cobranza.
- [ ] **Step 5: Commit** `fix(dashboard): cobranza totaliza por moneda`.

### Task 6: Páginas que suman en el navegador

**Files:**
- Modify: `frontend/app/customers/[id]/resumen.ts:19` y `customers/[id]/page.tsx` (exposición, pagado: por moneda; «cuota/ingreso»: sólo con cuotas en la moneda del ingreso, y si hay cuotas en otra moneda la razón se calcula con las de la moneda del ingreso y se añade «+ US$ … en otra moneda»), `ClienteMovil.tsx`, `frontend/app/collections/page.tsx` (97-98), `collections/reports/{page,cartera,cuotas,vencimientos,pagos,caja-banco,promesas}/page.tsx`, `frontend/app/schedules/overdue/page.tsx` (141-142), `frontend/app/collector/page.tsx` (206, 499)
- Test: prueba de cada página tocada con filas DOP+USD (al menos: resumen.ts unitaria, collections/reports/page, schedules/overdue, collector)

**Interfaces:** Consumes `sumarPorMoneda`, `formatMontos`/`MontosPorMoneda` (tarea 1) y `currency` por fila (parte 1, tarea 2). Quitar los `formatCurrency` locales duplicados de estas páginas en favor de `money(x, moneda)`.

- [ ] **Step 1–4:** FAIL → implementar → PASS. Al final: `grep -rn "parte 2: total por moneda" frontend` vacío.
- [ ] **Step 5: Commit** `fix(cobranza): reportes, mesa de cobranza, cuotas vencidas, cobrador y ficha del cliente suman por moneda`.

### Task 7: Caja, estado de cuenta, DGII y asistente de IA

**Files:**
- Modify: `backend/apps/cashbox/views.py` (`close_session` ~138-145 y `session_summary` ~171-195: esperado y diferencia sólo en la moneda de la sesión — `opening_balance_currency`; los movimientos de otra moneda salen aparte como `otras_monedas: Montos`), `backend/apps/cashbox/models.py` (`total_inflows/outflows` ~112-129 filtran por la moneda de la sesión), `frontend/app/cashbox/page.tsx` (cierre: aviso «Cobros en otras monedas: US$ …, no cuentan en este cuadre»)
- Modify: `backend/apps/loans/reports.py` (`CustomerStatementReport` 1017-1020: los 4 totales por moneda, una línea por moneda)
- Modify: `backend/apps/billing/reports_dgii.py` (230-245): sólo pagos en DOP; los de otra moneda se cuentan y la respuesta añade `excluidos_otra_moneda: {cantidad, montos: Montos}`; `frontend/app/billing/dgii-reports/page.tsx` muestra el aviso «N pagos en otra moneda no se incluyen; requieren conversión a DOP»
- Modify: `backend/apps/ai/tools.py` (`dashboard_resumen` ~249-301, `resumen_cliente` sumatorios 135/153, `proyeccion_cobros` ~403-440: totales y `by_day` por moneda, texto «RD$ … · US$ …»)
- Modify: `backend/apps/ai/tools.py` (`analizar_riesgo_cliente`: `debt_ratio` y obligaciones sólo con préstamos en la moneda del ingreso del cliente; los de otra moneda se listan aparte sin entrar en la razón; test de la rama `obligaciones`)
- Decide: `LoanViewSet.dashboard_statistics` (~1161) y `CustomerViewSet.statistics` (~210) no tienen consumidor en el frontend: `grep` en `frontend/` y `backend/apps/ai`; si nadie los usa, pasar sus montos a Montos igual (mismo helper) en vez de borrarlos.
- Test: `backend/apps/cashbox/tests/test_cierre_monedas.py`, `backend/apps/loans/tests/test_estado_cuenta_monedas.py`, `backend/apps/billing/tests/test_dgii_monedas.py`, `backend/apps/ai/tests/test_totales_ia.py`

- [ ] **Step 1: Failing tests**: sesión DOP con cobro US$ 100 → esperado sin los 100 y `otras_monedas == {'USD':'100.00'}`; estado de cuenta de cliente DOP+USD → dos líneas de totales; 607 con un pago USD → excluido y contado; `dashboard_resumen` con DOP+USD → texto con «RD$» y «US$», sin una suma única.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `fix(totales): caja, estado de cuenta, reportes DGII y asistente separan las monedas`.

### Task 8: Changelog y verificación de la parte 2

- [ ] **Step 1:** `changelog.d/moneda-totales.md` (Changelog: tableros, listas, mora, cobranza, caja y reportes dan un total por moneda y nunca suman monedas distintas; con una sola moneda se ven igual. Interno: forma `Montos`, `?moneda=`, `monedas`; DGII excluye pagos en otra moneda — pendiente decidir conversión con Juan).
- [ ] **Step 2:** `node scripts/release/release.mjs --revisar`; `cd frontend && npm test && npm run typecheck`; `cd backend && uv run pytest apps/loans -q && uv run pytest apps/tenants apps/cashbox apps/billing apps/ai apps/core -q`; e2e `frontend/tests/e2e/rutas*.spec.ts` si el dev server del worktree está arriba.
- [ ] **Step 3:** `grep -rnE "RD\\\$" frontend/app frontend/components backend/apps | grep -vE "test|migrations|novedades"` → sólo LEGIT (lista del inventario §2 L y la sección LEGIT de la parte 1).
- [ ] **Step 4: Commit** `docs(changelog): entrada de los totales por moneda`.
