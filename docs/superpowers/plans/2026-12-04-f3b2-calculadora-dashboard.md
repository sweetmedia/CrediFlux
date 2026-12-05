# F3b-2 · Calculadora y dashboard por rol — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rehacer la calculadora y el dashboard con el diseño aprobado: dashboard de Gerencia y de Cobranza con cifras reales del servidor, y una calculadora que compara los cuatro métodos y lleva los términos al alta del préstamo.

**Architecture:** Dos servicios nuevos en el backend (`services/portfolio.py` para la cartera y `services/collections_desk.py` para cobranza) calculan todo en la BD a partir de cuotas, líneas de pago (`PaymentAllocation`) y gestiones; dos endpoints los exponen y sólo incluyen los bloques que el usuario puede ver. El frontend elige el dashboard por rol y dibuja los gráficos en SVG propio (como el prototipo), con tabla de datos accesible. La calculadora reusa `POST /api/loans/calculate/` (cuatro llamadas en paralelo) y añade un PDF de simulación.

**Tech Stack:** Django + DRF + django-tenants + djmoney (pytest), Vite + React 19 + TS, vitest + Testing Library, Playwright.

**Spec:**
- Prototipos aprobados en `CrediFlux-v2/design-prototypes/`: `dashboard-manager.html`, `dashboard-collections.html`, `calculator.html` (y `print-amortization.html` como referencia del PDF). Fragmentos legibles en `design-prototypes/_tools/frag/dashboard-{manager,collections}-main.html`.
- Spec del dashboard v2: `~/Library/Application Support/Claude/side-session-notes/local_82e0ce66-db53-4e1e-ac0a-23fb8a440f62/dashboard-v2-spec.md` (reglas de KPI: PAR por saldo completo, eficiencia = cobrado ÷ exigible, «préstamos» no «clientes», «¿Cómo se calcula?» en cada KPI de salud).
- Decisiones de Juan (4-dic): Gerencia para dueño/admin/gerente; Cobranza para supervisor de cobros y cobrador; los demás roles ven Gerencia recortada por sus permisos. Se omiten los bloques sin fuente (Finanzas, Rutas, PAR30 histórico de 12 meses). La meta de cobro va con estado vacío.
- Exploración del código (rutas, endpoints existentes, componentes): `/private/tmp/claude-501/-Users-JuanPerez-Documents-Django-Projects-CrediFlux-v2/f0f23084-c712-4a27-b26e-b726383b36dd/scratchpad/f3b2-exploration.md` copiada en `docs/superpowers/notes/f3b2-exploracion.md`.

**Rama:** `feat/f3-pagos` (worktree `../CrediFlux-v2-f3-nucleo`), desde eef347a. Tests en `cf-f3-nucleo`; app en :8102 / :3102.

## Reglas de cifras (todas las tareas)

- **Cartera bruta** = Σ capital pendiente de préstamos `active` y `defaulted` = Σ por cuota no castigada de `principal_amount − capital pagado (Σ principal_paid de líneas de pagos completed)`. Sin interés ni mora.
- **Días de atraso de un préstamo** = días desde el vencimiento de su cuota sin saldar más antigua (`arrears.arrears_since_expr`); 0 si no tiene.
- **Antigüedad** (por préstamo, saldo = su capital pendiente): «Al día» (0), «1–30 días», «31–60 días», «61–90 días», «Más de 90 días».
- **PAR30 / PAR60 / PAR90** = capital pendiente completo de los préstamos con más de 30 / 60 / 90 días ÷ cartera bruta; con nº de préstamos y nº de clientes distintos.
- **Exigible del periodo** `[inicio, fin]` (fin = min(fin del periodo, hoy)) = Σ sobre cuotas no castigadas con `due_date ≤ fin` de lo que se debía al `inicio` (o al vencer, si vence dentro): capital + interés + mora − lo pagado con líneas de pagos `completed` con `payment_date < inicio` − condonado (interés y mora) — sólo cuotas con algo debido. **Cobrado del periodo** = Σ de las líneas (mora + interés + capital) de pagos `completed` con `payment_date` en `[inicio, fin]` aplicadas a esas cuotas. **Eficiencia** = cobrado ÷ exigible (1 decimal; «—» si exigible = 0).
- **Periodos:** Gerencia `today | month | quarter`, Cobranza `today | week | month` (semana lunes–domingo; trimestre calendario). Fechas en la zona de la financiera (`timezone.localdate()`).
- **Contactado** = gestión con `outcome` distinto de `no_answer`, `wrong_number`, `not_reachable`.
- **Promesa cumplida (30 días)** = gestiones con `promise_date` en los últimos 30 días hasta ayer: cumplidas (`promise_kept = True`) ÷ total con fecha pasada (las `None` cuentan como no cumplidas).
- Todo dinero en `Decimal` con 2 decimales en el JSON como string; porcentajes como string con 1 decimal.

## Global Constraints

