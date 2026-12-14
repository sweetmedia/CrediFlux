# F3a · Clientes y préstamos con el diseño nuevo — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que en el demo (y en cualquier financiera nueva) se pueda crear un cliente, crear su préstamo con contrato, aprobarlo y desembolsarlo de punta a punta, con las pantallas de clientes y préstamos ya en el diseño nuevo.

**Architecture:** Primero se arregla el backend que hoy rechaza las altas (política del tenant con tasas anuales de EE. UU., fechas vacías, plantilla obligatoria sin plantillas sembradas, totales calculados con una fórmula fija) y se hace que el préstamo nazca con su contrato en la misma transacción. Después se rehacen, sobre el shell F0 y las clases `cf-*`, las 7 pantallas de clientes y préstamos siguiendo los prototipos aprobados. Cierra con datos del demo coherentes y una prueba e2e del flujo completo.

**Tech Stack:** Django + DRF + django-tenants (pytest contra Postgres), Vite + React 19 + TS, react-hook-form + zod, TanStack Table/Query, vitest + Testing Library, Playwright.

**Spec:** no hay documento único; la especificación son
- los prototipos aprobados en `CrediFlux-v2-design/design-prototypes/`: `customers-list.html`, `customer-new.html`, `customer-detail.html`, `customer-edit.html` (grupo 3), `loans-list.html`, `loan-new.html` (canónico, 6 pasos; **no** `loan-new-wizard.html`), `loan-detail.html`;
- las decisiones de Juan del 4-dic-2026 (abajo, en Global Constraints);
- las tareas de ClickUp 17tkuw6cbgp (flujos rotos), 17tkuw6cbgq (interés y cronograma) y 17tkuw6cbgx (rediseño).

**Rama:** `feat/f3-nucleo` desde `feat/f3-ui` (= producción, df23a02) en el worktree `../CrediFlux-v2-f3-nucleo`. No partir de `master` (está atrás) ni de `feat/constructora`.

## Global Constraints

- Diseño nuevo en toda pantalla tocada: raíz con `cf-root`, clases `cf-*` de `lib/design-system/cf/bundle.css`, claro y oscuro, 390 px sin scroll horizontal; nada de `text-gray-900`/`bg-white` fijos.
- Todo texto visible en español; montos `RD$ 12,345.00` con `formatMoney` (`lib/utils/currency.ts`); fechas `15 · may · 2026` como en los prototipos.
- Toda tabla usa `DataTable` (`components/ui/data-table.tsx`) y se ordena por cabecera.
- Tasas **siempre en % mensual** en pantalla y en la API del tenant.
- Política por defecto **sin tope**: `max_interest_rate`, `min_interest_rate`, `max_loan_amount` nulos = sin límite; `default_interest_rate` = `5.00` (% mensual).
- «Sin contrato no hay préstamo»: crear un préstamo exige plantilla activa para su tipo; toda financiera nace con los modelos de CrediFlux; el préstamo y su contrato se crean juntos; también se puede empezar desde Contratos.
- Campos opcionales vacíos nunca viajan como `""`: el frontend los omite y el backend acepta `""` como nulo en fechas y números.
- Errores del servidor siempre con etiqueta en español y en el paso/campo donde ocurren; nunca la llave cruda (`employment_start_date: …`).
- Ningún texto interno de desarrollo («MVP», «legacy», «endpoint», «demo») en pantallas.
- Moneda por defecto RD$/DOP (memoria `feedback_moneda_rd`).

## Review Focus

1. Cliente sin datos laborales (fecha de ingreso, ingreso, empleador vacíos): debe crearse. → test en Task 2 y en Task 8.
2. Financiera sin ninguna plantilla (tenants creados antes de este cambio): el asistente lo dice en el paso de Revisión con enlace a Plantillas y el botón no se activa; nunca un 400 mudo. → test en Task 3 y Task 10.
3. Tasa de 5 % mensual, monto RD$ 800,000 a 36 meses con la política por defecto: se acepta. → test en Task 1.
4. Primer pago el 31 de un mes: las cuotas caen 28/29 feb, 31 mar, 30 abr… sin arrastrar el día. → test en Task 5.
5. El préstamo se crea pero el contrato falla: no debe quedar préstamo huérfano. → test en Task 4.

