# F4a — Mora, equipo y roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pasar al diseño nuevo `/loans/overdue` (con cobrador asignado por préstamo), el equipo (`/users`, `/users/new`, `/users/[id]`) y crear `/settings/roles`.

**Architecture:** Backend primero (cobrador en `Loan`, tablero de mora como servicio + endpoint, filtros y reinicio de contraseña del equipo, fábrica/reasignar en roles), después clientes API del front y una pantalla por tarea con las piezas `components/cf/*` y `components/mobile/*` ya hechas. Cierra con demo sembrado y un e2e por los dos proyectos.

**Tech Stack:** Django + DRF + django-tenants (pytest contra Postgres), Vite/React 19 + TanStack Query/Table, vitest + Testing Library, Playwright (chromium + mobile).

**Spec:** prototipos aprobados en `CrediFlux-v2/design-prototypes/`: `loans-overdue.html`, `team.html`, `user-new.html`, `user-detail.html`, `settings-roles.html` + `_tools/roles_states.html`. Inventario con rutas y líneas: `scratchpad/f4-exploration.md` §1–5, §11–13 (copiado al pie de este plan en «Notas de la exploración» lo que hace falta). Decisiones de Juan (6-dic): F4 partido en F4a/F4b; **agregar cobrador asignado por préstamo**; **alta con contraseña inicial + reinicio por el admin, sin presencia/IP/sesiones/invitaciones**; tipos de préstamo, réditos y SAN en fase propia.

## Global Constraints

- Rama `feat/f4a-equipo` (desde `feat/f3-ui` = f3fa5e2), worktree `../CrediFlux-v2-f3-nucleo`. Stack de prueba: contenedores `cf-f3-nucleo` (pytest) y `cf-f3-nucleo-web` :8102, front :3102, tenant `demo`.
- Todo en español; montos `RD$` con 2 decimales; nada de «USD».
- Pantallas en `<main className="cf-root cf-screen …">`, clases `cf-*` del DS, colores sólo por tokens (sin hex), claro y oscuro.
- Toda tabla con `DataTable` ordenable por cabecera; si la lista pagina en el servidor, el orden va al servidor (`sort`/`onSortChange`, patrón de `app/customers/page.tsx`).
- Móvil (<768 px, `useIsMobile`): las listas usan filas `MRow` de `components/mobile` como `app/customers/ClientesMovil.tsx`; campos 16 px y objetivos de 44 px ya los da el CSS global.
- Permisos: se gatea con `useCan` / `PermissionGate`; el backend es la autoridad.
- Nombres de roles y número de permisos: los del backend (`SYSTEM_ROLES`, catálogo de 12 módulos / 51 códigos), no los del prototipo («Oficial de crédito», «Supervisor de cobros», «Solo lectura»; «n de 51»).
- Contraseña: la regla de F1 (en pantalla sólo «8 o más caracteres» y «no sólo números»; lo demás lo decide el servidor con `lockout.validate_strength`).
- Commits terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push, no deploy.
- Backend: `docker exec cf-f3-nucleo pytest <ruta> -q`; tras migración nueva `--create-db` una vez. Front: `cd frontend && npx vitest run <ruta>` y `npm run typecheck`.

## Decisiones tomadas al escribir el plan (para revisión de Juan)

1. `/loans/overdue` muestra **toda** la mora (1 día o más) con pills por tramo: Todos · 1–30 · 31–60 · 61–90 · Más de 90 · Con promesa. El prototipo la limita a >30; la pestaña «En mora» de `/loans` ya muestra todo y esta pantalla es la que tiene cobrador y gestiones.
2. Mora sin «Recordatorio masivo», «Enviar WhatsApp» en lote, «Crear tarea» ni «Exportar» (sin backend; van con F5 cobranza). En lote sólo **Asignar cobrador**. Por fila: WhatsApp, Llamar, Registrar pago. KPI «Días promedio» sin la comparación con el mes anterior.
3. Cobrador elegible = usuario **activo** de la financiera cuyo rol tiene `collections.mobile`. Asignar/quitar pide `collections.supervise` (dueño, admin, gerente, supervisor de cobros).
4. Equipo: pestañas **Activos / Desactivados** (sin Invitaciones). KPIs: Miembros activos (con «de N» si hay `max_users`), Sin 2FA, Roles en uso. Columnas: Miembro, Rol, Último acceso, 2FA, Creado.
5. Detalle de usuario: pestañas Perfil / Rol y permisos / Actividad (Actividad sólo con `settings.audit`, lee la bitácora existente). KPIs: Rol (n de 51 permisos), Último acceso, 2FA, y «Préstamos asignados» sólo si su rol tiene `collections.mobile`. Sin sesiones ni «cobrado en el mes».
6. «Restablecer contraseña» = el admin fija una contraseña temporal; se cierran todas las sesiones de ese usuario. No es a sí mismo; al dueño sólo lo toca el dueño.
7. Roles en `/settings/roles`, enlazado desde el menú Administración («Roles y permisos», `team.view`). Sin las pestañas viejas del encabezado del prototipo.
8. Bugs que se arreglan de paso: filtros del equipo que el backend ignoraba (también arregla `payments/page.tsx`, que pide `is_active`), roles fijos en alta/edición (no se podía crear un Cobrador ni un rol propio), mora que sólo miraba la primera página, mensajes en inglés del alta/edición del equipo. **No** se toca `is_staff=True` en el alta (se anota para revisar aparte).