- Pantallas: raíz `cf-root cf-screen`, clases `cf-*` (no se edita `bundle.css`; lo nuevo, incluidas las clases `db-*` del prototipo, va en `frontend/lib/design-system/cf/overrides.css` con tokens, sin hex), claro y oscuro, 390 px sin scroll horizontal de la página; KPI strip 4–5 columnas → 2 bajo 1280 px → 1 en móvil.
- Números de KPI en `cf-kpi__number` (mono medium), nunca display black. Texto ≥ 11 px y contraste ≥ 4.5:1 (sage-600/700 para texto, no sage-400/500).
- Toda tabla usa `DataTable` y se ordena por cabecera.
- Todo texto visible en español; montos `RD$ 12,345.00`; «préstamos» y «clientes» como cosas distintas.
- Ningún bloque sin fuente: no aparecen Finanzas (bancos, gastos, flujo de caja, reserva mínima, conciliación), Rutas (cobradores en ruta, entregas a caja, «Ruta Norte»), línea de PAR30 histórico, deltas «vs marzo» de cartera y PAR30, «Cierre del día», monto de promesa.
- Los gráficos tienen alternativa accesible: `aria-label` + `<details>` «Ver los datos del gráfico» con tabla.
- Ningún texto interno («MVP», «endpoint», «F3», «legacy»).

## Review Focus

1. **Financiera sin préstamos o sin datos del periodo:** cada KPI muestra 0 o «—» y los gráficos un estado vacío; ninguna división entre cero. → `test_dashboard_vacio` (Task 3) y `dashboard-empty` (Task 6).
2. **Rol sin algunos permisos (cajero sin `loans.approve`; rol propio sin `collections.view` ni `payments.view`):** ve Gerencia sin los bloques que no puede abrir y el servidor no los manda. (Los roles de fábrica tienen todos `loans.view`, `payments.view` y `collections.view`; sólo `loans.approve` los distingue.) → `test_gerencia_recortada_por_permisos` (Task 3) y test de UI (Task 6).
3. **Préstamo con cuotas castigadas o condonaciones:** no cuentan en cartera, exigible ni vencido. → `test_castigadas_y_condonadas_no_cuentan` (Task 1).
4. **Pago revertido dentro del periodo:** sale del cobrado y la eficiencia baja. → `test_pago_revertido_no_cuenta` (Task 1).
5. **Calculadora con datos inválidos (monto 0, tasa vacía, 601 cuotas):** no llama al servidor y dice qué falta junto al campo. → test en Task 7.

---

### Task 1: Servicio de cartera (Gerencia)

**Files:**
- Create: `backend/apps/loans/services/portfolio.py`
- Test: `backend/apps/loans/tests/test_portfolio_service.py`

**Interfaces:**
- Consumes: `apps/loans/services/arrears.py` (`arrears_since_expr`, `pending_late_fees_expr`), `PaymentAllocation`, `LateFeeWaiver`/`LoanSchedule.late_fee_waived`, `LoanSchedule.interest_waived`.
- Produces (funciones puras sobre la BD del tenant actual; dinero `Decimal`):
  - `periodo(clave: str, hoy: date) -> tuple[date, date]` (`today|week|month|quarter`).
  - `cartera(hoy) -> dict` `{bruta, prestamos, clientes, nuevos_clientes_mes}`.
  - `antiguedad(hoy) -> list[dict]` 5 filas `{tramo: 'al_dia'|'1_30'|'31_60'|'61_90'|'90_mas', prestamos, saldo, pct}`.
  - `par(hoy) -> dict` `{30|60|90: {pct, saldo, prestamos, clientes}}`.
  - `eficiencia(inicio, fin) -> dict` `{exigible, cobrado, pct | None}`.
  - `recaudado_vs_desembolsado(inicio, fin) -> dict` `{recaudado, desembolsado, prestamos_nuevos, neto}`.
  - `programado_vs_cobrado(hoy, meses=12) -> list[dict]` `{mes: 'YYYY-MM', programado, cobrado, pct, parcial: bool}` (programado = Σ `total_amount` + mora generada de cuotas que vencen en el mes; cobrado = Σ líneas de pagos completed del mes; el mes actual `parcial=True` hasta hoy).
  - `por_tipo(hoy) -> list[dict]` `{tipo, etiqueta, prestamos, saldo}` ordenado por saldo desc.

- [ ] **Step 1: Tests que fallan** con un escenario armado en el test (préstamos flat por la API de pagos de F3b-1 o con `loan_factory` + pagos vía `LoanPaymentCreateSerializer`, para que existan líneas): A al día, B con 20 días, C con 45 días, D con 100 días, E pagado, F castigado, G con condonación de mora. Cada test calcula a mano en un comentario el valor esperado:
  - `test_cartera_bruta_es_capital_pendiente` (sin interés ni mora; E y F fuera).
  - `test_antiguedad_cinco_tramos` (suma de `pct` = 100.0 ± 0.1; saldos suman la bruta).
  - `test_par_por_saldo_completo` (PAR30 incluye C y D enteros; PAR90 sólo D; clientes distintos cuando un cliente tiene dos préstamos).
  - `test_eficiencia_mes` (exigible y cobrado del mes con un pago dentro y uno antes del inicio).
  - `test_pago_revertido_no_cuenta`, `test_castigadas_y_condonadas_no_cuentan`.
  - `test_programado_vs_cobrado_12_meses` (12 filas, la última `parcial=True`).
  - `test_periodos` (`quarter` del 4-dic-2026 = 1-oct..31-dic; `week` = lunes 30-nov..domingo 6-dic).
  - `test_sin_prestamos_todo_en_cero` (sin divisiones entre cero; `pct` None donde no aplica).