---

### Task 1: Política del tenant en % mensual y sin tope por defecto

**Files:**
- Modify: `backend/apps/tenants/models.py` (campos de tasa y monto, ~líneas 500–540)
- Create: `backend/apps/tenants/migrations/00XX_politica_mensual_sin_tope.py`
- Modify: `backend/apps/loans/policy.py:141-192` (`validate_origination`)
- Test: `backend/apps/loans/tests/test_policy_mensual.py`

**Interfaces:**
- Produces: `Tenant.default_interest_rate` (Decimal, % mensual, default `5.00`), `Tenant.min_interest_rate` / `Tenant.max_interest_rate` (Decimal % mensual, `null=True, blank=True`, default `None`), `Tenant.max_loan_amount` (MoneyField `null=True, blank=True`, default `None`). La API de settings (`/api/tenants/settings/`) devuelve `null` cuando no hay tope.
- Produces: `monthly_equivalent_rate(rate, interest_type, frequency) -> Decimal` en `policy.py` (= `annual_nominal_rate(...) / 12`).

- [ ] **Step 1: Tests que fallan** — en `test_policy_mensual.py`, con `tenant_schema`:
  - `test_politica_por_defecto_acepta_prestamo_rd`: tenant con valores por defecto; `validate_origination({'principal_amount': Money(800000,'DOP'), 'interest_rate': Decimal('5'), 'interest_type': 'french', 'payment_frequency': 'monthly', 'term_months': 36}, customer)` no lanza.
  - `test_tope_mensual_rechaza_con_mensaje_mensual`: `max_interest_rate=Decimal('4')`; tasa 5 → `ValidationError` con `interest_rate` que contiene `"5.00% mensual"` y `"máximo de 4.00% mensual"`.
  - `test_migracion_convierte_anual_a_mensual`: función de datos de la migración: `(min=5, max=36, max_amount=50000, default=12)` → `(None, None, None, 5)`; `(min=12, max=60, max_amount=2_000_000, default=3)` → `(1.00, 5.00, 2_000_000, 3)`.
- [ ] **Step 2:** `docker exec cf-f3-nucleo pytest apps/loans/tests/test_policy_mensual.py -q` → FAIL.
- [ ] **Step 3:** Campos nulos con defaults nuevos y help_text «% mensual». Migración de datos `convertir_politica(apps, schema_editor)`: si `(min,max,max_amount)` son los defaults viejos `(5, 36, 50000)` → `None`; si no, `min/max ÷ 12` redondeado a 2 decimales; `default_interest_rate == 12` → `5`. `validate_origination` compara `monthly_equivalent_rate` contra los topes mensuales y salta el chequeo cuando el tope es `None`; mensajes: `La tasa {rate:.2f}% mensual excede el máximo de {high:.2f}% mensual.` / `…es menor al mínimo de {low:.2f}% mensual.`; monto: si `high is None` sólo valida mínimo.
- [ ] **Step 4:** Mismo comando → PASS; luego `pytest apps/loans apps/tenants -q` → todo verde (ajustar los tests viejos que asumían tasas anuales).
- [ ] **Step 5:** `git commit -m "fix(tenants): política de préstamos en % mensual y sin tope por defecto"`

### Task 2: Fechas y números opcionales vacíos se aceptan como nulos

**Files:**
- Create: `backend/apps/core/serializer_fields.py`
- Modify: `backend/apps/loans/serializers.py` (`CustomerSerializer` L116, `LoanCreateSerializer` L804, `GuarantorSerializer` L1102)
- Test: `backend/apps/loans/tests/test_blank_optional_fields.py`

