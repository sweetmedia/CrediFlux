# Constructora — Plan 3 de 3: frontend

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Estado:** en ejecución. Tareas 1, 2, 3, 4 y 9 hechas (head `dacc606`). El 2026-12-07 Juan cerró lo que faltaba: **U1 = A** (efectivo sólo en RD$), **U4 = lo recomendado**, **U6 = rescatar todo**. Los rescates tienen su plan: `2026-12-07-constructora-rescates-plan-3b.md` (seis tareas de backend, primero) y su sección «Encaje en el frontend» **manda sobre este documento** en las tareas 5–8 y 10–13 donde aquí diga que algo de U6 no entra.

**Respuestas de Juan (2026-12-03):**
- **U5: aprobado.** El grupo 12 (canvas v96) es la base.
- **U2: opcional por empresa.** El TOTP al pagar comisiones es un ajuste del tenant (apagado por defecto); con él encendido el pago exige `authorizer_id` + `code` y la interfaz abre `TotpAuthorizationDialog`. Cambio de backend en la Task 10.
- **U3: opcional por empresa.** El crédito «Tasa: Divisa» en el recibo y en el reporte es un ajuste del tenant. Pendiente: los términos de Divisa piden atribución visible; propuesto que sólo se pueda ocultar cuando la tasa se escribió a mano (Juan revisa los términos).
- **U1: A (7-dic).** Efectivo fijo en RD$; dólares en billetes entran como depósito a una cuenta en US$. Caja con saldo en US$ queda como trabajo aparte.
- **U4: lo recomendado (7-dic).** **U6: rescatar todo (7-dic)** → Plan 3b. U7–U12 van como se recomendaron.

**Goal:** Que el equipo de una constructora maneje desde la app sus proyectos y unidades, venda con plan de pagos, cobre (en RD$ o US$), reacomode planes, atienda prospectos, pague comisiones, configure la API pública y descargue o envíe los impresos; todo visible sólo en tenants con el módulo `constructora` y según permisos.

**Architecture:** Un módulo de frontend aparte: páginas en `frontend/app/constructora/**`, componentes en `frontend/components/constructora/`, una capa de API tipada (`lib/api/constructora.ts`) y hooks de TanStack Query (`hooks/useConstructora.ts`). Las páginas no llaman a `apiClient` directo. Toda página va dentro de `ConstructoraPage`, que comprueba módulo y permiso y pone el marco `cf-root`. El backend sólo recibe cuatro añadidos chicos (Task 1) que las pantallas no pueden suplir.