- [ ] **Step 2:** `docker exec cf-f3-nucleo pytest apps/loans/tests/test_portfolio_service.py -q` → FAIL.
- [ ] **Step 3:** Implementar con agregados en BD (`Subquery`, `Sum`, `Coalesce`, `Case/When` por tramo); nada de bucles de Python sobre préstamos salvo los 12 meses.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(loans): servicio de cartera para el dashboard: cartera bruta, antigüedad, PAR por saldo, eficiencia de cobro, programado vs cobrado y composición"`

### Task 2: Servicio de mesa de cobranza

**Files:**
- Create: `backend/apps/loans/services/collections_desk.py`
- Test: `backend/apps/loans/tests/test_collections_desk_service.py`

**Interfaces:**
- Consumes: Task 1 (`periodo`, `eficiencia`), `CollectionContact` (`contact_date`, `outcome`, `promise_date`, `promise_kept`, `requires_escalation`, `contact_type`, `contacted_by`), arrears.
- Produces:
  - `vencido(hoy) -> dict` `{monto, cuotas, prestamos, prestamos_30}` (Σ pendiente de cuotas vencidas: capital + interés + mora pendiente neta).
  - `mora_por_tramo(hoy) -> list[dict]` 4 filas `{tramo: '1_30'|'31_60'|'61_90'|'90_mas', cuotas, monto, pct}` (por días de atraso de cada cuota).
  - `sin_gestion(hoy, dias=7, min_atraso=30) -> list[dict]` préstamos con más de `min_atraso` días y sin gestión en `dias` días `{loan_id, numero, cliente, dias_atraso, vencido}` ordenados por días desc.
  - `promesas_hoy(hoy)`, `promesas_rotas_ayer(hoy)` → `list[{loan_id, numero, cliente, vencido}]`.
  - `escalados(hoy) -> list[...]` gestiones `requires_escalation` sin resolver con su última visita fallida si existe.
  - `cola(hoy, limite=20) -> dict` `{total, en_juego, filas: [{prioridad, loan_id, numero, cliente, motivo, detalle, vencido, accion}]}` — orden: promesas que vencen hoy; visitas fallidas hoy; promesas rotas ayer; cuotas que vencen hoy sin pagar; luego resto en mora por `días_sin_gestión × vencido` desc. `motivo` en español exacto del prototipo: «Promesa vence hoy», «Visita fallida hoy», «Promesa rota ayer», «Cuota de hoy», «N días sin gestión». `accion`: `whatsapp|llamar|visitar|registrar_pago|reprogramar` según el último tipo de contacto y si tiene teléfono.
  - `cuotas_hoy(hoy) -> dict` `{total, cobrado, cuotas, cobradas, filas: [{loan_id, numero, cliente, monto, cobrada_a: time|None}]}`.
  - `gestiones_semana(hoy) -> list[dict]` lunes–viernes `{dia, gestiones, contactados}` + `tasa_contacto`.
  - `promesas_por_semana(hoy, semanas=4) -> list[dict]` `{desde, hasta, vencidas, cumplidas}` + `cumplimiento`.
  - `promesas_cumplidas_30(hoy) -> dict` `{cumplidas, vencidas, pct, rotas_ayer}`.
- [ ] **Step 1: Tests que fallan** (escenario con gestiones de varios resultados y fechas): `test_vencido_suma_cuotas_no_saldo_completo`, `test_mora_por_tramo`, `test_sin_gestion_7_dias`, `test_cola_orden_de_prioridad` (promesa de hoy primero; luego el de más días×vencido), `test_cola_motivos_en_espanol`, `test_cuotas_hoy_con_cobradas`, `test_gestiones_semana_y_contactados`, `test_promesas_cumplidas_30` (`None` cuenta como no cumplida), `test_sin_datos_todo_vacio`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (agregados en BD; listas acotadas). **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(cobros): servicio de la mesa de cobranza: vencido, mora por tramo, cola priorizada, promesas y gestiones de la semana"`

### Task 3: Endpoints del dashboard con recorte por permisos

**Files:**
- Modify: `backend/apps/loans/views.py` (nuevo `DashboardViewSet` o acciones en `LoanViewSet`), `backend/apps/loans/urls.py`
- Modify: matriz de permisos (`grep -rl authz_cases backend`)
- Test: `backend/apps/loans/tests/test_dashboard_endpoints.py`