**Interfaces:**
- Produces: `BlankAsNullMixin` — mixin de `ModelSerializer` que en `to_internal_value` cambia `""` por `None` en los campos no requeridos de tipo `DateField`, `DecimalField`, `IntegerField` y Money.

- [ ] **Step 1: Tests que fallan:**
  - `test_cliente_con_fecha_de_empleo_vacia_se_crea`: `auth_client.post('/api/loans/customers/', {...datos mínimos válidos..., 'employment_start_date': '', 'monthly_income': ''}, format='json')` → 201 y `employment_start_date is None`.
  - `test_prestamo_con_primer_pago_vacio_no_falla_por_fecha`: POST `/api/loans/` con `first_payment_date: ''` → la respuesta no contiene la llave `first_payment_date`.
  - `test_postal_code_y_pais_opcionales`: cliente sin `postal_code` ni `country` → 201, `country == 'DO'`.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3:** Mixin en los tres serializers. `Customer.postal_code` → `blank=True, default=''`; `Customer.country` → `default='DO'` (migración en `apps/loans`).
- [ ] **Step 4:** PASS + `pytest apps/loans -q` verde.
- [ ] **Step 5:** `git commit -m "fix(loans): fechas y números opcionales vacíos llegan como nulos; código postal y país opcionales"`

### Task 3: Modelos de contrato de CrediFlux sembrados en toda financiera

**Files:**
- Create: `backend/apps/loans/contract_templates/contrato_prestamo.txt`
- Modify: `backend/apps/loans/management/commands/seed_contract_templates.py` (extraer `seed_system_templates(overwrite=False) -> int`)
- Modify: `backend/apps/tenants/provisioning.py` (`provision_pending_tenant`) y el alta directa del registro de tenant
- Modify: `backend/apps/loans/serializers.py:822-841` (mensaje del bloqueo)
- Test: `backend/apps/loans/tests/test_system_templates.py`

**Interfaces:**
- Produces: `apps.loans.services.contracts.seed_system_templates(overwrite: bool = False) -> int` (corre en el schema activo; devuelve cuántas creó).
- Produces: error de creación sin plantilla = `{'contract_template': ['No hay una plantilla de contrato activa para préstamos de tipo «{tipo}». Actívala o crea una en Contratos › Plantillas.'], 'code': 'sin_plantilla'}`.

- [ ] **Step 1: Tests que fallan:**
  - `test_tenant_nuevo_nace_con_modelo_por_defecto`: tras `provision_pending_tenant`, en su schema `ContractTemplate.objects.filter(is_default=True, is_active=True, loan_types=[]).count() == 1` y su nombre es `"Contrato de préstamo (modelo CrediFlux)"`.
  - `test_seed_es_idempotente`: llamar dos veces → segunda devuelve 0.
  - `test_sin_plantilla_mensaje_claro`: borrar plantillas; POST préstamo → 400 con `code == 'sin_plantilla'` y el texto exacto de arriba con «Personal».
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3:** Texto del contrato genérico con las variables ya existentes (`{{customer_name}}`, `{{customer_id_number}}`, `{{customer_address}}`, monto, tasa mensual, plazo, cuota, tabla) + `{{company_rnc}}` (grupo 6 aprobado; añadir a `VARIABLE_HELP_TEXT` si no está). `is_default=True`, `loan_types=[]`. El pagaré notarial queda activo pero no por defecto. Llamar `seed_system_templates()` dentro del `schema_context` del tenant nuevo en ambos caminos de alta.
- [ ] **Step 4:** PASS + suite de `apps/loans apps/tenants` verde.
- [ ] **Step 5:** `git commit -m "feat(loans): modelos de contrato de CrediFlux sembrados al crear la financiera y error claro sin plantilla"`

### Task 4: El préstamo nace con su contrato

**Files:**
- Modify: `backend/apps/loans/serializers.py` (`LoanCreateSerializer`)
- Modify: `backend/apps/loans/views.py` (`LoanViewSet.perform_create`)
- Test: `backend/apps/loans/tests/test_loan_with_contract.py`