## Review Focus

1. Asignar como cobrador a un usuario desactivado, de otra financiera o cuyo rol no tiene `collections.mobile` → 400 y no cambia ningún préstamo (aunque vengan varios ids y sólo uno falle). Test en Task 1.
2. Borrar un rol con usuarios reasignándolos a `admin`, a sí mismo, a un rol inexistente o a uno que el actor no puede asignar → 400/403 y ni usuarios ni rol cambian (atómico). Test en Task 4.
3. Reinicio de contraseña: un admin (no dueño) sobre el dueño → 403; sobre sí mismo → 400; contraseña débil → 400 con el mensaje en español; tras el reinicio los tokens viejos de ese usuario dejan de servir. Test en Task 3.
4. Tablero de mora con préstamos sin teléfono, sin gestiones, con promesa vencida o cumplida: la fila sale con `telefono: null`, `ultima_gestion: null` y `promesa: null` (sólo cuenta la promesa con fecha ≥ hoy y `promise_kept` sin marcar); un préstamo con cuotas pagadas al día no aparece. Test en Task 2.
5. Lista del equipo con `role` desconocido o `is_active=false`: lista vacía o sólo desactivados, nunca 500; el dueño sale siempre como «Dueño» aunque su rol sea admin. Test en Task 3.

---

### Task 1: Cobrador asignado en el préstamo

**Files:**
- Modify: `backend/apps/loans/models.py` (junto a `loan_officer`, ~l.422)
- Create: `backend/apps/loans/migrations/0036_loan_collector.py`
- Create: `backend/apps/loans/services/collectors.py`
- Modify: `backend/apps/loans/views.py` (filtro `collector` en la lista de préstamos), `backend/apps/loans/serializers.py` (`LoanListSerializer` y el de detalle), `backend/apps/loans/urls.py`
- Test: `backend/apps/loans/tests/test_loan_collector.py`

**Interfaces:**
- Produces: `Loan.collector` (FK `users.User`, `null=True`, `on_delete=SET_NULL`, `related_name='collected_loans'`). En lista y detalle: `collector: int | null`, `collector_name: str | null`.
- Produces: `services.collectors.cobradores_elegibles(tenant) -> QuerySet[User]` (activos, `tenant=tenant`, rol con `collections.mobile`); `asignar_cobrador(loan_ids: list[UUID], collector: User | None, actor: User) -> int` (atómico, valida elegibilidad, audita cada préstamo con acción `update`, devuelve cuántos cambió).
- Produces: `GET /api/loans/collectors/` (`collections.view`) → `[{id, nombre, prestamos_asignados}]` ordenado por nombre; `POST /api/loans/assign-collector/` (`collections.supervise`) body `{loan_ids: [uuid], collector_id: int | null}` → `{actualizados: int}`; `GET /api/loans/?collector=<id>|none`.

- [ ] **Step 1: Write the failing tests** en `test_loan_collector.py`:
  - `test_asignar_cobrador_a_varios_prestamos` → 200 `{actualizados: 2}` y ambos `collector_id` cambian.
  - `test_quitar_cobrador_con_null` → `collector` queda `None`.
  - `test_rechaza_cobrador_inactivo_de_otra_financiera_o_sin_permiso` (parametrizado en los tres casos) → 400 y ningún préstamo cambia.
  - `test_asignar_exige_collections_supervise` → un `cashier` recibe 403.
  - `test_lista_filtra_por_cobrador_y_sin_cobrador` → `?collector=<id>` y `?collector=none`.
  - `test_collectors_lista_elegibles_con_conteo` → sólo roles con `collections.mobile`, con `prestamos_asignados`.