**Interfaces:**
- Produces `GET /api/loans/dashboard/manager/?period=today|month|quarter` (requiere autenticación; cada bloque según permiso):
  `{periodo: {clave, inicio, fin}, generado: datetime, cartera?, antiguedad?, par?, eficiencia?, clientes?, solicitudes?: {cantidad, monto, mas_antigua_dias, filas[≤5]: {loan_id, numero, tipo, cliente, oficial, monto, espera}}, mora_sin_gestion?: {cantidad, de_prestamos, de_clientes, peor: {...}}, promesas?: {hoy, rotas_ayer}, cuotas_hoy?, programado_vs_cobrado?, por_tipo?, recaudado_vs_desembolsado?}`. Permisos: `loans.view` → cartera, antigüedad, PAR, clientes, por_tipo; `payments.view` + `loans.view` → eficiencia, programado_vs_cobrado, recaudado_vs_desembolsado, cuotas_hoy; `loans.approve` → solicitudes; `collections.view` → mora_sin_gestion, promesas. Bloque sin permiso: la llave no viene.
- Produces `GET /api/loans/dashboard/collections/?period=today|week|month` (`collections.view`): `{periodo, generado, vencido, eficiencia, eficiencia_financiera, promesas_cumplidas, prestamos_en_gestion, alertas: {sin_gestion, escalados, promesas_hoy, rotas_ayer}, cola, cuotas_hoy, mora_por_tramo, gestiones_semana, promesas_por_semana}`. «Préstamos en gestión» = préstamos con cuota vencida, promesa abierta o cuota que vence en los próximos 3 días (no hay cartera asignada por cobrador: se muestra la de la financiera).
- [ ] **Step 1: Tests que fallan:** `test_manager_completo_para_gerente`, `test_gerencia_recortada_por_permisos` (cajero: sin `solicitudes`, con el resto; rol propio sólo con `loans.view`: cartera, antigüedad, PAR, clientes y por_tipo, nada más), `test_collections_requiere_collections_view` (403 sin él), `test_periodo_invalido_400` (`{"period": ["Usa today, month o quarter."]}`), `test_dashboard_vacio` (financiera sin préstamos → 200 y ceros), `test_consultas_acotadas` (`django_assert_max_num_queries(40)` para cada endpoint con 30 préstamos).
- [ ] **Step 2:** FAIL. **Step 3:** implementar; registrar en la matriz de permisos. **Step 4:** PASS + `docker exec cf-f3-nucleo pytest apps/loans tests/test_authz_matrix.py -q`.
- [ ] **Step 5:** `git commit -m "feat(loans): endpoints del dashboard de Gerencia y de Cobranza, cada bloque según los permisos del usuario"`

### Task 4: Piezas comunes del dashboard (KPI, gráficos, estilos)

**Files:**
- Modify: `frontend/components/cf/KpiStrip.tsx` (props opcionales nuevas, sin romper usos actuales)
- Create: `frontend/components/cf/charts/BarChart.tsx`, `frontend/components/cf/charts/HBars.tsx`, `frontend/components/cf/PeriodTabs.tsx`, `frontend/components/cf/AlertList.tsx`
- Modify: `frontend/lib/design-system/cf/overrides.css` (clases `db-*` del prototipo portadas con tokens)
- Modify: `frontend/lib/api/loans.ts`, `frontend/types/index.ts` (`dashboardAPI.getManager(period)`, `getCollections(period)` y tipos del Task 3)
- Test: `frontend/components/cf/dashboard-pieces.test.tsx`

**Interfaces:**
- `KpiItem` gana `how?: ReactNode` (renderiza `<details><summary>¿Cómo se calcula?</summary>…</details>`), `delta?: {text: string; tone: 'good'|'bad'|'neutral'}`, `empty?: {title: string; text: string; action?: {label: string; href: string}}`, `chip?: string`.
- `BarChart({series: {key, label, tone: 'forest'|'sage'|'flame'}[], data: Record<string, number|string>[], xKey, ariaLabel, format?, stacked?: boolean, partialKey?: string})` — SVG propio (viewBox responsivo), tooltip con `<title>`, y debajo `<details>` «Ver los datos del gráfico» con `DataTable` ordenable.
- `HBars({rows: {label, value, sub?, pct}[], ariaLabel})`.
- `PeriodTabs({options: {value,label}[], value, onChange})` sobre `StatusTabs`.
- `AlertList({items: {severity: 'urgente'|'hoy'|'revisar'|'seguimiento', title, href?, text, actions?: {label, href}[]}[]})` — badge con icono + texto (no sólo color).
- [ ] **Step 1: Tests que fallan:** KPI con «¿Cómo se calcula?» abre y cierra; delta `bad` lleva clase de tono y texto; KPI vacío muestra título, texto y enlace; `BarChart` con 3 meses pinta 6 barras y la tabla de datos tiene 3 filas ordenables; serie vacía muestra «Sin datos para este periodo»; `AlertList` muestra «Urgente» como texto; `PeriodTabs` manda el valor con flechas del teclado.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + `npm run typecheck` + los tests existentes de `KpiStrip` y páginas que lo usan.
- [ ] **Step 5:** `git commit -m "feat(ui): piezas del dashboard: KPI con explicación, delta y estado vacío, gráficos de barras accesibles, periodos y alertas"`