**Interfaces:**
- Consumes: `get_default_contract_template(loan_type)` (`utils_contracts.py:327`), creación de `Contract` que hoy usa `ContractCreateSerializer`.
- Produces: `POST /api/loans/` acepta `contract_template` (UUID, opcional; sin él usa la de por defecto del tipo) y `special_terms` (texto, opcional). Respuesta 201 incluye `contract: {id, contract_number, status}`.

- [ ] **Step 1: Tests que fallan:**
  - `test_crear_prestamo_crea_contrato_borrador`: POST válido → 201, `Contract.objects.filter(loan_id=resp['id']).count() == 1`, `resp['contract']['status'] == 'draft'` (o el estado inicial real del modelo).
  - `test_plantilla_elegida_se_respeta`: con dos plantillas, pasar `contract_template` de la no-default → el contrato usa esa.
  - `test_plantilla_de_otro_tipo_rechazada`: plantilla con `loan_types=['mortgage']` para un préstamo `personal` → 400 en `contract_template`.
  - `test_falla_del_contrato_no_deja_prestamo`: parchear la generación del contrato para lanzar → `Loan.objects.count()` no cambia.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3:** `create()` dentro de `transaction.atomic()`: crea el préstamo y el contrato; reutilizar la función que hoy genera el contrato desde `ContractCreateSerializer` (moverla a `apps/loans/services/contracts.py` como `create_contract_for_loan(loan, template, special_terms='', user=None) -> Contract` si hoy vive en el serializer).
- [ ] **Step 4:** PASS + suite verde.
- [ ] **Step 5:** `git commit -m "feat(loans): el préstamo se crea con su contrato en la misma transacción"`

### Task 5: Totales y cronograma con un solo cálculo

**Files:**
- Modify: `backend/apps/loans/models.py:470-485` (`Loan.total_amount`)
- Modify: `backend/apps/loans/disbursement.py:91-135` (`generate_payment_schedule`)
- Modify: `backend/apps/loans/serializers.py` (`LoanSerializer`: `total_amount`, `total_interest`)
- Test: `backend/apps/loans/tests/test_loan_totals_schedule.py`

**Interfaces:**
- Produces: `Loan.projected_totals() -> dict(payment: Decimal, total_amount: Decimal, total_interest: Decimal)` con `build_installments` (mismo cálculo que la calculadora y el cronograma). `LoanSerializer` expone `total_amount` y `total_interest` desde ahí (o desde el cronograma si ya existe).
- Produces: `schedule_due_dates(first: date, frequency: str, n: int) -> list[date]` en `amortization.py`: mensual = `first + relativedelta(months=i)` (ancla en la primera fecha, sin arrastre); semanal/quincenal/diaria = `first + i·período`.

- [ ] **Step 1: Tests que fallan:**
  - `test_totales_coinciden_con_calculadora`: préstamo 50,000 · 5 % · 12 · francés → `total_amount == Decimal('67695.26')`, `total_interest == Decimal('17695.26')` (valores de la calculadora en producción).
  - `test_totales_flat`: 800,000 · 15 % · 36 · flat → `total_interest == 800000*0.15*36`.
  - `test_fechas_mensuales_no_arrastran`: `schedule_due_dates(date(2027,1,31),'monthly',4) == [date(2027,1,31), date(2027,2,28), date(2027,3,31), date(2027,4,30)]`.
  - `test_cronograma_usa_fechas_ancladas`: desembolsar préstamo con primer pago 31-ene → cuotas con esas fechas.
- [ ] **Step 2:** correr → FAIL.
- [ ] **Step 3:** implementar; `total_amount` deja de usar la fórmula `principal·(1+r·n)`.
- [ ] **Step 4:** PASS + suite verde.
- [ ] **Step 5:** `git commit -m "fix(loans): totales del préstamo y fechas de cuotas con el mismo cálculo que la calculadora"`

### Task 6: Datos extra del cliente del prototipo (estado civil, sector, municipio, referencias)