- [ ] **Step 2: Run** `docker exec cf-f3-nucleo pytest apps/loans/tests/test_loan_collector.py -q` → FAIL (campo/endpoint no existe).
- [ ] **Step 3: Implement** campo + migración, `services/collectors.py`, las dos vistas (APIView con `permission_codes`, patrón de `views_dashboard.py`), filtro y campos del serializer. Elegibilidad leyendo `Role.permissions` del tenant (`apps.users.models_roles.Role`; `admin` y el dueño tienen todo).
- [ ] **Step 4: Run** el archivo con `--create-db` → PASS; luego `pytest apps/loans -q` → PASS.
- [ ] **Step 5: Commit** `feat(loans): cobrador asignado por préstamo (campo, elegibles con collections.mobile, asignar en lote con collections.supervise y filtro ?collector)`.

### Task 2: Tablero de mora (servicio + endpoint)

**Files:**
- Create: `backend/apps/loans/services/overdue_board.py`
- Create: `backend/apps/loans/views_overdue.py`; Modify: `backend/apps/loans/urls.py`
- Test: `backend/apps/loans/tests/test_overdue_board.py`

**Interfaces:**
- Consumes: `arrears.arrears_since_expr`, `arrears.pending_late_fees_expr`, `portfolio.pendiente_cuota_expr`, `collections_desk._contactos` (mismas reglas de contacto y fechas en zona de la financiera), `Loan.collector` (Task 1).
- Produces: `overdue_board.filas(hoy: date, filtros: dict) -> QuerySet[Loan]` anotado con `_dias`, `_vencido` (Σ lo pendiente de cuotas sin saldar con vencimiento < hoy), `_cuotas_vencidas`, `_mora` (mora pendiente), `_ultima`, `_ultimo_tipo`, `_ultimo_resultado`, `_promesa_fecha`, `_promesa_monto`; `overdue_board.resumen(hoy) -> dict` y `overdue_board.conteos(hoy) -> dict`.
- Produces: `GET /api/loans/overdue-board/` (`collections.view`), paginado de 25. Parámetros: `tramo` ∈ {`1-30`,`31-60`,`61-90`,`90+`}, `con_promesa=1`, `sin_gestion=1` (7 días o más sin gestión, regla de `collections_desk.sin_gestion`), `collector=<id>|none`, `search` (nombre del cliente, número de préstamo o teléfono), `ordering` ∈ {`dias`,`vencido`,`mora`,`ultima_gestion`,`cliente`,`numero`} con `-`, por defecto `-dias`. Respuesta:
  ```json
  {"count": 0, "next": null, "previous": null,
   "resumen": {"saldo_en_riesgo": "0.00", "pct_cartera": 0.0, "vencido": "0.00", "cuotas_vencidas": 0,
               "mora": "0.00", "dias_promedio": 0, "promesas": {"monto": "0.00", "prestamos": 0, "hoy": 0}},
   "conteos": {"todos": 0, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 0, "con_promesa": 0, "sin_gestion": 0, "sin_cobrador": 0},
   "results": [{"id": "uuid", "numero": "LN-…", "cliente": "…", "customer_id": "uuid", "telefono": "+1809…" ,
                "collector": 3, "collector_name": "…", "vencido": "0.00", "cuotas_vencidas": 0, "mora": "0.00",
                "dias": 0, "ultima_gestion": {"fecha": "2026-12-01", "tipo": "call", "tipo_label": "Llamada", "resultado_label": "…"},
                "promesa": {"fecha": "2026-12-08", "monto": "0.00"}}]}
  ```
  `resumen` y `conteos` son de toda la mora (no del filtro). `saldo_en_riesgo` = Σ `outstanding_balance` de los préstamos en mora; `pct_cartera` sobre el saldo de la cartera activa con 1 decimal (`None` sin cartera).