### Task 5: Dashboard de Gerencia

**Files:**
- Create: `frontend/app/dashboard/Gerencia.tsx`
- Modify: `frontend/app/dashboard/page.tsx` (sólo el selector en este task: renderiza `Gerencia`)
- Test: `frontend/app/dashboard/dashboard-gerencia.test.tsx`

**Interfaces:**
- Consumes: Task 3 (`dashboardAPI.getManager`), Task 4.
- Bloques según `dashboard-manager.html`, **sólo con la llave presente en la respuesta**:
  - Cabecera: eyebrow «<Día> <fecha> — Gerencia», título «Dashboard», saludo «Buenas <días|tardes|noches>, <nombre>.» + una frase con PAR30 y el nº de asuntos de 02; periodo Hoy/Mes/Trimestre; acciones «Reporte de cartera» (→ `/collections/reports/cartera`) y «Nuevo préstamo» (con `loans.create`).
  - 01 Salud de la cartera: hero «Cartera bruta» + «N préstamos · M clientes» + «¿Cómo se calcula?»; barra «Antigüedad del saldo» (Al día / 1–30 días / Más de 30 días); KPIs «PAR30 · cartera en riesgo», «Eficiencia de cobro · <periodo>», «Meta de cobro · <mes>» (estado vacío: «Define tu meta de cobro mensual» / «Con una meta verás aquí el avance del mes y lo que falta por cobrar cada día.» / «Definir meta en Configuración» → `/settings/loans`), «Clientes activos» («+N en <mes>»). Textos de «¿Cómo se calcula?» del spec.
  - 02 Requiere atención: «N solicitudes por aprobar · RD$ X» (mini-tabla ordenable Solicitud · Cliente · Monto RD$ · Espera · «Revisar»), «N préstamos en mora +30 sin gestión en 7 días» (con el peor caso), «N promesas de pago rotas ayer» + «Hoy vencen N promesas». Sin asuntos: «Nada que decidir ahora.»
  - 03 Gestión de hoy: sólo el panel «Cobro del día» (barra cuotas de hoy y lista); sin «Cobradores en ruta» ni «Caja y disponible».
  - 04 Análisis: «Cuotas programadas vs cobradas» (12 meses, barras, sin línea PAR30; resumen «Programado 12 meses», «Cobrado 12 meses», «Eficiencia 12 meses»; nota del mes parcial), «Composición de cartera» (tabla de antigüedad 5 tramos + Total y barras por tipo), «Cartera en riesgo» (PAR30/60/90), «Recaudado vs desembolsado».
- [ ] **Step 1: Tests que fallan:** pinta los 4 bloques con una respuesta completa (valores exactos «RD$ 12,450,000.00», «2.3 %», «93.8 %»); meta vacía con su enlace; con respuesta sin `solicitudes` no aparece esa alerta ni la tabla; cambiar a «Trimestre» pide `period=quarter`; error muestra reintentar; ningún texto «Finanzas», «Ruta», «Banreservas», «vs marzo».
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + typecheck.
- [ ] **Step 5:** `git commit -m "feat(dashboard): dashboard de Gerencia con salud de la cartera, asuntos que requieren atención, cobro del día y análisis"`

### Task 6: Dashboard de Cobranza y elección por rol

**Files:**
- Create: `frontend/app/dashboard/Cobranza.tsx`, `frontend/app/dashboard/elegir.ts`
- Modify: `frontend/app/dashboard/page.tsx`
- Test: `frontend/app/dashboard/dashboard-cobranza.test.tsx`, `frontend/app/dashboard/elegir.test.ts`