**Files:**
- Modify: `backend/apps/loans/models.py` (Customer: `marital_status`, `sector`, `municipality`)
- Create: `backend/apps/loans/models_references.py` (`CustomerReference`), migración, serializer, viewset y ruta `customer-references`
- Modify: `frontend/lib/api/customers.ts` (tipos y `referencesAPI`)
- Test: `backend/apps/loans/tests/test_customer_references.py`

**Interfaces:**
- Produces: `Customer.marital_status` (choices `S` Soltero/a, `C` Casado/a, `U` Unión libre, `D` Divorciado/a, `V` Viudo/a; blank), `sector`, `municipality` (CharField blank).
- Produces: `CustomerReference(customer FK, full_name, phone PhoneNumberField region DO, relationship CharField choices familiar/personal/laboral/comercial, notes blank)`; API `/api/loans/customer-references/?customer=<id>` (CRUD, mismos permisos que contactos del cliente). `referencesAPI.list(customerId)`, `.create(data)`, `.remove(id)`.
- Settings: `PHONENUMBER_DEFAULT_REGION = 'DO'` en `config/settings/base.py` (hoy un «809-555-1234» sin +1 se rechaza).

- [ ] **Step 1: Tests que fallan:** `test_referencia_crud`, `test_telefono_rd_sin_mas_uno_valido` (cliente con `phone='809-555-1234'` → 201 y guardado `+18095551234`), `test_referencias_de_otro_tenant_no_visibles` (patrón de la matriz de autorización existente).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + suite verde.
- [ ] **Step 5:** `git commit -m "feat(loans): estado civil, sector, municipio y referencias del cliente; teléfonos RD sin +1"`

### Task 7: Piezas comunes del frontend F3

**Files:**
- Create: `frontend/lib/api/errors.ts`, `frontend/lib/forms/clean-payload.ts`, `frontend/components/cf/PageHeader.tsx`, `frontend/components/cf/Stepper.tsx`, `frontend/components/cf/KpiStrip.tsx`, `frontend/components/cf/StatusTabs.tsx`
- Test: `frontend/tests/unit/f3-common.test.tsx`

**Interfaces:**
- Produces: `apiFieldErrors(err: unknown, labels: Record<string,string>) -> { fields: Record<string,string>; summary: string | null }` (DRF `{campo: [msg]}`, `detail`, `non_field_errors`, `code`; etiqueta en español; sin red → `"No se pudo conectar con el servidor."`).
- Produces: `cleanPayload<T extends object>(obj: T) -> Partial<T>` (quita `""`, `undefined` y strings sólo de espacios; no toca `0`/`false`).
- Produces: `<PageHeader eyebrow title subtitle actions />` (`cf-page-header`), `<Stepper steps current onStep />` (`cf-steps`/`cf-step`, pasos completados navegables), `<KpiStrip items={[{label, value, hint?, tone?}]}/>` (`cf-kpi-strip`/`cf-kpi`, número en font-mono medium según `feedback_v1_kpi_font`), `<StatusTabs tabs={[{id,label,count}]} value onChange />` (`cf-tabs`).

- [ ] **Step 1: Tests que fallan:** `apiFieldErrors` con `{employment_start_date:['Fecha…']}` y etiqueta → `fields.employment_start_date === 'Fecha…'` y `summary` empieza con `"Fecha de ingreso al empleo:"`; sin etiqueta conocida → usa `"Dato"`, nunca la llave cruda; `cleanPayload({a:'',b:' ',c:0,d:false,e:'x'})` → `{c:0,d:false,e:'x'}`; `Stepper` marca `aria-current="step"` en el actual y no deja saltar a pasos futuros.
- [ ] **Step 2:** `cd frontend && npx vitest run tests/unit/f3-common.test.tsx` → FAIL. **Step 3:** implementar. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(frontend): piezas comunes F3 (errores de API, payload limpio, cabecera, pasos, KPI y pestañas)"`

### Task 8: Clientes — nuevo en 5 pasos (`customer-new.html`)