- [ ] **Step 1: Write the failing tests**: `test_fila_trae_vencido_cuotas_mora_dias_y_cobrador`, `test_prestamo_al_dia_no_aparece`, `test_sin_telefono_sin_gestion_y_promesa_vencida_salen_null` (Review Focus 4), `test_promesa_cumplida_no_cuenta`, `test_filtros_tramo_con_promesa_sin_gestion_y_sin_cobrador`, `test_busca_por_telefono_y_numero`, `test_ordena_por_vencido_desc`, `test_resumen_y_conteos_no_dependen_del_filtro`, `test_exige_collections_view`. Montos exactos con un préstamo fábrica de cuotas conocidas (fábricas en `backend/tests/factories.py`, patrón de `test_collections_desk_service.py`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** el servicio (agregados en la BD, número fijo de consultas; nada de recorrer préstamos en Python salvo la página) y la vista con `PageNumberPagination(page_size=25)`.
- [ ] **Step 4: Run** `pytest apps/loans/tests/test_overdue_board.py apps/loans/tests/test_collections_desk_service.py -q` → PASS.
- [ ] **Step 5: Commit** `feat(loans): tablero de mora por préstamo con vencido, cuotas, mora, última gestión, promesa y cobrador, filtros por tramo y resumen`.

### Task 3: Equipo en el backend — filtros, datos de la lista y reinicio de contraseña

**Files:**
- Modify: `backend/apps/users/views.py` (`TeamMemberListView` l.448-489; nueva vista de reinicio), `backend/apps/users/serializers.py` (`TeamMemberListSerializer` l.755, mensajes l.642/648 y los de edición), `backend/apps/users/urls.py`
- Test: `backend/apps/users/tests/test_team_list_filters.py`, `backend/apps/users/tests/test_team_set_password.py`

**Interfaces:**
- Produces: `GET /api/users/team/?search=&role=&is_active=true|false&ordering=` (`ordering` ∈ {`nombre`,`rol`,`last_login_at`,`created_at`} con `-`; por defecto `nombre`). `search` en nombre, apellido y correo (`icontains`). Cada fila suma `role_name` (nombre del `Role` del tenant; «Dueño» si `is_tenant_owner`) e `is_2fa_enabled`. La respuesta suma `{"activos": int, "max_users": int | null}` al lado de `count`/`results`. Acepta `page_size` (máx. 200).
- Produces: `POST /api/users/team/<pk>/set-password/` (`team.edit` + `exigir_gestion`) body `{password}` → 204; valida con `lockout.validate_strength`; llama `tokens.revoke_user_credentials(target)`; audita (`AuditLog`, acción `update`, cambios `{"password": "restablecida por <actor>"}` sin la contraseña).
- [ ] **Step 1: Write the failing tests**: filtros `search`/`role`/`is_active`, orden, `role` desconocido → `results: []`, dueño con `role_name == "Dueño"`, `is_2fa_enabled`, `activos`/`max_users`, `test_page_size_hasta_200`; reinicio: 204 y login con la nueva funciona, el refresh viejo da 401; admin sobre dueño 403; sobre sí mismo 400; débil 400; sin `team.edit` 403; mensaje de correo duplicado en español («Ya existe un usuario con este correo.»).
- [ ] **Step 2: Run** `docker exec cf-f3-nucleo pytest apps/users/tests/test_team_list_filters.py apps/users/tests/test_team_set_password.py -q` → FAIL.
- [ ] **Step 3: Implement**. Traducir todos los `ValidationError`/`detail` en inglés del alta y edición del equipo.
- [ ] **Step 4: Run** `pytest apps/users -q` → PASS.
- [ ] **Step 5: Commit** `feat(users): el equipo filtra por búsqueda, rol y estado, ordena, trae nombre del rol y 2FA, y el admin puede fijar una contraseña temporal que cierra las sesiones del usuario`.

### Task 4: Roles en el backend — fábrica, restablecer y reasignar al borrar

**Files:**
- Modify: `backend/apps/users/views_roles.py` (`RoleViewSet` l.83-190), serializer de rol del mismo archivo o `serializers.py`
- Test: `backend/apps/users/tests/test_roles_reset_reassign.py`

**Interfaces:**
- Produces: cada rol trae `default_permissions: list[str] | null` (los de fábrica de `DEFAULT_ROLE_PERMISSIONS` para roles de sistema; `null` en propios) e `is_modified: bool`.
- Produces: `POST /api/users/roles/<key>/reset/` (`team.assign_roles`) → 200 con el rol; 400 en `admin` y en roles propios; respeta la regla anti-escalada R14 igual que PATCH; audita `role_change`.
- Produces: `DELETE /api/users/roles/<key>/?reassign_to=<key>` → 204: dentro de una transacción pasa todos los usuarios del rol (activos e inactivos) a `reassign_to` y borra el rol. Sin `reassign_to` y con usuarios sigue el 409 de hoy. 400 si `reassign_to` es el mismo rol, no existe o es `admin`; 403 si `validar_asignacion_de_rol(actor, tenant_id, reassign_to)` falla. Audita cada cambio de rol de usuario y el borrado.
- [ ] **Step 1: Write the failing tests**: `test_rol_sistema_trae_fabrica_y_is_modified`, `test_reset_restaura_fabrica`, `test_reset_rechaza_admin_y_propio`, `test_borrar_reasignando_mueve_usuarios_y_borra`, `test_reasignar_invalido_no_cambia_nada` (parametrizado: mismo, inexistente, admin, sin permiso → nada cambia; Review Focus 2).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** `pytest apps/users -q` → PASS.
- [ ] **Step 5: Commit** `feat(users): roles con permisos de fábrica, restablecer de fábrica y borrar reasignando a otro rol`.

### Task 5: Clientes API del front

**Files:**
- Create: `frontend/lib/api/roles.ts`
- Modify: `frontend/lib/api/users.ts` (tipo `User.role: string`, `role_name`, `is_2fa_enabled`, filtros `ordering`, `TeamList = Paginated<User> & {activos, max_users}`, `setTeamMemberPassword(id, password)`), `frontend/lib/api/loans.ts` (`collector`/`collector_name` en tipos, `getOverdueBoard(params)`, `getCollectors()`, `assignCollector(loanIds, collectorId | null)`)
- Test: `frontend/lib/api/roles.test.ts`

**Interfaces:**
- Produces: `rolesAPI.list(): Promise<Role[]>`, `get(key)`, `create({name, description, permissions})`, `update(key, partial)`, `reset(key)`, `remove(key, reassignTo?)`; `type Role = {key, name, description, is_system, permissions: string[], default_permissions: string[] | null, is_modified: boolean, user_count: number}`. Query keys: `['roles']`, `['team', params]`, `['overdue-board', params]`, `['collectors']`.
- Produces: `type OverdueBoard`, `OverdueRow`, `OverdueParams` con los nombres exactos de la respuesta de Task 2.
- [ ] **Step 1: Test** que `remove('cajero', 'cashier')` llama `DELETE /api/users/roles/cajero/?reassign_to=cashier` y `reset` hace `POST …/reset/` (mock de `apiClient`, patrón de los tests existentes de `lib/api`).
- [ ] **Step 2–4:** FAIL → implementar → PASS + `npm run typecheck` limpio (ajustar los usos del tipo de rol viejo que rompan).
- [ ] **Step 5: Commit** `feat(front): clientes de roles, tablero de mora, cobradores y reinicio de contraseña`.

### Task 6: Pantalla de mora `/loans/overdue`

**Files:**
- Modify (reescribir): `frontend/app/loans/overdue/page.tsx`
- Create: `frontend/app/loans/overdue/MoraMovil.tsx`, `frontend/app/loans/overdue/AsignarCobrador.tsx` (diálogo)
- Test: `frontend/app/loans/overdue/overdue-page.test.tsx`

**Interfaces:**
- Consumes: Task 5 (`getOverdueBoard`, `getCollectors`, `assignCollector`).
- Contenido (prototipo `loans-overdue.html`): `PageHeader` (eyebrow «Cartera», título «Préstamos en mora», sub «{todos} préstamos, {con_promesa} con promesa de pago activa.», acción «Mesa de cobranza» → `/dashboard` sólo si el usuario ve el dashboard de Cobranza). `KpiStrip` con 5: Saldo en riesgo (+ «{pct} % de la cartera»), Cuotas vencidas (RD$ + «{n} cuotas»), Mora acumulada, Días promedio, Promesas activas (RD$ · «{n} préstamos · {hoy} vence hoy»). `StatusTabs` de tramos con los `conteos`. Barra: buscar, chips «Sin gestión 7 días {n}» y «Sin cobrador {n}», select «Cobrador» (Todos / Sin asignar / cada elegible). Tabla con selección: Préstamo (mono, enlace a `/loans/:id`) · Cliente + teléfono · Cobrador («Sin asignar» en tono mora) · Vencido + «{n} cuotas» · Mora · Días (`cf-pill--mora`, `--heavy-mora` desde 90) · Última gestión + fecha · Promesa (fecha; «Hoy» con `cf-pill--today`; «—») · acciones WhatsApp (`wa.me`), Llamar (`tel:`), Registrar pago (`/payments/new?loan={id}`). Barra de selección «{n} seleccionados · RD$ {Σ vencido}» con «Asignar cobrador» (sólo con `collections.supervise`). Diálogo: select de elegibles + «Quitar cobrador»; tras guardar invalida `['overdue-board']` y `['collectors']` y muestra toast «Cobrador asignado a {n} préstamos.». Estados: cargando, `ErrorState` con Reintentar, vacío «No hay préstamos en mora.» (y con filtro: «Ningún préstamo coincide con el filtro.»). Paginación de 25. Móvil: `MKpis` (saldo en riesgo, vencido), `MChips` de tramos, `MBuscar`, filas `MRow` (cliente, número, vencido, `MEstado` «{dias} D»), «Ver más».
- [ ] **Step 1: Tests**: pinta KPIs y filas del mock; el pill de tramo manda `tramo=31-60`; ordenar por «Vencido» manda `ordering=-vencido`; sin `collections.supervise` no hay casillas ni «Asignar cobrador»; asignar llama `assignCollector([ids], 7)`; error → «Reintentar»; vacío; móvil muestra filas `MRow`.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `feat(mora): /loans/overdue con el diseño nuevo, tablero del servidor (toda la mora, no la primera página), tramos, cobrador asignado en lote y vista móvil`.

### Task 7: Lista del equipo `/users`

**Files:**
- Modify (reescribir): `frontend/app/users/page.tsx`; Create: `frontend/app/users/EquipoMovil.tsx`
- Test: `frontend/app/users/users-page.test.tsx`

**Interfaces:**
- Consumes: Task 5 (`getTeamMembers` con filtros, `rolesAPI.list`).
- Contenido: `PageHeader` (eyebrow «Administración», título «Equipo», acciones «Roles y permisos» → `/settings/roles` y «Nuevo usuario» → `/users/new` con `team.create`). `KpiStrip`: Miembros activos («{activos}» + «de {max_users}» si viene), Sin 2FA (cuenta de una petición `is_active=true&page_size=200`), Roles en uso (roles con `user_count > 0` de `rolesAPI.list`). `StatusTabs`: Activos / Desactivados (`is_active`). Buscar + select de rol (de `rolesAPI.list`). `DataTable` con orden en servidor: Miembro (`cf-avatar` con iniciales, nombre, correo, «tú» si es el usuario actual) · Rol (`role_name`) · Último acceso (fecha relativa «hace 2 h» / «Nunca») · 2FA (check o «Sin 2FA» en tono aviso) · Creado. Fila clic → `/users/:id`. Móvil: `MRow` (iniciales, nombre, rol, `MEstado` «SIN 2FA» si aplica).
- [ ] **Step 1: Tests**: buscar manda `search`, pestaña Desactivados manda `is_active=false`, ordenar por «Último acceso» manda `ordering=-last_login_at`, el rol muestra `role_name` (incluye «Cobrador» y un rol propio), sin `team.create` no hay «Nuevo usuario», vacío y error.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `feat(equipo): /users con el diseño nuevo, filtros reales en el servidor, 2FA y roles de la financiera`.

### Task 8: Nuevo usuario `/users/new`

**Files:**
- Modify (reescribir): `frontend/app/users/new/page.tsx`
- Test: `frontend/app/users/new/user-new.test.tsx`

**Interfaces:**
- Consumes: `rolesAPI.list`, `usePermissionCatalog` (`lib/permissions.ts`), `usersAPI.createTeamMember`, `getTeamMembers` (para `activos`/`max_users`).
- Contenido (prototipo `user-new.html`), secciones numeradas `cf-sec` como `app/payments/new/page.tsx`: 01 Datos personales (Nombre*, Apellido*, Correo* con ayuda «Con este correo entra. Es único en CrediFlux.», Teléfono, Usuario opcional) · 02 Trabajo (Cargo, Departamento) · 03 Rol: tarjetas por rol (nombre, «{user_count} usuarios · sistema|propio»; `admin` sólo si el actor es dueño o superusuario; sin `team.assign_roles` la sección no aparece y el backend pone el rol por defecto) y panel «Lo que puede hacer un {rol} — {n} de 51 permisos» por módulo del catálogo (Todo / lista de etiquetas / —) · 04 Contraseña inicial con el aviso «No la mandes por WhatsApp junto con el correo.» y checklist F1. Rail «Resumen»: iniciales, nombre, correo, rol, cargo, «Usuarios activos {activos} → {activos+1}» (+ «de {max_users}»), botón «Crear usuario». Errores del servidor por campo (`Field` con `error`); al crear → toast «Usuario creado.» y navega a `/users/:id`. Formulario con react-hook-form + zod; `role: z.string().min(1)`.
- [ ] **Step 1: Tests**: aparecen «Cobrador» y un rol propio y se envía su `key`; el panel cuenta los permisos del rol elegido; sin `team.assign_roles` no hay sección de rol; error 400 del correo se pinta en el campo; éxito navega al detalle.
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `feat(equipo): nuevo usuario con el diseño nuevo, cualquier rol de la financiera y lo que puede hacer`.

### Task 9: Detalle de usuario `/users/[id]`

**Files:**
- Modify (reescribir): `frontend/app/users/[id]/page.tsx`; Create: `frontend/app/users/[id]/RestablecerClave.tsx`
- Test: `frontend/app/users/[id]/user-detail.test.tsx`

**Interfaces:**
- Consumes: `getTeamMember`, `updateTeamMember` (PATCH), `deactivate`/`activate` existentes, `setTeamMemberPassword`, `rolesAPI.list`, `usePermissionCatalog`, `loansAPI.getLoans({collector: id})` (sólo `count`), bitácora `GET /api/audit/logs/?model_name=User&object_id=<id>` (cliente existente de auditoría; si no hay, añadir `auditAPI.list(params)` en `lib/api/audit.ts`).
- Contenido (prototipo `user-detail.html`): cabecera con iniciales, eyebrow «Equipo — usuario desde {fecha}», nombre, «{role_name} · {correo}» y estado (Activo/Desactivado); acciones «Restablecer contraseña» (`team.edit`; diálogo con contraseña nueva + checklist F1 y aviso «Se cerrarán sus sesiones abiertas.») y «Desactivar»/«Activar» (`team.delete`, `useConfirm`). Ninguna acción sobre sí mismo ni sobre el dueño salvo que el actor sea el dueño. `KpiStrip`: Rol («{n} de 51 permisos»), Último acceso, Verificación 2FA (Activa / Sin 2FA), Préstamos asignados (sólo si el rol tiene `collections.mobile`; enlace a `/loans/overdue?collector={id}`; la pantalla de mora lee `collector` de la URL al montar). Pestañas: **Perfil** (formulario con save bar `cf-save-bar`: nombre, apellido, teléfono, cargo, departamento; correo sólo lectura) · **Rol y permisos** (select de rol con `team.assign_roles`, nota «El cambio vale desde su próxima acción, sin cerrar su sesión.», enlace «Editar el rol {nombre} →» a `/settings/roles?rol={key}`, tabla sólo lectura Módulo | Puede | No puede | n/m) · **Actividad** (sólo con `settings.audit`: línea de tiempo de la bitácora con autor y fecha).
- [ ] **Step 1: Tests**: guardar perfil manda PATCH sólo con lo cambiado; cambiar rol a «Cobrador» manda `role: 'collector'` y muestra «Préstamos asignados»; restablecer llama `setTeamMemberPassword` y muestra toast «Contraseña restablecida. Sus sesiones se cerraron.»; sin `settings.audit` no hay pestaña Actividad; sobre el propio usuario no hay Desactivar ni Restablecer.
- [ ] **Step 2–4:** FAIL → implementar → PASS (incluye que `/loans/overdue` tome `?collector=` inicial; añadir ese caso a `overdue-page.test.tsx`).
- [ ] **Step 5: Commit** `feat(equipo): detalle de usuario con el diseño nuevo, rol y permisos, restablecer contraseña y actividad`.

### Task 10: Roles y permisos `/settings/roles`

**Files:**
- Create: `frontend/app/settings/roles/page.tsx`, `frontend/app/settings/roles/NuevoRol.tsx`, `frontend/app/settings/roles/EliminarRol.tsx`
- Modify: `frontend/components/layout/nav.ts` (Administración: «Roles y permisos» → `/settings/roles`, `team.view`, después de Equipo)
- Test: `frontend/app/settings/roles/roles-page.test.tsx`

**Interfaces:**
- Consumes: `rolesAPI.*`, `usePermissionCatalog`, `getTeamMembers({role})` (para listar los usuarios del rol al borrar).
- Contenido (prototipo `settings-roles.html` + `roles_states.html`): `PageHeader` («Administración», «Roles y permisos», sub «Qué puede hacer cada rol del equipo.»). Columna izquierda: «Roles» + «Nuevo rol» (`team.assign_roles`); roles de sistema con «{n} usuarios · sistema» y punto de aviso si `is_modified`; «Roles propios» con menú Renombrar / Duplicar / Eliminar. Panel: nombre + pill (Sistema/Propio), descripción; `admin`: aviso «Este rol tiene todos los permisos y no se puede modificar.» y toggles deshabilitados; sistema modificado: banner «Rol del sistema modificado: {n} permisos distintos a los de fábrica.» + «Restablecer permisos de fábrica» (con `useConfirm`) y punto amarillo en cada permiso distinto. Módulos plegables del catálogo con «{n}/{m}» y `cf-toggle` por permiso (etiqueta + código mono). Save bar «{n} cambios sin guardar en {rol} · Descartar · Guardar cambios» (PATCH `permissions`). Errores 403 de anti-escalada → toast con el texto del servidor. Diálogo Nuevo rol: Nombre*, Descripción, «Partir de» (copia permisos de otro rol, muestra «{n} permisos»). Duplicar = Nuevo rol con «Partir de» fijado. Eliminar: sin usuarios → `useConfirm`; con usuarios → diálogo con la lista de usuarios y select «Pasarlos a» (todos los roles menos el propio y `admin`) → «Reasignar y eliminar» (`remove(key, reassignTo)`). `?rol={key}` selecciona ese rol al entrar. Sin `team.assign_roles` todo en sólo lectura. Móvil: la lista de roles arriba como `MChips` y el panel debajo.
- [ ] **Step 1: Tests**: cambiar dos toggles muestra «2 cambios sin guardar» y Guardar manda PATCH con los permisos; Descartar vuelve; `admin` deshabilitado; rol modificado muestra el banner y Restablecer llama `reset`; borrar con usuarios pide «Pasarlos a» y llama `remove('supervisor-zona', 'collector')`; `?rol=cashier` lo selecciona; sin permiso no hay toggles activos; el menú tiene «Roles y permisos».
- [ ] **Step 2–4:** FAIL → implementar → PASS.
- [ ] **Step 5: Commit** `feat(roles): /settings/roles con el diseño nuevo — permisos por módulo, fábrica, nuevo/duplicar y eliminar reasignando`.

### Task 11: Demo y e2e

**Files:**
- Modify: el comando `seed_demo_data` (`backend/apps/loans/management/commands/seed_demo_data.py` o donde esté) — un usuario «Cobrador» del demo (sin credenciales en el repo: contraseña aleatoria que no se imprime) con 3 préstamos en mora asignados y uno en mora sin cobrador; un rol propio «Supervisor de zona».
- Create: `frontend/tests/e2e/equipo-roles-mora.spec.ts` (usa `entrar` de `tests/e2e/sesion.ts`)
- Test: el test del seed si existe (`grep -rn seed_demo_data backend/apps/*/tests`).

- [ ] **Step 1: e2e** (chromium y mobile; en mobile sólo el tramo de mora): mora → filtrar «Sin cobrador» → seleccionar la fila → Asignar cobrador al Cobrador del demo → la fila sale con su nombre; equipo → buscar al Cobrador → detalle → pestaña Rol y permisos muestra «de 51»; roles → «Supervisor de zona» → cambiar un permiso → Guardar → recargar y sigue; Duplicar «Cajero» → eliminar la copia.
- [ ] **Step 2:** reseed `docker exec cf-f3-nucleo-web python manage.py tenant_command seed_demo_data --schema=demo --reset --no-input` y correr el e2e nuevo → verde.
- [ ] **Step 3:** suite completa: `pytest -q` (backend), `npx vitest run`, `npm run typecheck`, `npx playwright test` (todos los proyectos juntos) → verde; reseed al final.
- [ ] **Step 4: Commit** `test(e2e): mora con cobrador, equipo y roles; demo con cobrador y rol propio`.

---

## Notas de la exploración (para quien ejecute)

- Mora del préstamo: única regla en `backend/apps/loans/services/arrears.py`; cifras de cobranza en `services/collections_desk.py` (convenciones: `Decimal` 2 decimales, % 1 decimal, agregados en BD). `?in_arrears=1` ya existe en `GET /api/loans/` (views.py ~535).
- Gestiones: `apps/loans/models_collections.py` (`contact_date`, `contact_type`, `outcome`, `promise_date` l.147, `promise_kept` l.155).
- Roles: modelo `apps/users/models_roles.py`; catálogo `apps/users/permissions_catalog.py` (`MODULES`, `SYSTEM_ROLES`, `DEFAULT_ROLE_PERMISSIONS`); API `apps/users/views_roles.py`; reglas de asignación `serializers.validar_asignacion_de_rol` (l.600) y `authz.exigir_gestion` (l.100); cierre de sesiones `users/tokens.py:48 revoke_user_credentials`.
- Front: piezas `components/cf/{PageHeader,KpiStrip,StatusTabs}.tsx`, `components/ui/{data-table,error-state,confirm-dialog,dialog,field,switch}.tsx`, `components/mobile`, `lib/permissions.ts`. Pantallas modelo: `app/customers/page.tsx` (lista + orden en servidor + móvil), `app/customers/[id]/edit/page.tsx` (save bar), `app/payments/new/page.tsx` (secciones numeradas + rail), `app/loans/[id]/page.tsx` (pestañas).
- Fuera de F4a: índice de configuración, general, políticas, e-CF (F4b); tipos de préstamo, réditos y SAN (fase propia); invitaciones, presencia, IP y sesiones (descartado).