**Interfaces:**
- `elegirDashboard(user: User, can: (c: string) => boolean): 'gerencia' | 'cobranza'` — `is_tenant_owner` o rol `admin`/`manager` → gerencia; rol `collection_supervisor`/`collector` con `collections.view` → cobranza; cualquier otro → gerencia (recortada por lo que mande el servidor). Un usuario con ambos (dueño) puede alternar con un enlace «Ver Cobranza» / «Ver Gerencia» si tiene `collections.view`.
- Cobranza según `dashboard-collections.html`: cabecera «<fecha> — Cobranza», saludo con promesas de hoy y préstamos sin gestión, periodo Hoy/Semana/Mes, acciones «Registrar gestión» (→ `/collections`, con `collections.contacts`) y «Registrar pago» (→ `/payments/new`, con `payments.create`); 01 «Cartera de cobro» (KPIs «Préstamos en gestión», «Saldo vencido», «Eficiencia de cobro · <periodo>» con «vs la financiera», «Promesas cumplidas · 30 días»); 02 Requiere atención (4 alertas del prototipo con datos reales; promesas sin monto: se muestra el vencido del préstamo); 03 «Qué hago ahora»: «Cola de gestiones» (`DataTable` ordenable #, Cliente, Motivo, Vencido RD$, Acción; botón por fila: «Registrar pago» → `/payments/new?loan=<id>`, «Llamar» → `tel:`, «WhatsApp» → `https://wa.me/<tel>`, «Visitar»/«Reprogramar» → `/collections?loan=<id>`) + «Cuotas de hoy»; sin «Cobradores en ruta»; 04 Análisis: «Mora por tramo», «Gestiones de la semana», «Promesas por semana».
- [ ] **Step 1: Tests que fallan:** `elegirDashboard` para dueño, admin, manager, collector, collection_supervisor, cashier, viewer y rol propio; la página muestra Cobranza a un cobrador y Gerencia a un cajero; la cola ordena por «Vencido RD$» en el navegador sólo dentro de las filas cargadas y el botón «Registrar pago» lleva `?loan=`; `dashboard-empty`: sin datos se ve «No hay gestiones pendientes» y los gráficos vacíos; cambiar a «Semana» pide `period=week`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (el antiguo `page.tsx` se reemplaza entero; quitar el KPI «Recuperación»). **Step 4:** PASS + typecheck + `npx vitest run`.
- [ ] **Step 5:** `git commit -m "feat(dashboard): dashboard de Cobranza con la cola de gestiones priorizada y el dashboard según el rol"`

### Task 7: Calculadora

**Files:**
- Rewrite: `frontend/app/calculator/page.tsx`
- Create: `frontend/app/calculator/useCalculator.ts`
- Modify: `frontend/app/loans/new/useCalculations.ts` sólo si conviene extraer `toResult` a un módulo común (`frontend/app/loans/calc.ts`); el wizard no cambia de comportamiento
- Test: `frontend/app/calculator/calculator.test.tsx`

**Interfaces:**
- `useCalculator({principal, rate, payments, frequency, legalFees, feesCondition, startDate}) -> {status: 'idle'|'loading'|'ok'|'error', byMethod: Record<Method, CalcResult & {total_disbursed: number}>, retry}` — una llamada a `POST /api/loans/calculate/` por método en paralelo, debounce 300 ms, descarta respuestas viejas, `term` = nº de cuotas, envía `legal_fees` y `legal_fees_condition`.
- Pantalla según `calculator.html`: eyebrow «Herramienta — simulación, no crea nada», título «Calculadora», subtítulo «Simula un préstamo y compara métodos antes de ofrecerlo. Se calcula igual que al crear el préstamo.»; panel de entradas fijo de 340 px (Monto del préstamo 100,000.00; Tasa mensual 3.5 %; Cuotas 12; Frecuencia Diario/Semanal/Quincenal/Mensual como radios; Método con su ayuda; Gastos legales 3,000.00; Gastos Deducidos/Financiados; Fecha de inicio = hoy, `type="date"`); KPIs «Cuota» (o «Primera cuota» y «baja hasta X» si la cuota varía), «Total a pagar», «Total interés» («x.x % del capital»), «Desembolso neto»; tabla «Mismo préstamo, cuatro métodos» (Método · 1ra cuota · Última · Interés; ordenada por Interés; tocar una fila elige el método; fila elegida `aria-selected`); gráfico «Composición de cada cuota» (barras apiladas capital/interés con `BarChart stacked`); «Tabla de amortización» (# · Fecha · Cuota RD$ · Capital · Interés · Balance RD$ + Totales). Cálculo en vivo (sin botón «Calcular»). Validación junto al campo: «Escribe un monto mayor que cero.», «Escribe la tasa mensual.», «Entre 1 y 600 cuotas.»; con un error no se llama al servidor.
- [ ] **Step 1: Tests que fallan:** con los valores por defecto hace 4 llamadas con `term=12`, `legal_fees=3000.00`, `legal_fees_condition=deducted`; los KPIs muestran lo del método elegido; tocar «Francés» cambia KPIs y tabla; «Financiados» cambia el texto de «Desembolso neto» a «gastos financiados»; monto 0 → error y ninguna llamada; 601 cuotas → error; tabla de 4 métodos ordenada por interés.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + typecheck.
- [ ] **Step 5:** `git commit -m "feat(calculadora): calculadora con el diseño nuevo, cuatro métodos comparados en vivo, composición de la cuota y tabla de amortización"`

### Task 8: Calculadora — PDF, WhatsApp y crear préstamo

**Files:**
- Modify: `backend/apps/loans/views.py` (`LoanCalculatorView`: acción `POST /api/loans/calculate/pdf/`), `backend/apps/loans/reports.py` (`SimulationReport`, mismo estilo que el recibo y `print-amortization.html`)
- Modify: `frontend/app/calculator/page.tsx`, `frontend/lib/api/loans.ts`
- Modify: `frontend/app/loans/new/schema.ts` (`prefillFromParams` acepta `legal_fees`, `legal_fees_condition` si el borrador del préstamo tiene esos campos; si no los tiene, no se pasan y el test lo fija)
- Test: `backend/apps/loans/tests/test_calculator_pdf.py`, ampliar `frontend/app/calculator/calculator.test.tsx`

**Interfaces:**
- `POST /api/loans/calculate/pdf/` (`loans.calculator`), mismo cuerpo que `/calculate/` → `application/pdf` «Simulación de préstamo» con: financiera, fecha, términos, método, KPIs, tabla de amortización completa, leyenda «Simulación: no es una oferta ni un contrato.»
- «Descargar PDF» descarga `simulacion-<monto>-<fecha>.pdf`; «Enviar por WhatsApp» abre `https://wa.me/?text=<texto>` con monto, tasa, cuotas, frecuencia, método, cuota y total a pagar; «Crear préstamo con estos términos» (con `loans.create`) → `/loans/new?principal=&rate=&term=&frequency=&method=&start_date=`.
- [ ] **Step 1: Tests que fallan:** backend `test_pdf_simulacion` (200, `application/pdf`, el texto sin comprimir trae «Simulación de préstamo» y la última fila), `test_pdf_requiere_permiso` (403); frontend: el enlace de crear préstamo lleva los parámetros exactos; WhatsApp abre con el texto codificado; sin `loans.create` no aparece «Crear préstamo con estos términos».
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + `pytest apps/loans -q`.
- [ ] **Step 5:** `git commit -m "feat(calculadora): PDF de la simulación, envío por WhatsApp y crear el préstamo con los mismos términos"`

### Task 9: Demo y prueba de punta a punta

**Files:**
- Modify: `backend/apps/loans/management/commands/seed_demo_data.py` (gestiones con resultados variados, 2 promesas que vencen hoy, 1 rota ayer, un préstamo +30 sin gestión en 7 días, una solicitud pendiente, pagos repartidos en los últimos 6 meses para que el gráfico tenga barras)
- Create: `frontend/tests/e2e/dashboard-calculadora.spec.ts`

- [ ] **Step 1:** Test backend `test_seed_demo_dashboard_con_datos` (los dos endpoints devuelven cola no vacía, PAR30 > 0 y 6 meses con cobrado > 0).
- [ ] **Step 2:** e2e (credenciales por env como `flujo-pago.spec.ts`): entrar como dueño → Dashboard Gerencia con «Cartera bruta» y «Meta de cobro» vacía → cambiar a Trimestre → Calculadora → elegir «Francés» → «Crear préstamo con estos términos» abre el alta con el monto prellenado. Chromium y móvil.
- [ ] **Step 3:** `docker exec cf-f3-nucleo pytest -q`, `npx vitest run`, `npm run typecheck`, `npm run build`, e2e → verde.
- [ ] **Step 4:** `git commit -m "test(dashboard): demo con gestiones y promesas, y prueba de punta a punta del dashboard y la calculadora"`

### Task 10: Nadie autoriza su propia solicitud (salvo el dueño)

Decisión de Juan (5-dic): quien pide un reverso de pago o una condonación de mora no puede autorizarlo con su propio código; sólo el dueño puede (si el dueño pide, se autoriza él mismo). Los administradores siguen autorizando lo que piden otros.

**Files:**
- Modify: `backend/apps/users/authorizers.py` (`authorizers_queryset(request)` excluye `request.user` salvo que sea `is_tenant_owner`; `autorizar_con_totp` rechaza el mismo caso antes de contar intentos)
- Test: `backend/apps/users/tests/test_authorizers.py` (o el archivo de tests del reverso/condonación que ya cubre `autorizar_con_totp`; ampliar el existente)
- Modify (sólo si un test lo exige): `frontend/components/payments/AutorizacionTotp.tsx` — el select ya viene del servidor; si la lista queda vacía para un admin que pide, el mensaje es «Pide el código al dueño o a otro administrador con 2FA activa.»

**Interfaces:**
- `authorizers_queryset(request)` → mismo queryset, sin el usuario del request cuando éste no es dueño.
- Error: `400 {'authorizer_id': ['No puedes autorizar tu propia solicitud. Pide el código al dueño o a otro administrador.']}`, sin contar fallo ni consumir el código.

- [ ] **Step 1: Tests que fallan:** admin que pide y se elige a sí mismo → 400 con ese texto en reverso y en condonación, sin incremento del contador de fallos; dueño que se elige a sí mismo → pasa; `GET /api/users/authorizers/` como admin no lo incluye a él y sí al dueño; como dueño sí se incluye.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + `pytest apps/users apps/loans -q` + vitest del diálogo de reverso y de condonación.
- [ ] **Step 5:** `git commit -m "fix(users): quien pide un reverso o una condonación no puede autorizarlo con su propio código, salvo el dueño"`

### Task 11: Saldo anticipado con mínimo de cuotas (cláusula SEXTO del pagaré)

Decisión de Juan (5-dic): aplicar la cláusula SEXTO de su pagaré («En caso de que EL DEUDOR y EL CO-DEUDOR pretendan saldar dicha deuda antes del plazo establecido en este contrato, se comprometen con LA ACREEDORA a un pago mínimo de seis (6) cuotas a título de indemnización»). Lectura: al saldar antes del plazo, las primeras N cuotas pendientes (contando las vencidas y la siguiente que ya se cubren completas) se pagan completas, con su interés; de las demás sólo se paga el capital. Si quedan N o menos cuotas, se pagan todas completas.

**Files:**
- Modify: `backend/apps/tenants/models.py` (campo `early_payoff_min_installments = PositiveSmallIntegerField(default=6)`, verbose «Cuotas mínimas al saldar antes del plazo», ayuda «Al saldar antes del plazo, las primeras N cuotas pendientes se cobran completas, con su interés (0 = sólo el capital de las restantes).», tope 0–60), migración `tenants/0024`, `backend/apps/tenants/serializers.py` (las dos listas donde está `payment_excess_mode`)
- Modify: `backend/apps/loans/services/payment_allocation.py` (`PoliticaReparto.minimo_saldar: int = 0` leído por `de_tenant`; `atajos` y `allocate`)
- Modify: `backend/apps/loans/utils_contracts.py` (variable `{{clausula_saldo_anticipado}}` como `late_fee_clause`), `backend/apps/loans/contract_templates/pagare_notarial_codeudor.txt` (SEXTO usa la variable), migración de datos `loans/0034` como la 0033 (sólo copias sin editar, imprime conteos)
- Modify: `frontend/app/settings/loans/page.tsx` (campo numérico en la sección de pagos, clases cf-*), `frontend/lib/api/tenants.ts`, y el atajo «Saldar» de `frontend/app/payments/new/page.tsx` con la nota «Incluye el interés de N cuotas por saldo anticipado.» cuando aplique (el servidor manda `saldar_minimo_cuotas` en la vista previa)
- Test: `backend/apps/loans/tests/test_payment_allocation.py`, `test_contract_variables.py`, tests de settings y de la pantalla de pago

**Interfaces:**
- `PoliticaReparto(orden, modo, sobrante, minimo_saldar=0)`; `POLITICA_POR_DEFECTO.minimo_saldar == 0` (los tests existentes no cambian); `de_tenant` lee `early_payoff_min_installments` (inválido → 0).
- Con `sobrante='abono_ultimas'` y `minimo_saldar=N`: sean `protegidas` las primeras `max(0, N − len(cubrir))` cuotas de `resto` en orden de vencimiento. `saldar` = Σ total de `cubrir` + Σ total de `protegidas` + Σ capital de las demás de `resto`. En `allocate`, el abono hacia atrás condona interés sólo en cuotas no protegidas; al llegar a una protegida, la paga en el orden de conceptos de la política sin condonar. Así abonar todo el capital no esquiva la cláusula.
- Con `sobrante='adelantar_cuotas'` no cambia nada (ya se cobra todo completo).
- `{{clausula_saldo_anticipado}}`: N > 0 → «se comprometen con LA ACREEDORA a un pago mínimo de SEIS (6) cuotas a título de indemnización» (número en letras como la cláusula de mora); N = 0 → «sólo pagarán el capital pendiente, sin indemnización alguna».
- Vista previa (`/payments/preview/`) añade `saldar_minimo_cuotas: int` (cuántas cuotas de `resto` quedaron protegidas).

- [ ] **Step 1: Tests que fallan:** 12 cuotas, 2 pagadas, ninguna vencida, N=6: `saldar` = total de las cuotas 3–8 + capital de 9–12; N=0 da el valor de hoy; quedan 4 cuotas → todas completas; 2 vencidas + siguiente + N=6 → 3 protegidas más; pagar exactamente `saldar` deja el préstamo `paid` sin interés condonado en las protegidas y con interés condonado en 9–12; pagar «todo el capital» (menos que `saldar`) no condona interés de las protegidas; `adelantar_cuotas` igual que antes; `de_tenant` con valor inválido → 0; cláusula con 6 y con 0; el pagaré renderiza sin `{{`; plantilla editada no se pisa; settings guarda y valida 0–60; la pantalla muestra la nota.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + `pytest apps/loans apps/tenants -q` + vitest de settings y pago.
- [ ] **Step 5:** `git commit -m "feat(pagos): saldar antes del plazo cobra completas las primeras cuotas que fije la financiera (cláusula de indemnización del pagaré, 6 por defecto)"`

---

**Fuera de este plan (decidido o sin fuente):** Finanzas, Rutas, PAR30 histórico, meta de cobro real (sólo estado vacío), cartera de cobro asignada por cobrador, monto de promesa, cierre del día, deltas vs mes anterior de cartera y PAR30, página «Comparar métodos» (`loan-compare.html`, incluye réditos que el backend no tiene), quincenal a 15 días (el backend usa 14 y es la fuente de verdad).