**Files:**
- Rewrite: `frontend/app/customers/new/page.tsx` (partir en `frontend/app/customers/new/steps/{Identidad,Personales,Laboral,Referencias,Confirmar}.tsx` + `schema.ts`)
- Test: `frontend/app/customers/new/customer-new.test.tsx`

**Interfaces:**
- Consumes: `cedulaAPI.validate`, `GET /api/loans/customers/guarantor-check/?id_number=`, `customersAPI.createCustomer`, `contactsAPI.createPhone/createEmail`, `referencesAPI.create` (Task 6), `apiFieldErrors`, `cleanPayload`, `Stepper` (Task 7).
- Produces: mapa `CUSTOMER_FIELD_STEP: Record<string, 1|2|3|4>` y `CUSTOMER_LABELS` (exportados de `schema.ts`; los reusa Task 9).

Comportamiento del prototipo: paso 1 busca la cédula en el padrón y bloquea (candado) nombre, apellidos, fecha, sexo y lugar de nacimiento encontrados; avisa si ya es garante de otro cliente; sin padrón se escriben a mano. «Primer apellido» y «Segundo apellido» se guardan juntos en `last_name`. Pasaporte/RNC saltan la búsqueda. Paso 2 personales y contacto (teléfono con `+1` por defecto, WhatsApp), dirección con provincia en lista. Paso 3 laboral opcional entero. Paso 4 referencias (0–3). Paso 5 resumen y «Crear cliente». Tras crear → detalle del cliente con toast «Cliente creado».

- [ ] **Step 1: Tests que fallan** (MSW o mocks de los módulos API, como en los tests de páginas existentes):
  - `crea cliente sin datos laborales y no envía fechas vacías`: completar pasos 1–2, saltar 3–4, crear → el payload de `createCustomer` no tiene la llave `employment_start_date`.
  - `error del servidor vuelve al paso del campo con etiqueta`: `createCustomer` rechaza con `{phone:['El número…']}` → el stepper vuelve al paso 2 y se ve `"Teléfono: El número…"` junto al campo.
  - `cedula encontrada bloquea los campos del padrón`: `cedulaAPI.validate` → `found:true` → input «Nombres» `readOnly`.
  - `aviso de garante`: guarantor-check con préstamos → se ve el préstamo garantizado.
- [ ] **Step 2:** FAIL. **Step 3:** implementar con `cf-*`. **Step 4:** PASS + `npm run typecheck` sin errores nuevos.
- [ ] **Step 5:** `git commit -m "feat(clientes): alta en 5 pasos con el diseño nuevo, padrón y errores por paso"`

### Task 9: Clientes — lista, detalle y edición (`customers-list.html`, `customer-detail.html`, `customer-edit.html`)

**Files:**
- Rewrite: `frontend/app/customers/page.tsx`, `frontend/app/customers/[id]/page.tsx`, `frontend/app/customers/[id]/edit/page.tsx`
- Modify: `backend/apps/loans/views.py` (`CustomerViewSet`: acción `stats`)
- Test: `frontend/app/customers/customers-pages.test.tsx`, `backend/apps/loans/tests/test_customer_stats.py`

**Interfaces:**
- Produces: `GET /api/loans/customers/stats/` → `{total, active, inactive, in_arrears, blacklisted, new_this_month}`.
- Consumes: `CUSTOMER_LABELS`, `CUSTOMER_FIELD_STEP` (Task 8), `KpiStrip`, `StatusTabs`, `PageHeader`, `DataTable`.

Lista: pestañas por estado con conteo, KPI (total, activos, en mora, nuevos del mes), búsqueda, filas que son enlaces (`<Link>`), columnas Cliente+cédula, Código, Teléfono, Préstamos (activos/total), Balance RD$, Estado, Último pago. Detalle: cabecera con apodo, estado, oficial, acciones (WhatsApp, Estado de cuenta, Editar, Nuevo préstamo → `/loans/new?customer=<id>`), KPI (exposición, pagado acumulado, próxima cuota, puntualidad, score), pestañas Préstamos / Pagos / Documentos / Contratos / Actividad / Notas. Editar: una página con navegación lateral, cédula no editable, «re-consultar padrón» con diferencias por dato y barra de guardar con cambios marcados (grupo 3 aprobado; ingreso en RD$).