**Tech Stack:** Vite 8, React 19, TypeScript, React Router 7 (rutas desde `app/**/page.tsx`), TanStack Query 5, TanStack Table (`components/ui/data-table.tsx`), react-hook-form + zod, clases `cf-*` (`lib/design-system/cf/bundle.css`), sonner, vitest + jsdom, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-30-constructora-design.md` (§6, §7, §8, §9). Prototipos del grupo 12 (v96, **sin aprobar**): `../CrediFlux-v2-design/design-prototypes/{projects-list,project-detail,project-new,sales-list,sale-new,sale-detail,sale-payment,sale-replan,leads-list,commissions,settings-constructora,availability-public}.html`. Contrato de la API: `backend/apps/constructora/{urls,serializers,views}.py` y `docs/constructora/api-publica.md`.

**Este plan no cubre:** migración desde SEANE, conciliación bancaria, efectivo en US$ (U1), rediseño de las pantallas viejas al DS, ni lo que el prototipo dibuja y el backend no tiene (lista en U6).

## Global Constraints

- Rama `feat/constructora`, encima de e16655e. Sin push ni merge.
- Node 24.22.1 (`frontend/.nvmrc`). Frontend: `cd frontend && npm test` y `npm run typecheck`. `tsc` es informativo en el repo, pero **los archivos nuevos no suman errores**: `npx tsc --noEmit 2>&1 | grep -E "constructora|disponibilidad"` sale vacío.
- Backend: `docker exec cf-constructora pytest <ruta relativa a backend/> -q`. La suite completa no baja de 4018 passed. Sin migraciones nuevas en este plan.
- No importar `next/*` ni `react-router` en páginas: `@/lib/navigation`, `@/lib/navigation/link`, `@/components/ui/image`.
- Pantallas con clases `cf-*` del DS; nada de colores fijos (`#163300`, `slate-*`). `bundle.css` no se edita a mano.
- Toda tabla usa `DataTable` y se ordena por cabecera (`meta.type` `num`/`date` en columnas de monto y fecha).
- Dinero: siempre con símbolo y moneda del proyecto (`US$ 1,000.00` / `RD$ 1,000.00`); nunca «USD» suelto; sin proyecto, RD$. Los montos llegan como texto decimal y se suman en centavos enteros (`lib/constructora/money.ts`); nunca `parseFloat` para sumar.
- Números grandes de KPI en `font-mono` medium (`cf-kpi__number`); display black sólo en el título de página.
- Errores del backend: se muestra `detail`; si viene `code`, manda `code` (tabla de mensajes en `lib/constructora/errors.ts`). Textos en español.
- Lo que el usuario no puede hacer por permiso **no se dibuja** (botones y secciones); la página entera sin permiso muestra el aviso, no redirige.
- `DIVISA_API_KEY` nunca en el repo, fixtures ni logs. La clave pública `pk_live_…` sí puede verse (es pública).
- `backend/media/` no se agrega a git.
- Un commit por tarea, `feat(constructora): …` en español, con la línea `Co-Authored-By` del entorno.

## Decisiones abiertas — las responde Juan antes de ejecutar

Las cuatro primeras vienen del Plan 2. En cada una va lo que hace la interfaz **si no se decide nada** (la conducta de hoy).

| # | Decisión | Si no se decide |
|---|---|---|
| U1 | **Efectivo en US$.** La caja sólo acepta RD$. | Con método «Efectivo» la moneda queda fija en RD$ y se explica: «El efectivo en dólares entra como depósito a una cuenta en US$». Una comisión en US$ sólo ofrece «Banco». |
| U2 | **¿TOTP al pagar una comisión?** Hoy basta el permiso. | El diálogo de pago no pide código. Si se decide que sí: cambio de backend + se reutiliza `TotpAuthorizationDialog` (Task 2). |
| U3 | **Crédito «Tasa: Divisa» en el recibo PDF.** | La app ya lo muestra junto a la tasa (la API lo manda en `credit`). El PDF sigue sin él. |
| U4 | **Período del reporte de comisiones.** Hoy filtra por fecha de separación. | El filtro se rotula «Ventas separadas entre…», para que no se lea como «pagadas entre». |
| U5 | **Diseño.** El grupo 12 del canvas (v96) nunca se aprobó. | **Bloquea:** no se implementa sin aprobación del grupo 12 con los recortes de U6. |
| U6 | **Recortes del prototipo** (dibujado, sin backend): co-comprador; comprobante/voucher adjunto; método «Zelle» (el backend tiene efectivo, transferencia, depósito, cheque, tarjeta); bloqueo que «se libera solo a los 7 días» y botón «Liberar»; galería de varias fotos (hay una); «Exportar»; «Pagar las ganadas» en lote; vendedor externo/oficina; interruptores de reglas y «monedas aceptadas» en configuración; «recordatorio 3 días antes»; promesa de compraventa; «Guardar borrador». | Ninguno entra en el Plan 3. «Liberar» se cubre con «Cancelar venta». |
| U7 | **Mezcla visual.** Ninguna pantalla interna usa hoy el DS `cf-*` (sólo las de acceso). Estas serían las primeras, dentro del menú lateral viejo. | Se acepta la mezcla; el menú no se rediseña aquí. |
| U8 | **Página de ejemplo pública.** Ruta propuesta `/disponibilidad?key=pk_live_…` en el host del tenant (la clave va en el enlace; es pública). | Se hace así, con «Copiar link de disponibilidad» en Proyectos. Exige el añadido de backend 1d. |
| U9 | **Captcha** en la solicitud pública. Hoy: campo trampa + topes por IP y por tenant. | Sin captcha. |
| U10 | **Añadidos de backend** (Task 1): resumen por proyecto, atraso y búsqueda en la lista de ventas, alta de unidades en bloque, origen propio en CORS, comando de datos demo. | Se hacen los cinco; sin 1a no hay cifras en Proyectos y sin 1c un edificio de 72 unidades son 72 altas a mano. |
| U11 | **Cuentas de banco.** Existen en el backend y no tienen pantalla; el pago a banco las necesita. | Sección mínima (alta, editar, desactivar) en Configuración › Constructora, visible con `cashbox.registers`. |
| U12 | **Rutas** en inglés como el resto: `/constructora/projects`, `/sales`, `/leads`, `/commissions`, `/settings/constructora`. Cliente nuevo en el asistente: enlace a `/customers/new` (sin alta en línea). | Así. |

## Decisiones de este plan (F1–F8, cambiables)

| # | Decisión |
|---|---|
| F1 | Las listas piden `page_size=500` y ordenan en el navegador (regla «toda tabla ordenable»). Si `count` supera lo recibido se avisa «Mostrando 500 de N — filtra para ver el resto». Filtros de estado y proyecto, y la búsqueda, van al servidor. |
| F2 | TanStack Query para todo el módulo. Claves `['constructora', recurso, params]`; toda mutación invalida `['constructora']`. |
| F3 | Registrar pago y reacomodar son **páginas** (`sales/[id]/payment`, `sales/[id]/replan`), como en el prototipo; anular, cancelar venta, pagar comisión y descartar prospecto son diálogos. |
| F4 | La tasa se precarga de `exchange-rates/today/`: `sell` si entra RD$ a un proyecto en US$, `buy` al revés (confirmar contra `payments.register_payment` al implementar). El «Equivale a» de pantalla es una vista previa con la misma cuenta que `rates.convert` (USD→DOP multiplica, DOP→USD divide, `ROUND_HALF_UP` a 2); el monto que vale es el que devuelve el servidor. |
| F5 | El campo de tasa es de sólo lectura sin `constructora.rate.override`. Sin tasa del día y sin ese permiso, no se puede registrar el pago en otra moneda y se dice por qué. |
| F6 | El interceptor de `client.ts` manda todo 403 a `/access-denied`. Se añade la opción `skipForbiddenRedirect` por petición; la usan el POST de pagos (`tasa_sin_permiso`) y el PATCH de proyecto con campos de configuración. |
| F7 | Los PDF se abren en pestaña nueva desde un blob (con el JWT) y ofrecen «Descargar»; un error llega como JSON y se muestra en un toast. |
| F8 | `tenant.modules` ausente (sesión vieja en `localStorage`) se trata como `['loans']` y dispara un `refreshTenant()` una vez. |

## Review Focus

1. **Tenant sin `constructora`, o sesión vieja sin `modules`** → no aparece el grupo del menú y una URL escrita a mano (`/constructora/sales`) muestra «No encontrado», sin llamar a la API. → Task 2.
2. **Pago en RD$ a un proyecto en US$ sin tasa del día, o con tasa editada sin permiso** → el formulario no envía; si el servidor responde 403 `tasa_sin_permiso` se muestra el mensaje y no se salta a `/access-denied`. → Task 7.
3. **Doble clic en «Registrar pago», «Confirmar venta» o «Pagar comisión»** → una sola petición (botón deshabilitado mientras `isPending`). → Tasks 5, 7, 10.
4. **Código TOTP errado tres veces y luego bloqueo** → el diálogo sigue abierto, borra el código, muestra «Quedan N intentos» (400) y «Autorización bloqueada…» (429); el pago no cambia. → Task 7.
5. **Reacomodo con avisos (409) y plan que no cuadra** → el 409 abre la confirmación con los avisos y reenvía con `confirm_warnings: true`; con diferencia ≠ 0.00 el botón «Guardar plan nuevo» está deshabilitado. → Task 8.

---

## Estructura de archivos

```
backend/apps/constructora/
  views.py, serializers.py, urls.py      # Task 1: summary, lista de ventas, units/bulk
  public.py                              # Task 1: origen propio del tenant
  management/commands/constructora_demo.py
  tests/test_frontend_support.py

frontend/
  types/constructora.ts                  # tipos del contrato
  lib/api/constructora.ts                # constructoraAPI
  lib/api/download.ts                    # openPdf / downloadBlob con JWT
  lib/api/cashbox.ts                     # + bankAccountsAPI
  lib/api/client.ts                      # + skipForbiddenRedirect
  lib/api/tenants.ts, types/index.ts     # + modules
  lib/modules.ts                         # useModules, hasModule
  lib/constructora/{money,labels,plan,errors}.ts
  hooks/useConstructora.ts               # hooks de TanStack Query
  components/layout/nav.ts               # grupo Constructora (module + permission)
  components/layout/public-pages.ts      # + /disponibilidad
  components/auth/TotpAuthorizationDialog.tsx   # extraído de ReversePaymentDialog
  components/constructora/
    ConstructoraPage.tsx                 # guard de módulo/permiso + cf-root + cabecera
    MoneyText.tsx  StatusBadge.tsx  KpiStrip.tsx
    UnitMap.tsx  UnitPanel.tsx  BulkUnitsDialog.tsx
    CustomerPicker.tsx  SellerSelect.tsx  ProjectSelect.tsx  BankAccountSelect.tsx
    PlanEditor.tsx  PlanTable.tsx  PaymentsTable.tsx
    VoidPaymentDialog.tsx  CancelSaleDialog.tsx  SendBalanceDialog.tsx
    LeadDialog.tsx  PayCommissionDialog.tsx  CommissionAmountDialog.tsx
    PdfButtons.tsx
  app/constructora/
    projects/page.tsx  projects/new/page.tsx  projects/[id]/page.tsx  projects/[id]/edit/page.tsx
    sales/page.tsx  sales/new/page.tsx  sales/[id]/page.tsx
    sales/[id]/payment/page.tsx  sales/[id]/replan/page.tsx
    leads/page.tsx  commissions/page.tsx
  app/settings/constructora/page.tsx
  app/disponibilidad/page.tsx            # pública, sin sesión
  tests/unit/constructora/*.test.ts(x)
  tests/e2e/constructora.spec.ts
```

Patrón de test de página (todas las tareas de frontend): `vi.mock('@/lib/api/constructora')`, `vi.mock('@/lib/contexts/AuthContext')` con `tenant.modules` y `user.permissions`, `vi.mock('@/lib/navigation')`, y `render` dentro de `QueryClientProvider` (`retry: false`) con el helper `renderWithQuery` de `tests/unit/constructora/helpers.tsx` (lo crea Task 2). Datos de prueba: la venta canónica VT-2025-0042 (precio 133,894.00; inicial 33,473.50; 39 cuotas de 511.84 y una de 511.74; tasa 62.85) en `tests/unit/constructora/fixtures.ts`.

---

### Task 1: Añadidos de backend que las pantallas necesitan

**Files:**
- Create: `backend/apps/constructora/tests/test_frontend_support.py`, `backend/apps/constructora/management/__init__.py`, `management/commands/__init__.py`, `management/commands/constructora_demo.py`
- Modify: `backend/apps/constructora/{views,serializers,public}.py`, `backend/tests/authz_cases.py` (casos de las rutas nuevas), `docs/constructora/api-publica.md` (origen propio)

**Interfaces — Produces:**
- **1a** `GET /api/constructora/projects/summary/` (`constructora.projects.view`, sin paginar): una fila por proyecto
  `{project, currency, units: {total, disponible, bloqueada, vendida}, min_available_price, sold_amount, active_sales, receivable, overdue_amount, overdue_count}`. Montos como texto con 2 decimales. `sold_amount` = suma de `agreed_price` de ventas no canceladas ni borrador; `receivable` = pendiente del inicial (sin `entrega`) de esas ventas; atraso = ítems cobrables con `due_date < hoy` y pendiente > 0 en ventas `separada`/`activa`. Sin `constructora.sales.view`, los cinco campos de ventas salen `null`.
- **1b** Lista de ventas: campos nuevos de sólo lectura `overdue_amount`, `overdue_count`, `next_due_date` (anotados, misma definición de atraso; en el detalle se calculan del plan); `search_fields = ['number', 'customer__first_name', 'customer__last_name', 'customer__customer_id']`; `ordering_fields = ['reservation_date', 'number']`.
- **1c** `POST /api/constructora/buildings/{id}/units/bulk/` (`constructora.projects.manage`): cuerpo `{positions: [{suffix: "01", unit_type: <uuid>}, …], floors?: [1, 2, …]}`. Crea, en una transacción, `piso × posiciones` unidades con número `f"{piso}{suffix}"`, `area_m2` del tipo y precio `project.price_for_floor(piso)`; salta las que ya existen. Responde 201 `{created: n, skipped: n}`. 400 si pasa de 500 unidades, un piso excede `building.floors`, un tipo es de otro proyecto, `suffix` no es `^\d{2}$` o el proyecto no tiene `base_price`.
- **1d** (si U8) `public.py`: el origen propio de la app del tenant (los dominios del tenant del host, `http`/`https`, con el puerto de `FRONTEND_URL` en desarrollo) cuenta como permitido aunque no esté en `allowed_origins`. Sigue exigiendo la clave.
- **1e** `python manage.py constructora_demo --schema <schema>`: crea Gabriel III (3 edificios × 6 pisos × 4, 72 unidades, base 128,894.00 + 2,500.00 por piso… los datos canónicos de la memoria), un cliente, la venta VT canónica con 5 cuotas pagadas (una en RD$ a 62.50), 2 prospectos y una cuenta de banco por moneda. Idempotente. Se niega con `DEBUG=False`.

- [ ] **Step 1: Tests que fallan** (`test_frontend_support.py`)

```python
def test_summary_cuenta_unidades_y_montos(auth_client, ...):
    # 4 unidades: 2 disponibles, 1 bloqueada (venta separada), 1 vendida (venta activa con 1 cuota vencida)
    row = resp.json()[0]
    assert row['units'] == {'total': 4, 'disponible': 2, 'bloqueada': 1, 'vendida': 1}
    assert row['overdue_count'] == 1 and row['overdue_amount'] == '511.84'
def test_summary_sin_sales_view_oculta_montos(...):      # receivable, sold_amount… None
def test_summary_no_cuenta_ventas_canceladas(...)
def test_summary_modulo_apagado_da_404(...)
def test_lista_de_ventas_trae_atraso_y_proxima_fecha(...)
def test_lista_de_ventas_busca_por_numero_y_nombre(...)
def test_lista_de_ventas_no_hace_consultas_por_fila(django_assert_max_num_queries, ...)
def test_bulk_crea_piso_por_posicion_con_precio_por_piso(...):   # 6 pisos × 4 = 24; 601 = base + 5 × 2,500
def test_bulk_salta_las_que_existen(...)                          # created 23, skipped 1
def test_bulk_rechaza_tipo_de_otro_proyecto_y_mas_de_500(...)
def test_bulk_exige_projects_manage(...)
def test_origen_propio_del_tenant_recibe_cors(...)                # 1d
def test_origen_ajeno_sigue_sin_cors(...)
def test_demo_es_idempotente_y_se_niega_sin_debug(settings, ...)
```

- [ ] **Step 2:** Correr el archivo → FAIL.
- [ ] **Step 3:** Implementar 1a–1e. `summary` con agregados (`Count`/`Sum` con `filter=`), sin bucles por proyecto.
- [ ] **Step 4:** `docker exec cf-constructora pytest apps/constructora tests/test_authz_matrix.py -q` → PASS.
- [ ] **Step 5:** Suite completa → ≥ 4018 passed. Commit `feat(constructora): apoyo del backend al frontend — resumen por proyecto, atraso en ventas, unidades en bloque, origen propio y datos demo`.

### Task 2: Base del módulo en el frontend

**Files:**
- Create: `types/constructora.ts`, `lib/api/constructora.ts`, `lib/api/download.ts`, `lib/modules.ts`, `lib/constructora/{money,labels,plan,errors}.ts`, `hooks/useConstructora.ts`, `components/constructora/{ConstructoraPage,MoneyText,StatusBadge,KpiStrip,PdfButtons}.tsx`, `components/auth/TotpAuthorizationDialog.tsx`, `tests/unit/constructora/{helpers.tsx,fixtures.ts,money.test.ts,plan.test.ts,modules.test.tsx,nav.test.ts,api.test.ts,download.test.ts}`
- Modify: `components/layout/nav.ts`, `components/layout/Sidebar.tsx`, `lib/api/client.ts`, `lib/api/tenants.ts`, `types/index.ts`, `lib/api/cashbox.ts`, `components/payments/ReversePaymentDialog.tsx`

**Interfaces — Produces:**
- `types/constructora.ts`: `Currency = 'USD' | 'DOP'`; `Project`, `ProjectSummary`, `Building`, `UnitType`, `Unit`, `Sale`, `SaleDetail`, `PlanItem`, `SalePayment`, `PaymentAllocation`, `PlanRevision`, `SaleNotification`, `Lead`, `Commission`, `CommissionSummaryRow`, `ConstructoraSettings`, `TodayRate`, `PlanPreview`, `ReplanPreview`, `BankAccount`, con los nombres de campo exactos de `serializers.py`. Montos `string`. Uniones literales para los estados (`SaleStatus = 'borrador' | 'separada' | 'activa' | 'inicial_saldado' | 'entregada' | 'cancelada'`, etc.).
- `constructoraAPI` (una función por ruta de `urls.py`): `listProjects`, `projectsSummary`, `getProject`, `saveProject(id | null, FormData)`, `deleteProject`, `projectUnits(id)`, CRUD de `buildings`, `unitTypes`, `units`, `bulkUnits(buildingId, body)`, `planPreview(body)`, `listSales(params)`, `getSale(id)`, `createSale(body)`, `listPayments(saleId)`, `registerPayment(saleId, body)`, `confirmDeposit(paymentId)`, `voidPayment(paymentId, {reason, authorizer_id, code})`, `replanPreview(saleId, body)`, `replan(saleId, body)`, `planRevisions(saleId)`, `cancelSale(saleId, reason)`, `deliverSale(saleId)`, `notifications(saleId)`, `sendBalance(saleId, channels)`, `setNotifyBuyer(saleId, enabled)`, `todayRate()`, `listRates()`, `setRate(body)`, `getSettings()`, `patchSettings(body)`, `rotateKey()`, `listLeads(params)`, `createLead`, `updateLead`, `listCommissions(params)`, `commissionsSummary(params)`, `setCommissionAmount`, `earnCommission`, `payCommission`, `cancelCommission`, `balancePdfUrl(saleId)`, `statementPdfUrl(saleId)`, `receiptPdfUrl(paymentId)`.
- `bankAccountsAPI` en `cashbox.ts`: `list({active?: boolean})`, `create`, `update`.
- `openPdf(path: string): Promise<void>` y `downloadPdf(path: string, fallbackName: string): Promise<void>` en `download.ts`; lanzan `Error(detail)` si la respuesta no es `application/pdf`.
- `useModules(): string[]` y `hasModule(tenant, code): boolean` (F8).
- `formatMoneyIn(amount: string | number, currency: Currency): string`, `currencySymbol(currency)`, `toCents(s: string): number`, `fromCents(n: number): string`, `sumAmounts(values: string[]): string`, `convertPreview(amount: string, from: Currency, to: Currency, rate: string): string`.
- `plan.ts`: `itemLabel(item, totalCuotas): string` («Cuota 6 / 40», «Separación», «Firma», «Pago extra · nov 2025», «Saldo a la entrega»), `isOverdue(item, today)`, `daysOverdue(item, today)`, `overdueOf(items, today): {count, amount}`, `nextDue(items, today)`.
- `labels.ts`: etiquetas en español de todos los estados, métodos, destinos, orígenes y canales; `errors.ts`: `constructoraError(err, fallback?): string` (prioriza `code`: `efectivo_moneda`, `sin_tasa`, `tasa_sin_permiso`, `sin_turno`, `ya_anulado`, `venta_entregada`, `venta_cerrada`, `muy_pronto`, `separacion_pendiente`, `sin_motivo`; luego `detail`; luego `getApiErrorMessage`).
- `<ConstructoraPage permission eyebrow title description actions>{children}</ConstructoraPage>`: sin módulo → vista «No encontrado» (la de `app/not-found.tsx`) sin renderizar hijos; sin permiso → `Alert` «No tienes permiso para ver esta sección»; si no, `div.cf-root` + `cf-page-header`.
- `<MoneyText amount currency />`, `<StatusBadge kind="sale|unit|item|payment|lead|commission" value />` (mapea a `cf-badge--*`), `<KpiStrip items={[{label, value, currency?, hint?, tone?}]} />`, `<PdfButtons items={[{label, path}]} />`.
- `<TotpAuthorizationDialog open onOpenChange title description confirmLabel onSubmit={(reason, authorizerId, code) => Promise<void>} />`: toda la lógica que hoy vive en `ReversePaymentDialog` (autorizadores, «Quedan N intentos», 429, borrar el código, seguir abierto). `ReversePaymentDialog` pasa a ser una envoltura; su test actual pasa sin cambios.
- `NavItem` y `NavGroup` suman `module?: string`; `visibleNavGroups(groups, can, modules)`. Grupo nuevo `constructora` después de `operacion`: Proyectos (`constructora.projects.view`), Ventas (`constructora.sales.view`), Prospectos (`constructora.leads.view`), Comisiones (`constructora.commissions.view`), y en `admin` el ítem «Constructora» → `/settings/constructora` (`constructora.settings`, `module: 'constructora'`).
- `apiClient` acepta `{ skipForbiddenRedirect: true }` en la configuración de la petición (F6).
- `hooks/useConstructora.ts`: un hook por lectura (`useProjects`, `useProjectsSummary`, `useProject`, `useProjectUnits`, `useSales`, `useSale`, `useTodayRate`, `useLeads`, `useCommissions`, `useCommissionsSummary`, `useConstructoraSettings`, `useBankAccounts`, `useRates`, `usePlanRevisions`, `useSaleNotifications`) y `useConstructoraMutation(fn)` que invalida `['constructora']`.

- [ ] **Step 1: Tests que fallan**

```ts
// money.test.ts
expect(formatMoneyIn('133894.00', 'USD')).toBe('US$ 133,894.00')
expect(formatMoneyIn('32169.14', 'DOP')).toBe('RD$ 32,169.14')
expect(sumAmounts(Array(39).fill('511.84').concat('511.74'))).toBe('20473.50')
expect(sumAmounts(['0.10', '0.20'])).toBe('0.30')
expect(convertPreview('32169.14', 'DOP', 'USD', '62.85')).toBe('511.84')
expect(convertPreview('511.84', 'USD', 'DOP', '62.85')).toBe('32169.14')
// plan.test.ts
expect(itemLabel({kind: 'cuota', order: 8, ...}, 40)).toBe('Cuota 6 / 40')   // el número sale de contar cuotas, no de `order`
expect(overdueOf(canonItems, '2026-04-10')).toEqual({count: 1, amount: '511.84'})
// un ítem `entrega` nunca cuenta como atrasado
// nav.test.ts
visibleNavGroups(NAV_GROUPS, () => true, ['loans'])            // sin grupo constructora ni ítem de settings
visibleNavGroups(NAV_GROUPS, () => true, ['loans','constructora'])  // con los cuatro ítems
visibleNavGroups(NAV_GROUPS, c => c === 'constructora.sales.view', ['constructora'])  // sólo Ventas
// modules.test.tsx
// tenant sin `modules` → ['loans'] y refreshTenant llamado una vez
// <ConstructoraPage> sin módulo: no monta hijos, muestra «No encontrado»; sin permiso: aviso; con ambos: cf-root + título
// api.test.ts
// registerPayment manda skipForbiddenRedirect; voidPayment → POST payments/{id}/void/ con {reason, authorizer_id, code}
// un 403 con skipForbiddenRedirect no cambia window.location
// download.test.ts: respuesta JSON de error → rechaza con el detail
```

- [ ] **Step 2:** `npm test -- tests/unit/constructora` → FAIL.
- [ ] **Step 3:** Implementar. `itemLabel` numera las cuotas por posición entre los ítems `cuota` ordenados por `order`.
- [ ] **Step 4:** `npm test` completo → PASS (incluye `reverse-payment-dialog.test.tsx` y `AppLayout.test.tsx` sin tocar). `npm run typecheck` sin errores nuevos.
- [ ] **Step 5:** Commit `feat(constructora): base del frontend — API tipada, guard de módulo y permiso, menú, dinero y diálogo TOTP común`.

### Task 3: Proyectos — lista y formulario

**Files:**
- Create: `app/constructora/projects/page.tsx`, `projects/new/page.tsx`, `projects/[id]/edit/page.tsx`, `components/constructora/ProjectForm.tsx`, `tests/unit/constructora/{projects-list,project-form}.test.tsx`

**Interfaces:**
- Consumes: `useProjects`, `useProjectsSummary`, `constructoraAPI.saveProject`, `ConstructoraPage`, `KpiStrip`, `MoneyText`.
- Produces: `<ProjectForm project?: Project onSaved(project) />`.

Pantalla (prototipo `projects-list`): franja de KPI (proyectos en venta, unidades disponibles, bloqueadas, por cobrar del inicial, cuotas atrasadas), pestañas por estado, una tarjeta por proyecto (foto, barra vendidas/bloqueadas/disponibles, vendido, por cobrar, atrasado, entrega) con «Ver unidades», «Ventas» y «Nueva venta». Los totales **no suman monedas distintas**: un renglón por moneda. Abajo, «Unidades bloqueadas»: `DataTable` con las ventas `separada` (unidad, interesado, separación, acciones «Ver venta»).
Formulario (`project-new`): nombre, código, ubicación, moneda, estado, entrega, foto, plan por defecto (% inicial, separación, firma, cuotas, cuota mínima), precio base y precio por piso. La moneda queda bloqueada si el proyecto tiene unidades. Los campos de `PROJECT_SETTINGS_FIELDS` no van aquí (Task 11).

- [ ] **Step 1: Tests que fallan** — la lista pinta una tarjeta por proyecto con `US$ 5,689,274.00`; con un proyecto en US$ y otro en RD$ hay dos renglones de total; sin `constructora.sales.view` no aparecen «Por cobrar» ni «Atrasado»; sin `constructora.projects.manage` no hay «Nuevo proyecto»; lista vacía → `cf-empty` con el botón de crear; el formulario envía `FormData` sin `publish_price`/`commission_*`/`notify_*`; un 400 `{code: ['Ya existe un proyecto con ese código.']}` sale bajo el campo Código; la tabla de bloqueadas ordena por cabecera.
- [ ] **Step 2:** Correr → FAIL. **Step 3:** Implementar. **Step 4:** `npm test` y typecheck → PASS.
- [ ] **Step 5:** Commit `feat(constructora): proyectos — lista con cifras y formulario`.

### Task 4: Proyecto — mapa de unidades e inventario

**Files:**
- Create: `app/constructora/projects/[id]/page.tsx`, `components/constructora/{UnitMap,UnitPanel,BulkUnitsDialog,InventoryDialogs}.tsx`, `tests/unit/constructora/{unit-map,project-detail}.test.tsx`

**Interfaces:**
- Consumes: `useProject`, `useProjectUnits`, `useProjectsSummary`, CRUD de inventario, `bulkUnits`.
- Produces: `<UnitMap units buildings selectable?: (u: Unit) => boolean selectedId? onSelect(unit) showPrice? />` — una rejilla por edificio, pisos de arriba abajo, color por estado con texto (no sólo color), precio abreviado (`155.0k`); lo reutiliza Task 6.

Pantalla (`project-detail`): cabecera con estado y acciones («Editar proyecto», «Copiar link de disponibilidad» si U8, «Nueva venta»), KPI (unidades, vendidas, bloqueadas, disponibles, vendido), mapa con filtro por estado y tipo, y debajo la `DataTable` de unidades disponibles. Al tocar una unidad se abre `UnitPanel`: datos, plano efectivo, y según estado «Nueva venta» (`/constructora/sales/new?unit=<id>`) o «Ver venta». Con `projects.manage`: editar precio, área, foto y plano de la unidad; pestaña «Inventario» con edificios y tipos (alta, edición, borrado) y «Generar unidades» (`BulkUnitsDialog`: posiciones por piso con su tipo → vista previa de cuántas se crean).

- [ ] **Step 1: Tests que fallan** — el mapa de 24 unidades pinta 6 filas × 4 y la del piso 6 arriba; una unidad `vendida` no es seleccionable cuando `selectable` la excluye y lleva `aria-disabled`; cada celda tiene `aria-label` «Ed. 1 · 601 · Disponible · US$ 155,000.00»; el panel de una vendida enlaza a su venta; sin `projects.manage` no hay pestaña Inventario; «Generar unidades» manda `{positions: [{suffix: '01', unit_type}], floors}` y muestra «24 creadas, 0 omitidas»; un 400 al borrar («Sólo se puede eliminar una unidad disponible.») se ve en un toast.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): detalle de proyecto con mapa de unidades e inventario`.

### Task 5: Ventas — lista y asistente «Nueva venta»

**Files:**
- Create: `app/constructora/sales/page.tsx`, `sales/new/page.tsx`, `components/constructora/{CustomerPicker,SellerSelect,ProjectSelect,PlanEditor}.tsx`, `tests/unit/constructora/{sales-list,sale-new,plan-editor}.test.tsx`

**Interfaces:**
- Consumes: `UnitMap`, `planPreview`, `createSale`, `customersAPI.getCustomers({search})`, `usersAPI.getTeamMembers`.
- Produces:
  - `<CustomerPicker value onChange />` (busca en servidor con 300 ms de espera; enlace «Crear cliente» a `/customers/new`).
  - `<PlanEditor currency initial lines onChange />` — tabla editable de líneas (`kind`, `due_date`, `amount`), agregar/quitar «pago extra», y pie con «Suma» frente a «Inicial» y la diferencia; expone `isBalanced`. La reutiliza Task 8.

Lista (`sales-list`): KPI (ventas activas, por cobrar, atrasado, separadas por confirmar; un renglón por moneda), filtros de estado y proyecto y búsqueda (servidor), `DataTable`: número, comprador, unidad, proyecto, precio, pagado, pendiente, atrasado, próxima fecha, estado, vendedor.
Asistente (`sale-new`), 4 pasos con `cf-steps`: **1 Cliente** (`CustomerPicker`, vendedor); **2 Unidad** (proyecto → `UnitMap` con sólo `disponible` seleccionable); **3 Plan** (precio pactado, % inicial, separación, firma, cuotas, fechas, pagos extra → `plan-preview/` con 400 ms de espera; «Editar línea por línea» pasa a `PlanEditor` y manda `lines`); **4 Revisar** (resumen y «Confirmar venta»). `?unit=<id>` salta al paso 1 con la unidad puesta; `?lead=<id>` precarga nombre/unidad del prospecto, lo muestra en un aviso y manda `lead` al crear. Al crear → `/constructora/sales/<id>`.

- [ ] **Step 1: Tests que fallan** — la lista manda `status`, `unit__building__project` y `search` al servidor y `page_size=500`; con `count: 620` muestra «Mostrando 500 de 620»; el paso 3 con los valores canónicos muestra 39 líneas de `US$ 511.84` y la última `US$ 511.74`; un 400 `{plan: ['…']}` se muestra sobre el plan; en modo línea por línea, con suma ≠ inicial «Siguiente» está deshabilitado y se ve la diferencia; «Confirmar venta» dos veces → un solo `createSale`; con `?lead=` el cuerpo lleva `lead`; el `detail` de «unidad ya tomada» devuelve al paso 2 con el mensaje; sin `constructora.sales.create` la página muestra el aviso.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): lista de ventas y asistente de nueva venta`.

### Task 6: Venta — detalle, impresos y avisos

**Files:**
- Create: `app/constructora/sales/[id]/page.tsx`, `components/constructora/{PlanTable,PaymentsTable,CancelSaleDialog,SendBalanceDialog,PlanRevisions}.tsx`, `tests/unit/constructora/sale-detail.test.tsx`

**Interfaces:**
- Consumes: `useSale`, `usePlanRevisions`, `useSaleNotifications`, `cancelSale`, `deliverSale`, `sendBalance`, `setNotifyBuyer`, `PdfButtons`, `plan.ts`.
- Produces: `<PaymentsTable payments currency onVoid? onConfirmDeposit? />` (acciones las cablea Task 7).

Pantalla (`sale-detail`): cabecera (número, proyecto · edificio · unidad, comprador, chip «N cuotas atrasadas») con hasta 3 acciones: «Reacomodar plan» (`sales.edit_plan`), «Enviar balance» (`payments.create`), «Registrar pago» (`payments.create`); menú «Más»: «Marcar entregada» (`sales.create`), «Cancelar venta» (`sales.cancel`). KPI: precio, pagado (% del inicial), falta del inicial, atrasado, a la entrega. «Plan de pagos»: pestañas Todos/Pendientes/Pagados + `PlanTable` (concepto, vence, monto, pagado, estado; `entrega` como fila aparte «fuera del plan»). «Pagos recibidos»: `PaymentsTable` (número, fecha, recibido en su moneda, tasa, aplicado, método, destino, estado, «Recibo»). Columna lateral: «Imprimir» (balance, estado), «Avisos» (interruptor del aviso automático con `sales.create`; lista de envíos con estado), «Comisión» (sólo si `commission` no es null) y «Versiones del plan». Venta `cancelada`: banda con motivo y fecha, sin acciones de cobro. Venta `entregada`: sin «Registrar pago» ni «Reacomodar».
`CancelSaleDialog` pide motivo y, al terminar, muestra «Monto cobrado: US$ …» (`monto_cobrado`) con la nota de que la devolución se registra anulando los pagos.
`SendBalanceDialog`: casillas correo/WhatsApp (vacío = canales del proyecto); pinta el resultado por canal (`enviado`, `omitido`, `fallido` con su `detail`).

- [ ] **Step 1: Tests que fallan** — con la venta canónica: «Cuota 6 / 40» marcada «11 días» con fecha fija 2026-04-10, KPI «Atrasado US$ 511.84»; un pago en RD$ muestra `RD$ 31,990.00 × 62.50`; sin `commissions.view` (commission null) no hay bloque Comisión; cada botón aparece sólo con su permiso (tabla de 6 casos); venta cancelada → sin «Registrar pago»; `send-balance` 429 `muy_pronto` muestra el mensaje y el diálogo sigue abierto; un aviso `fallido` muestra su detalle; «Balance de cuotas» llama `openPdf('/api/constructora/sales/<id>/balance.pdf')`; un PDF que responde JSON de error → toast con el `detail`.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): detalle de venta con plan, pagos, impresos y avisos`.

### Task 7: Pagos — registrar, confirmar depósito y anular con TOTP

**Files:**
- Create: `app/constructora/sales/[id]/payment/page.tsx`, `components/constructora/{BankAccountSelect,VoidPaymentDialog,PaymentForm}.tsx`, `tests/unit/constructora/{payment-form,void-payment}.test.tsx`
- Modify: `app/constructora/sales/[id]/page.tsx` (cablear `onVoid` y `onConfirmDeposit`)

**Interfaces:**
- Consumes: `useSale`, `useTodayRate`, `useBankAccounts({active: true})`, `cashboxAPI.getActiveSessions`, `registerPayment`, `confirmDeposit`, `voidPayment`, `TotpAuthorizationDialog`, `convertPreview`.

Página (`sale-payment`), tres bloques:
1. **Cuánto y en qué moneda.** Selector US$/RD$, monto, atajos («Cuota atrasada», «Atrasada + próxima», «Todo el inicial»). Si la moneda ≠ la de la venta: tasa precargada (F4) con origen y fecha («Banco Central · vigente al 09 abr», aviso si `is_fallback`), enlace de crédito `credit.label` → `credit.url`, y «Equivale a US$ …». Tasa editable sólo con `rate.override` (F5).
2. **Cómo entró y a dónde.** Método (efectivo, transferencia, depósito, cheque, tarjeta). Efectivo → destino «Caja», moneda fija RD$ (U1) y exige turno abierto (si no hay: aviso con enlace a `/cashbox`, botón deshabilitado). Los demás → «Banco» con `BankAccountSelect` filtrado por la moneda del pago (vacío: «No hay cuentas en US$ — créala en Configuración»), referencia y fecha (no futura).
3. **A qué se aplica.** Por defecto «al vencimiento más viejo» con vista previa de reparto calculada en pantalla (orden de fecha; lo que sobra pasa al siguiente); «Elegir a mano» marca ítems y manda `item_ids`.
Al registrar: toast, y pantalla de resultado con el reparto real (`allocations`), «Imprimir recibo» y «Volver a la venta». Un pago a banco dice «Queda por confirmar».
En el detalle: «Confirmar depósito» (`payments.confirm_deposit`) con `ConfirmDialog`; «Anular» (`payments.void`) abre `VoidPaymentDialog` = `TotpAuthorizationDialog` con motivo.

- [ ] **Step 1: Tests que fallan**

```ts
// RD$ 32,169.14 a venta en US$, tasa 62.85 → «Equivale a US$ 511.84»; cuerpo: {amount:'32169.14', currency:'DOP', rate:'62.8500', method:'transfer', destination:'banco', bank_account, reference}
// misma moneda que la venta → no se pinta la tasa y el cuerpo no lleva `rate`
// todayRate → {rate: null} sin rate.override → botón deshabilitado y texto «No hay tasa del día…»
// sin rate.override el input de tasa es readOnly
// método efectivo → moneda forzada a DOP, destino 'caja', sin bank_account; sin turno abierto → deshabilitado
// cuentas filtradas por moneda del pago
// 400 {code:'efectivo_moneda'} / {code:'sin_tasa'} → mensaje propio; 403 {code:'tasa_sin_permiso'} → mensaje y location intacta
// fecha futura bloqueada en el cliente
// doble clic → un registerPayment
// «Elegir a mano» manda item_ids en el orden elegido
// vista previa: 1,023.68 cubre cuota 6 y cuota 7; 600.00 cubre la 6 y abona 88.16 a la 7
// anular: 400 {code:['Quedan 2 intentos']} deja el diálogo abierto y borra el código; 429 muestra el bloqueo;
//         400 {code:'sin_turno'} se muestra sin gastar intento; éxito invalida la venta
```

- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): registrar pagos con tasa, confirmar depósitos y anular con código`.

### Task 8: Reacomodo del plan

**Files:**
- Create: `app/constructora/sales/[id]/replan/page.tsx`, `components/constructora/{TramosEditor,ReplanCompare}.tsx`, `tests/unit/constructora/replan.test.tsx`

**Interfaces:**
- Consumes: `useSale`, `usePlanRevisions`, `replanPreview`, `replan`, `PlanEditor`, `SendBalanceDialog`, `PdfButtons`.

Página (`sale-replan`): KPI («Falta del inicial», «Plan nuevo suma» con la diferencia, «Termina»). **Por tramos** (por defecto): filas `{count, amount}`; el último tramo va sin monto («el resto en partes iguales») → cuerpo `{tramos: [{count: 3, amount: '300.00'}, {count: 32, amount: null}]}`; cada cambio llama `plan/preview/` (400 ms). **Cuota por cuota**: `PlanEditor` con todo lo pendiente → `{lines}`. Motivo obligatorio. «Antes y después» (`ReplanCompare`) y «Versiones del plan». Los avisos de `warnings` se listan sobre el botón. Guardar: `POST plan/`; 409 → `ConfirmDialog` con los avisos → reenvío con `confirm_warnings: true`; 201 → vuelve a la venta ofreciendo «Imprimir balance» y «Enviar balance».

- [ ] **Step 1: Tests que fallan** — tramos canónicos (3 × 300.00 + 32) → vista previa con 31 × `531.70` y la última `531.60`, total `25,414.30`, diferencia `0.00`; sin motivo el botón está deshabilitado; modo líneas con diferencia `−10.00` → deshabilitado; 409 abre la confirmación con el texto de cada aviso y el segundo envío lleva `confirm_warnings: true`; 400 `separacion_pendiente` muestra su mensaje; venta entregada o cancelada → la página dice que no se puede reacomodar; sin `sales.edit_plan` → aviso de permiso.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): reacomodo del plan por tramos o cuota por cuota`.

### Task 9: Prospectos

**Files:**
- Create: `app/constructora/leads/page.tsx`, `components/constructora/LeadDialog.tsx`, `tests/unit/constructora/leads.test.tsx`

Pantalla (`leads-list`): KPI (nuevos, sin contactar hace más de 24 h, contactados, convertidos este mes — calculados de la lista), filtro por proyecto, pestañas (todos, abiertos, convertidos, descartados), búsqueda (servidor), `DataTable`: prospecto (nombre, teléfono, correo), unidad pedida, llegó por (`source` + `origin`), llegó (fecha y «hace N»), estado, lo atiende, acciones. Con `leads.manage`: «Nuevo prospecto», «Marcar contactado», «Asignar», «Descartar» (motivo obligatorio), y «Iniciar venta» (`sales.create`) → `/constructora/sales/new?lead=<id>`. «WhatsApp» abre `https://wa.me/<dígitos>` si hay teléfono. Convertido → «Ver venta». El mensaje del prospecto se pinta como texto (nunca HTML).

- [ ] **Step 1: Tests que fallan** — sin `leads.manage` no hay acciones de edición; descartar sin motivo no envía; el 400 `{detail: 'Indique un teléfono o un correo.'}` se ve en el formulario; un prospecto convertido no ofrece editar; un mensaje `<img onerror=…>` aparece como texto literal; «Iniciar venta» navega con `?lead=`; el enlace de WhatsApp usa sólo dígitos.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): prospectos`.

### Task 10: Comisiones

**Files:**
- Create: `app/constructora/commissions/page.tsx`, `components/constructora/{PayCommissionDialog,CommissionAmountDialog}.tsx`, `tests/unit/constructora/commissions.test.tsx`

Pantalla (`commissions`): KPI desde `summary/` (ganadas por pagar, pendientes, pagadas; **un juego por moneda**), filtros: vendedor, proyecto, estado y fechas rotuladas «Ventas separadas entre» (U4); `DataTable`: vendedor, comprador + número de venta (enlace), unidad, precio, regla (`2 %` / `fijo`), comisión, estado (+ fecha de ganada o pagada y referencia), acciones. Con `commissions.manage`: «Cambiar monto» (monto + motivo), «Marcar ganada» (sólo `pendiente`), «Pagar» (sólo `ganada`), «Cancelar» (motivo). `PayCommissionDialog`: destino caja/banco, cuenta de la moneda de la comisión, referencia, fecha; una comisión en US$ sólo ofrece banco (U1). Sin TOTP (U2).

- [ ] **Step 1: Tests que fallan** — con resumen en US$ y RD$ hay dos juegos de KPI y ningún total mezcla monedas; sin `commissions.manage` la columna de acciones no existe; «Pagar» sólo en `ganada`; comisión en US$ → el diálogo no muestra «Caja»; doble clic en «Pagar» → una petición; un 400 `{detail, code}` se muestra en el diálogo; los filtros mandan `from`, `to`, `project`, `seller`, `status`.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): comisiones de vendedores`.

### Task 11: Configuración › Constructora

**Files:**
- Create: `app/settings/constructora/page.tsx`, `components/constructora/{ListEditor,BankAccountsSection,ProjectRulesSection}.tsx`, `tests/unit/constructora/settings.test.tsx`
- Modify: `app/settings/page.tsx` (tarjeta de acceso, sólo con módulo y `constructora.settings`)

Página (`settings-constructora`, recortada según U6), secciones:
1. **Tasa de cambio.** Tasa de hoy (compra/venta, origen, fecha, crédito Divisa), formulario «Poner la tasa de hoy» (`buy`, `sell`, 4 decimales) y `DataTable` con las tasas manuales.
2. **Reglas por proyecto** (`ProjectRulesSection`): por cada proyecto, publicar precio, aviso al comprador y canal, y comisión (activa, tipo, valor, cuándo se gana) → `PATCH projects/{id}/` sólo con esos campos y `skipForbiddenRedirect`.
3. **Página web y API pública.** Clave (`public_key`) con «Copiar» y «Rotar clave» (confirmación: «La clave anterior deja de funcionar al instante»), fecha de rotación; orígenes permitidos (`ListEditor`, uno por línea, máx. 20); enlace a la guía y «Copiar link de disponibilidad» (U8).
4. **Equipo que recibe las solicitudes.** Correos y teléfonos (`ListEditor`, máx. 10 cada uno).
5. **Cuentas de banco** (U11, con `cashbox.registers`): `DataTable` + alta/edición (banco, nombre, últimos 4, moneda, activa).

- [ ] **Step 1: Tests que fallan** — sin `constructora.settings` la página muestra el aviso y no llama a la API; el PATCH manda sólo los campos cambiados; un 400 `{allowed_origins: ['…']}` se ve bajo la lista; «Rotar» pide confirmación y luego muestra la clave nueva; comisión activa sin tipo → error del servidor bajo el campo; la tasa manda `buy`/`sell` con 4 decimales; sin `cashbox.registers` no hay sección de cuentas; últimos 4 con letras se rechaza en el cliente.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): configuración del módulo — tasa, reglas por proyecto, API pública, equipo y cuentas de banco`.

### Task 12: Página pública de disponibilidad (si U8)

**Files:**
- Create: `app/disponibilidad/page.tsx`, `lib/api/constructora-public.ts`, `tests/unit/constructora/disponibilidad.test.tsx`
- Modify: `components/layout/public-pages.ts` (+ `/disponibilidad`), `docs/constructora/api-publica.md` (sección «Página lista para usar»)

**Interfaces:**
- `publicAPI.projects(key)`, `publicAPI.units(key, code)`, `publicAPI.inquire(key, code, body)` — `fetch` propio, **sin** JWT ni `apiClient`, con cabecera `X-CrediFlux-Key`.

Página (`availability-public`): sin sesión ni menú. Lee `?key=` y `?project=`; lista los proyectos en venta, mapa de unidades (`disponible` / `no_disponible`), precio sólo si viene, plano, y el formulario de solicitud (nombre, teléfono, correo, mensaje, campo trampa `website` oculto). Sin `key` o con 401 → «Enlace no válido». 429 → «Demasiadas solicitudes, intente más tarde». Marca del tenant desde el branding público que ya usa el login.

- [ ] **Step 1: Tests que fallan** — sin `key` no llama a la API; ninguna petición lleva `Authorization`; el POST lleva `website: ''`; una unidad `no_disponible` no abre el formulario; 401 y 429 muestran su mensaje; `esPaginaPublica('/disponibilidad')` es true y `/constructora/sales` false.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5:** Commit `feat(constructora): página pública de disponibilidad de ejemplo`.

### Task 13: Barrido, e2e, capturas y documentación

**Files:**
- Create: `frontend/tests/e2e/constructora.spec.ts`, `tests/unit/constructora/permisos.test.tsx`
- Modify: `CLAUDE.md` (rutas del frontend y el módulo), `docs/constructora/despliegue.md` (pasos del frontend), `frontend/lib/design-system/TOKENS.md` sólo si hizo falta una clase nueva

- [ ] **Step 1:** `permisos.test.tsx`: tabla rol × página (dueño, gerente, cajero, sin permisos) con los permisos reales de cada rol del backend; afirma qué páginas cargan y qué acciones se ven. El cajero: ve proyectos y ventas, registra pagos, no ve comisiones, prospectos ni configuración.
- [ ] **Step 2:** Barrido estático: `grep -rnE "#[0-9a-fA-F]{6}|slate-|parseFloat|USD'? ?\\$|next/|from 'react-router" frontend/app/constructora frontend/app/disponibilidad frontend/components/constructora` → sin resultados (salvo los literales `'USD'` del tipo `Currency`). Toda tabla del módulo es `DataTable`.
- [ ] **Step 3:** e2e (`constructora.spec.ts`, con `E2E_EMAIL`/`E2E_PASSWORD` y `constructora_demo` cargado): entra, abre Proyectos → Gabriel III → mapa → venta canónica → descarga el balance (respuesta `application/pdf`) → registra un pago por banco → lo ve «por confirmar». Sin las variables, se salta.
- [ ] **Step 4:** Capturas con Playwright de las 13 pantallas en claro y oscuro (1440 y 390 px) a una carpeta fuera del repo, y chequeo de desbordes (`scrollWidth > clientWidth`) = 0. Se entregan a Juan.
- [ ] **Step 5:** `npm test`, `npm run typecheck`, `npm run lint` sobre lo nuevo, y la suite de backend completa (≥ 4018 passed).
- [ ] **Step 6:** Commit `docs(constructora): rutas del frontend, despliegue y pruebas de punta a punta`.

---

## Después de la última tarea

Revisión final de toda la rama (un revisor nuevo, con el diff `e16655e..HEAD`), una sola ola de arreglos, re-revisión, y actualizar la memoria `project_constructora_vertical.md`. Sin push ni merge hasta que Juan lo diga.