- [ ] **Step 1: Tests que fallan:** stats (backend) con 1 cliente en mora y 1 nuevo; lista ordena por Balance al hacer clic en la cabecera; la fila enlaza a `/customers/<id>`; detalle muestra «Nuevo préstamo» con `?customer=`; editar no envía `id_number`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + typecheck.
- [ ] **Step 5:** `git commit -m "feat(clientes): lista, ficha y edición con el diseño nuevo"`

### Task 10: Préstamos — nuevo en 6 pasos con contrato (`loan-new.html`)

**Files:**
- Rewrite: `frontend/app/loans/new/page.tsx` (partir en `frontend/app/loans/new/steps/{Cliente,Prestamo,Terminos,Garantias,Garantes,Revision}.tsx`, `schema.ts`, `useLoanDraft.ts`)
- Test: `frontend/app/loans/new/loan-new.test.tsx`

**Interfaces:**
- Consumes: `POST /api/loans/calculate/` (vista previa y comparación de métodos: una sola fuente de cálculo; borrar la fórmula local de `paymentAmount`), `GET /api/tenants/settings/` (topes; `null` → texto «Sin tope»), `contractsAPI` de plantillas (`/api/loans/contract-templates/?is_active=true`), `POST /api/loans/` con `contract_template` (Task 4), `collateralsAPI`, garantes, `apiFieldErrors`, `cleanPayload`, `Stepper`.
- Produces: `useLoanDraft()` → `{draft, save(partial), discard()}` en `localStorage` con clave `cf:loan-draft:<tenant>` (try/catch; sin storage funciona igual). Acepta prefill de la calculadora (`principal, rate, term, frequency, method, start_date`) y `?customer=`.

Pasos según el prototipo: 1 Cliente (búsqueda, perfil de crédito, avisos), 2 Préstamo (tipo en tarjetas, monto con política del tipo, oficial, propósito, notas), 3 Términos (tasa mensual con equivalente anual, plazo, frecuencia, 4 métodos con interés total cada uno, desembolso, día de pago, primer pago calculado, vista previa de 6 cuotas + última), 4 Garantías (opcional), 5 Garantes (opcional, padrón y «ya es garante de»), 6 Revisión. **Agregado al prototipo (decisión 4-dic):** en Revisión, bloque «Contrato» con la plantilla por defecto del tipo preseleccionada, selector de las activas que aplican y «Términos especiales»; si no hay ninguna, mensaje «No hay una plantilla de contrato activa para este tipo. Crea o activa una en Contratos › Plantillas.» con enlace a `/contract-templates` y «Crear solicitud» deshabilitado. Al crear → detalle del préstamo con toast «Solicitud creada · contrato CT-… en borrador».

- [ ] **Step 1: Tests que fallan:**
  - `no envía primer pago vacío y manda la plantilla elegida`.
  - `sin plantillas bloquea en revisión con enlace`.
  - `error de política vuelve al paso Términos`: rechazo `{interest_rate:['La tasa…']}` → stepper en 3, error junto a «Tasa mensual».
  - `muestra Sin tope cuando la política es null`.
  - `la vista previa viene de /calculate`: el monto de cuota mostrado es el de la respuesta mockeada.
  - `prefill desde la calculadora`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + typecheck.
- [ ] **Step 5:** `git commit -m "feat(préstamos): solicitud en 6 pasos con el diseño nuevo y contrato en la revisión"`

### Task 11: Préstamos — lista y detalle (`loans-list.html`, `loan-detail.html`) y «Nuevo contrato» desde Contratos

**Files:**
- Rewrite: `frontend/app/loans/page.tsx`, `frontend/app/loans/[id]/page.tsx`
- Modify: `frontend/app/contracts/page.tsx` (botón «Nuevo contrato» → `/loans/new?from=contract`; corregir «Ver plantillas» → `/contract-templates`), `frontend/app/billing/new/page.tsx:67` (`/api/loans/customers/`)
- Modify: `backend/apps/loans/views.py` (acción `stats` de préstamos si no existe)
- Test: `frontend/app/loans/loans-pages.test.tsx`

**Interfaces:**
- Produces: `GET /api/loans/stats/` → `{active_count, active_balance, pending_count, pending_amount, overdue_30_amount, overdue_count, disbursed_month_amount, disbursed_month_count}` (todo desde la BD; nada calculado en el navegador).
- Consumes: acciones existentes `approve`, `reject`, `disburse`; `LoanSerializer.total_amount/total_interest` (Task 5); `contract` del préstamo.

Lista: frase resumen, KPI, pestañas por estado (Por aprobar, Activos, En mora, Liquidados, Rechazados), filtros por tipo y oficial, columnas del prototipo con «Mora Nd». Detalle: cabecera con estado, acciones según estado (Aprobar/Rechazar si pendiente; Desembolsar si aprobado; Registrar pago si activo), KPI, pestañas Amortización (tabla con totales), Pagos, Garantías y garantes, Documentos (contrato y pagaré con estado de firmas), Actividad. Con `?from=contract` el asistente abre en el paso 1 con el bloque de contrato resaltado (texto «Vas a generar el contrato junto con la solicitud»).

- [ ] **Step 1: Tests que fallan:** pestaña «Por aprobar» filtra; detalle pendiente muestra Aprobar y no Registrar pago; «Ver plantillas» apunta a `/contract-templates`; billing/new pide `/api/loans/customers/`; la lista no muestra fechas 1969 (fecha nula → «—»).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + typecheck.
- [ ] **Step 5:** `git commit -m "feat(préstamos): lista y expediente con el diseño nuevo; nuevo contrato desde Contratos"`

### Task 12: Demo coherente y prueba de punta a punta

**Files:**
- Rewrite: `backend/apps/loans/management/commands/seed_demo_data.py`
- Create: `frontend/tests/e2e/flujo-cliente-prestamo.spec.ts`
- Modify: `docs/deployment/VPS.md` (pasos de este despliegue)

**Interfaces:**
- Consumes: servicios reales (crear préstamo con contrato → `approve` → `disburse` → registrar pagos con la distribución real), `seed_system_templates`.

- [ ] **Step 1: Tests que fallan:** `test_seed_demo_cuadra` (backend): tras sembrar, para cada préstamo `sum(pagos) == paid_amount`, ninguna cuota «pagada» sin pago que la cubra, ningún préstamo `paid` con balance > 0, todo pago con capital+interés+mora == monto. E2E: login → nuevo cliente (sin laborales) → nuevo préstamo 50,000 al 5 % mensual 12 cuotas francés → aprobar → desembolsar → el detalle muestra cuota RD$ 5,641.27 y contrato en borrador.
- [ ] **Step 2:** FAIL. **Step 3:** reescribir la siembra con los servicios. **Step 4:** PASS (backend) y e2e contra el stack local.
- [ ] **Step 5:** runbook: backup → `migrate_schemas` → `tenant_command seed_contract_templates --all` (o el comando nuevo) → re-sembrar demo (con OK de Juan, borra datos del demo) → humo en demo.crediflux.com.do. **No desplegar sin el visto bueno de Juan.**
- [ ] **Step 6:** `git commit -m "test(demo): siembra con los servicios reales y flujo e2e cliente → préstamo → desembolso"`

---

**Después de F3a (planes aparte):** F3b pagos (registrar, lista, detalle, revertir), calculadora y dashboard v2 por rol; F3c móvil (inicio, clientes, cliente, préstamo, cobrar); luego F4–F7 y grupos 9–11 (tarea 17tkuw6cbgx).
