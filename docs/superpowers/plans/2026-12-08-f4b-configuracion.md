# F4b — Configuración (índice, general, políticas, e-CF) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pasar al diseño nuevo el índice `/settings`, las políticas de préstamo `/settings/loans` y la facturación electrónica `/settings/ecf`, y partir la vieja `/settings/general` (2230 líneas, 6 pestañas) en cinco páginas con el mismo lenguaje (Perfil, Seguridad, Organización, Apariencia, Canales).

**Architecture:** Backend primero (resumen vivo del índice con alertas, montos de la política por moneda, impacto de los topes sobre préstamos vivos, gracia antes del primer pago, pistas de la key e-CF y resultado de la prueba de conexión), después una pantalla por tarea con secciones numeradas `cf-sec` + barra de guardado `cf-save-bar`, como `app/payments/new/page.tsx` y `app/customers/[id]/edit/page.tsx`. Las políticas se parten en un hook de borrador (diferencias, «Antes: …», guardar/descartar) y archivos por sección. Cierra con e2e.

**Tech Stack:** Django + DRF + django-tenants (pytest contra Postgres), Vite/React 19 + TanStack Query, vitest + Testing Library, Playwright (chromium + mobile).

**Spec:** prototipos aprobados en `CrediFlux-v2/design-prototypes/` (sin seguimiento en git; leer del checkout principal): `settings-index.html`, `settings-loans.html`, `settings-ecf.html` (D7, 30-oct) y `settings-general.html` (22-oct, vieja: sólo como referencia de secciones). Inventario: `scratchpad/f4-exploration.md` §6–9, §11–13 de la sesión del 6-dic (`/private/tmp/claude-501/-Users-JuanPerez-Documents-Django-Projects-CrediFlux-v2/f0f23084-c712-4a27-b26e-b726383b36dd/scratchpad/f4-exploration.md`). Decisión de Juan (6-dic): F4b = índice, general, políticas, e-CF; tipos de préstamo, réditos y SAN en fase propia.

## Global Constraints

- Rama `feat/f4b-config` (desde `feat/f3-ui` = a265e72), worktree `../CrediFlux-v2-f3-nucleo`. Stack de prueba: contenedores `cf-f3-nucleo` (pytest) y `cf-f3-nucleo-web` :8102, front :3102, tenant `demo`.
- Todo en español; montos con 2 decimales y el símbolo de **su** moneda (`DOP` → «RD$», `USD` → «US$», `EUR` → «€», `GBP` → «£»; helper único `simboloMoneda(code)` en `lib/utils/currency.ts`, y en el backend `SIMBOLOS_MONEDA` en `apps/tenants/currency.py`). La moneda por defecto de una financiera es DOP salvo que la cambie; nunca «USD» suelto en un texto.
- Multimoneda en F4b = configuración + topes por moneda (decisión de Juan, 8-dic). Elegir moneda en el préstamo nuevo, caja, dashboards y reportes por moneda van en la fase propia «Multimoneda»; F4b no los toca.
- Tasas siempre «% mensual» (la política guarda % mensual desde tenants/0022; topes vacíos = `null` = sin tope).
- Pantallas en `<main className="cf-root cf-screen …">`, clases `cf-*` del DS (`cf-sec`, `cf-sec__eyebrow|title|desc`, `cf-save-bar`, `cf-card`, `cf-input`, `cf-select`, `cf-toggle`, `cf-checkbox`, `cf-btn--*`, `cf-mono`), colores sólo por tokens (sin hex ni `slate-*`/`#163300`), claro y oscuro.
- Encabezado con `components/cf/PageHeader.tsx`; alertas con `components/cf/AlertList.tsx`; errores de carga con `ErrorState`; confirmaciones con `useConfirm`.
- Formularios: `Field` de `components/ui/field.tsx`, montos con `money-input.tsx`, switches con `components/ui/switch.tsx`. Sin `settings.edit` todo se ve en sólo lectura (inputs `disabled`, sin barra de guardado), como hoy (`tests/unit/settings-general-readonly.test.tsx`).
- Barra de guardado: aparece sólo con cambios; texto `«{n} cambio(s) sin guardar · {etiquetas}»` (etiquetas en minúscula separadas por «y» / «,»), botones «Descartar» y «Guardar cambios». Al salir con cambios, `useConfirm` («Tienes cambios sin guardar. ¿Salir sin guardar?»).
- Móvil (<768 px, `useIsMobile`): sin nav lateral (las secciones van seguidas), el rail va debajo, la barra de guardado fija abajo por encima del asistente (patrón `MSticky` de `components/mobile`).
- Permisos: se gatea con `useCan` / `PermissionGate`; el backend es la autoridad. `settings.view` lee y `settings.edit` escribe la política y la financiera; `billing.view` / `billing.config` para e-CF; `team.view` para equipo/roles/2FA.
- Commits terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push, no deploy.
- Backend: `docker exec cf-f3-nucleo pytest <ruta> -q`; tras migración nueva `--create-db` una vez. Front: `cd frontend && npx vitest run <ruta>` y `npm run typecheck`.

## Decisiones tomadas al escribir el plan (para revisión de Juan)

1. **General se parte en cinco páginas**, una por tarjeta del índice D7 (no hay prototipo D7 de general): `/settings/profile` (Tu perfil), `/settings/security` (Seguridad), `/settings/organization` (Organización), `/settings/appearance` (Apariencia), `/settings/channels` (Canales y alertas). `/settings/general` queda como redirección (`#profile`→profile, `#security`→security, `#business`→organization, `#email`/`#notifications`→channels, `#appearance`→appearance, sin hash → `/settings`). Se borra la página de 2230 líneas.
2. **Fuera de general** (no existen en el backend): módulos contratados con precio, temas V1/V4/V5, Twilio/SES/Banco Popular, matriz de notificaciones por evento, lista blanca de IPs, timeout de sesión, política de contraseñas configurable, zona peligrosa. «Suscripción» (plan, usuarios máximos) se muestra en Organización en sólo lectura.
3. **Perfil y Seguridad son de cada usuario**: se llega desde el menú de usuario («Mi perfil», «Seguridad»), sin pedir `settings.view`. Seguridad = cambiar mi contraseña + mi 2FA + (con `team.view`) «2FA en el equipo: n de m» y quiénes no la tienen, con enlace a su ficha. `require_2fa` se muestra como estado («Obligatoria para dueño y administradores» / «No obligatoria en esta financiera»), no se edita (sólo lo cambia la plataforma).
4. **Índice**: tarjetas del prototipo menos «invitaciones» y «verificado» (no existen): Operación (Políticas de préstamos, Facturación electrónica, Tu perfil) · Equipo y seguridad (Roles y permisos, Equipo, Seguridad) · Financiera y comunicación (Organización, Apariencia, Canales y alertas). «Requiere atención» con cuatro alertas reales: dueño/admin activo sin 2FA; secuencia e-NCF activa con menos de 50 (sólo con DGII directo); NexConnect sin key; NexConnect en producción con key de prueba. Sin alertas, el bloque no se muestra.
5. **Políticas**: siete secciones del prototipo con los campos que existen. «Cédula siempre» fijo. «Revertir un pago: código del dueño o de un administrador · Fijo». «Saldo anticipado» y «Cómo se aplican los pagos» (ya en DS) pasan a la sección 06 Pagos sin cambiar su lógica. Los defaults del modelo **no** cambian (financieras nuevas siguen «sin tope»). Los rellenos del front (`min_loan_amount || 100`, `max_loan_term_months || 60`, `enhanced_verification_amount || 5000`, `max_active_loans_per_customer || 3`) son números inventados que se ven como si fueran la política guardada: se quitan y se muestra lo que hay (vacío = sin tope).
5a. **Multimoneda (Juan, 8-dic: «config + topes por moneda»)**: 01 trae «Moneda por defecto» (DOP por defecto), «Permitir préstamos en otras monedas» y cuáles (US$, €, £). Los montos de la política (monto mín./máx., garante desde, garantía desde, auto-aprobación hasta, verificación adicional desde, mora fija) se definen **por moneda**: los de la moneda por defecto siguen en sus columnas de siempre; los de las demás van en `Tenant.currency_limits` (JSON). El backend valida cada préstamo contra los montos de **su** moneda; una moneda no admitida → 400 «La financiera no presta en {símbolo}.»; mora fija sin monto para una moneda admitida → no se deja guardar la política. `currency_symbol` se calcula de `default_currency` al guardar.
5b. **Gracia antes del primer pago (Juan, 8-dic: configurable con default)**: `default_grace_period_days` se edita en 01 como «Gracia antes del primer pago» (días, 0 por defecto = un período después del desembolso). Se usa en el préstamo nuevo (fecha de primer pago sugerida = desembolso + un período + gracia) y en el desembolso de un préstamo sin `first_payment_date` (hoy vence la primera cuota el mismo día del desembolso). Es distinto de «Días de gracia» de la mora (`grace_period_days`), y la pantalla lo dice.
6. **Rail «Así queda un préstamo típico»**: RD$ 75,000 (o el monto mínimo si es mayor) al plazo, frecuencia y tasa por defecto del borrador, cuota calculada con `POST /api/loans/calculate/` (método francés), garante «Hace falta» / «No hace falta» según el umbral, y «Si la cuota vence el 15 {mes próximo} → mora desde {15 + gracia + 1}» con «Antes del cambio» si cambió la gracia. Impacto: con topes cambiados, «Bajar la tasa máxima a X % no toca los N préstamos vivos que tienen más» (conteo real del backend).
7. **`default_loan_type` `education` → `student`** (migración de datos + choices; `education` no es un `Loan.loan_type`).
8. **e-CF**: sólo tres tarjetas (NexConnect «Recomendado», DGII directo, Sin facturación). DGMax/EF2 dejan de ofrecerse; si una financiera ya los tiene, se ve un aviso «Proveedor actual: DGMax.do (ya no se ofrece). Elige uno de estos.» y ninguna tarjeta marcada. La key muestra los últimos 4 (`nxc_live_••••4f2a`). «Probar ahora» devuelve latencia, hora y último e-CF; **no** se guarda (se ve hasta recargar). Guardar producción con key de prueba → 400.

## Review Focus

1. Borrador de políticas: borrar un tope (vacío) se guarda como `null` y la barra lo cuenta como cambio; escribir el mismo valor que había (o «2.5» vs «2.50») **no** cuenta como cambio; «Descartar» vuelve exactamente a lo cargado. Test en Task 6.
2. Usuario con `settings.view` sin `settings.edit`: ve todas las secciones en sólo lectura y nunca aparece la barra de guardado, ni en políticas ni en Organización/Apariencia/Canales. Tests en Tasks 6 y 12.
3. Resumen del índice para un rol sin `team.view` ni `billing.view` (p. ej. gerente con sólo `settings.view`): los bloques `equipo`, `roles`, `seguridad` y `ecf` vienen `null`, las alertas de 2FA/e-CF no salen y la página no rompe (las tarjetas sin dato muestran sólo la descripción). Test en Tasks 1 y 5.
4. e-CF de una financiera con `ecf_provider='dgmax'`: GET no rompe, el front muestra el aviso y guardar con NexConnect funciona; PATCH con `ecf_provider='dgmax'` → 400. Tests en Tasks 4 y 10.
5. Impacto de topes con parámetros vacíos, no numéricos o tope mínimo > máximo: 400 en español en vez de 500; préstamos en `variable_rd` se comparan por su tasa mensual equivalente (`monthly_equivalent_rate`), no por la tasa cruda. Test en Task 3.
6. Multimoneda: un préstamo de US$ 1,000 con mínimo RD$ 5,000 y mínimo US$ 500 **pasa** (se compara con el de su moneda); quitar US$ de las admitidas no borra sus montos guardados ni toca préstamos vivos en US$ (sólo impide nuevos); cambiar la moneda por defecto de DOP a USD con préstamos vivos en DOP pide confirmación y los montos de DOP pasan a `currency_limits` en vez de perderse. Tests en Tasks 2 y 9.

---

### Task 1: Resumen vivo del índice (backend)

**Files:**
- Create: `backend/apps/tenants/services/settings_summary.py`
- Create: `backend/apps/tenants/views_summary.py`; Modify: `backend/apps/tenants/urls.py` (junto a `settings/`, l.21)
- Test: `backend/apps/tenants/tests/test_settings_summary.py`

**Interfaces:**
- Produces: `settings_summary(tenant, user) -> dict` y `GET /api/tenants/settings/summary/` (`settings.view`) →
  ```
  {
    alertas: [{tipo: 'sin_2fa'|'secuencia_baja'|'ecf_sin_key'|'ecf_key_prueba', severidad: 'urgente'|'revisar',
               titulo: str, detalle: str, href: str}],
    politica: {tasa_min: str|null, tasa_max: str|null, mora_tipo: 'percentage'|'fixed'|'none',
               mora_valor: str|null, gracia: int},
    organizacion: {business_name: str, tax_id: str|null},
    apariencia: {primary_color: str|null, has_logo: bool},
    canales: {whatsapp: bool, correo: bool},
    ecf: {proveedor: str, ambiente: str, has_api_key: bool} | null,      # billing.view
    roles: {total: int, propios: int} | null,                            # team.view
    equipo: {activos: int, max_users: int|null} | null,                  # team.view
    seguridad: {activos: int, con_2fa: int, require_2fa: bool} | null    # team.view
  }
  ```
- Textos de alertas (exactos): `sin_2fa` (urgente, una por dueño/admin activo sin 2FA) titulo `«{nombre} ({Dueño|Administrador}) no tiene verificación en dos pasos»`, detalle `«Sin ella no puede autorizar reversiones de pagos.»`, href `/users/{id}`; `secuencia_baja` (revisar, sólo proveedor `direct`, secuencias activas con `available_count < 50`) titulo `«Secuencia e-NCF {prefix} por debajo de 50»`, detalle `«Quedan {n}. Hay que pedir un rango nuevo a la DGII.»`, href `/billing/sequences`; `ecf_sin_key` (urgente, NexConnect sin key) titulo `«Falta la API key de NexConnect»`, detalle `«Sin ella no se emiten comprobantes.»`, href `/settings/ecf`; `ecf_key_prueba` (urgente, NexConnect en `ecf` con `is_test_key`) titulo `«La key de NexConnect es de pruebas»`, detalle `«En producción hace falta una key nxc_live_.»`, href `/settings/ecf`.
- `canales.whatsapp` = `whatsapp_phone_id` y token presentes; `canales.correo` = `smtp_host` y `smtp_password` presentes.

- [ ] **Step 1: Write the failing tests** en `test_settings_summary.py`:
  - `test_resumen_completo_para_admin` → todas las claves no nulas; `roles.propios` cuenta sólo `is_system=False`; `seguridad.con_2fa` cuenta activos con `is_2fa_enabled`.
  - `test_recorta_por_permiso` → rol propio con sólo `settings.view`: `ecf`, `roles`, `equipo`, `seguridad` son `None`, y no hay alertas `sin_2fa` ni `ecf_*`.
  - `test_alerta_dueno_sin_2fa` → título exacto con «(Dueño)»; un cajero sin 2FA no genera alerta; un admin desactivado tampoco.
  - `test_alerta_secuencia_baja_solo_con_dgii_directo` → con `direct` y 38 disponibles sale con «Quedan 38.»; con `nexconnect` no sale.
  - `test_alertas_nexconnect_key` → sin key: `ecf_sin_key`; `ecf` + key `nxc_test_…`: `ecf_key_prueba`; `ecf` + `nxc_live_…`: ninguna.
  - `test_resumen_exige_settings_view` → cajero 403.
- [ ] **Step 2: Run** `docker exec cf-f3-nucleo pytest apps/tenants/tests/test_settings_summary.py -q` → FAIL (404).
- [ ] **Step 3: Implement** el servicio (Role y User del tenant; `FiscalSequence` en el schema del tenant; `credentials_for_tenant(tenant).is_test_key` atrapando `NexConnectCredentialsError`/`SecretDecryptionError` como en `ECFProviderConfigSerializer.to_representation`) y la vista APIView con `permission_codes = {'GET': 'settings.view'}` (patrón de `TenantSettingsView`); los recortes con `has_perm(user, …)`. Dueño = `user.is_tenant_owner` (el mismo criterio que usa F4a en el equipo).
- [ ] **Step 4: Run** el archivo → PASS; `pytest apps/tenants -q` → PASS.
- [ ] **Step 5: Commit** `feat(tenants): resumen de configuración con alertas (2FA de dueño/admin, secuencia baja, key de NexConnect) recortado por permiso`.

### Task 2: Política por moneda (backend)

**Files:**
- Create: `backend/apps/tenants/currency.py`
- Modify: `backend/apps/tenants/models.py` (campo `currency_limits` junto a `supported_currencies`, l.~769), `backend/apps/tenants/serializers.py` (`TenantSerializer`/`TenantUpdateSerializer`: `currency_limits` + validación)
- Create: `backend/apps/tenants/migrations/0025_currency_limits.py`
- Modify: `backend/apps/loans/policy.py` (`validate_origination`, `_required_by_threshold` y quien lea los umbrales), `backend/apps/loans/late_fees.py:54` (mora fija de la moneda del préstamo)
- Test: `backend/apps/tenants/tests/test_currency_limits.py`, `backend/apps/loans/tests/test_policy_multimoneda.py`

**Interfaces:**
- Produces: `SIMBOLOS_MONEDA = {'DOP': 'RD$', 'USD': 'US$', 'EUR': '€', 'GBP': '£'}`; `CAMPOS_MONTO_POR_MONEDA = ('min_loan_amount', 'max_loan_amount', 'guarantor_required_above', 'collateral_required_above', 'auto_approval_max_amount', 'enhanced_verification_amount', 'late_fee_fixed_amount')`.
- Produces: `Tenant.currency_limits = JSONField(default=dict, blank=True)` con forma `{"USD": {"min_loan_amount": "500.00" | null, …uno por campo de CAMPOS_MONTO_POR_MONEDA}}`; nunca trae la moneda por defecto.
- Produces: `monedas_admitidas(tenant) -> list[str]` (la de por defecto primero; más `supported_currencies` si `allow_multiple_currencies`); `montos_politica(tenant, moneda: str) -> dict[str, Decimal | None]` (para la moneda por defecto lee las columnas de siempre; para otra, `currency_limits[moneda]`; moneda no admitida → `MonedaNoAdmitida`).
- Validación del PATCH (`TenantUpdateSerializer.validate`): códigos fuera de `SIMBOLOS_MONEDA` → 400; montos negativos o mín. > máx. dentro de cada moneda → 400 con la clave `currency_limits`; `late_fee_type == 'fixed'` y una moneda admitida sin `late_fee_fixed_amount` → 400 «Falta el monto de mora en {símbolo}.»; `currency_symbol` se fija con `SIMBOLOS_MONEDA[default_currency]`. Cambiar `default_currency` mueve los montos de las columnas de la moneda vieja a `currency_limits[vieja]` y trae los de la nueva (si había) a las columnas, en la misma transacción. Quitar una moneda de `supported_currencies` no borra su entrada en `currency_limits`.
- `validate_origination`: moneda del préstamo (`principal_amount.currency`) no admitida → 400 `{principal_amount: 'La financiera no presta en {símbolo}.'}`; topes de monto y umbrales de garante/garantía/verificación desde `montos_politica(tenant, moneda)`. Tasa y plazo siguen siendo únicos.
- `late_fees`: con mora fija, el monto sale de `montos_politica(tenant, moneda_del_préstamo)['late_fee_fixed_amount']` en esa moneda.

- [ ] **Step 1: Write the failing tests:**
  - `test_prestamo_en_usd_usa_topes_en_usd` → mín. RD$ 5,000 y US$ 500; préstamo US$ 1,000 pasa; US$ 400 → 400 con el monto en «US$».
  - `test_moneda_no_admitida_400` → préstamo en EUR con sólo DOP/USD → «La financiera no presta en €.»
  - `test_garante_por_moneda` → garante desde US$ 2,000: US$ 2,500 lo exige, RD$ 2,500 no.
  - `test_mora_fija_en_la_moneda_del_prestamo` → cuota vencida de un préstamo en USD genera mora US$ 10 (no RD$ 500).
  - `test_patch_valida_currency_limits` (parametrizado: código «XYZ», mín. > máx., negativo, mora fija sin monto en USD) → 400 con mensaje en español.
  - `test_cambiar_moneda_por_defecto_mueve_montos` → DOP→USD: los montos de DOP quedan en `currency_limits['DOP']`, las columnas traen los de USD, `currency_symbol == 'US$'`.
  - `test_quitar_moneda_conserva_sus_montos` y `test_prestamos_vivos_en_moneda_quitada_no_cambian` (pagar una cuota de un préstamo vivo en USD después de quitar USD funciona).
- [ ] **Step 2: Run** `docker exec cf-f3-nucleo pytest apps/tenants/tests/test_currency_limits.py apps/loans/tests/test_policy_multimoneda.py -q` → FAIL.
- [ ] **Step 3: Implement** `currency.py`, campo + migración, validación y los dos consumidores. Los tests existentes de política (`test_policy_mensual.py`, `test_security_loan_policy.py`) siguen sin cambios: todo préstamo en la moneda por defecto se comporta igual que hoy.
- [ ] **Step 4: Run** con `--create-db` → PASS; `pytest apps/loans apps/tenants -q` → PASS.
- [ ] **Step 5: Commit** `feat(policy): montos de la política por moneda (currency_limits), préstamos validados y con mora fija en su propia moneda, moneda no admitida rechazada`.

### Task 3: Impacto de topes, tipo por defecto y gracia antes del primer pago (backend)

**Files:**
- Create: `backend/apps/loans/services/policy_impact.py`; Create: `backend/apps/loans/views_policy.py`; Modify: `backend/apps/loans/urls.py`
- Modify: `backend/apps/tenants/models.py:577-588` (choices de `default_loan_type`), `backend/apps/loans/amortization.py` (helper de primer pago), `backend/apps/loans/disbursement.py:118`
- Create: `backend/apps/tenants/migrations/0026_default_loan_type_student.py`
- Test: `backend/apps/loans/tests/test_policy_impact.py`, `backend/apps/tenants/tests/test_default_loan_type.py`, `backend/apps/loans/tests/test_primer_pago_gracia.py`

**Interfaces:**
- Consumes: `montos_politica`, `SIMBOLOS_MONEDA` (Task 2).
- Produces: `prestamos_fuera_de_topes(*, moneda, tasa_min, tasa_max, monto_min, monto_max, plazo_min, plazo_max) -> {'tasa': int, 'monto': int, 'plazo': int}` (cada tope `Decimal | int | None`; `None` = sin tope; cuenta préstamos `active`/`defaulted`; tasa y plazo sobre todos, monto sólo sobre los de `moneda`).
- Produces: `GET /api/loans/policy-impact/?currency=DOP&min_interest_rate=&max_interest_rate=&min_loan_amount=&max_loan_amount=&min_loan_term_months=&max_loan_term_months=` (`settings.view`) → `{tasa, monto, plazo}`. `currency` falta → moneda por defecto. Parámetro vacío = sin tope; no numérico o mínimo > máximo → 400 `{campo: 'mensaje'}` en español.
- Produces: `Tenant.default_loan_type` choices `personal, business, mortgage, auto, student` con etiquetas `Personal, Empresarial, Hipotecario, Vehicular, Estudiantil`.
- Produces: `primer_pago_sugerido(desde: date, frecuencia: str, gracia_dias: int) -> date` = la fecha de un período después de `desde` (mensual: +1 mes; trimestral: +3 meses; diaria/semanal/quincenal: +1/7/14 días) + `gracia_dias`. `disbursement.py` usa `loan.first_payment_date or primer_pago_sugerido(loan.disbursement_date, loan.payment_frequency, tenant.default_grace_period_days)`. `default_grace_period_days` valida 0–90 en el serializer («La gracia antes del primer pago va de 0 a 90 días.»).

- [ ] **Step 1: Write the failing tests:**
  - `test_cuenta_prestamos_vivos_por_encima_de_la_tasa_maxima` → 2 activos al 5 % y 1 al 3 % con `max_interest_rate=4.5` → `tasa == 2`; uno `paid_off` al 5 % no cuenta.
  - `test_variable_rd_usa_tasa_mensual_equivalente` → préstamo `variable_rd` quincenal cuya tasa cruda está bajo el tope pero la mensual equivalente lo supera → cuenta.
  - `test_monto_cuenta_solo_la_moneda_pedida` → `currency=USD&max_loan_amount=1000` cuenta el de US$ 2,000 y no el de RD$ 50,000; `plazo` cuenta por debajo y por encima.
  - `test_parametros_invalidos_400` (parametrizado: `max_interest_rate=abc`; `min_interest_rate=5&max_interest_rate=3`; `currency=XYZ`) → 400 con mensaje en español; vacíos → 200 con ceros.
  - `test_impacto_exige_settings_view` → cajero 403.
  - `test_migracion_education_a_student` → tenant con `education` queda `student` (patrón de `apps/tenants/tests/test_policy_migration.py`).
  - `test_primer_pago_sugerido` (parametrizado: mensual 15-ene + 0 → 15-feb; mensual 31-ene + 0 → 28-feb; quincenal + 5 → +19 días).
  - `test_desembolso_sin_primer_pago_usa_gracia` → `default_grace_period_days=10`, mensual, desembolso 1-mar sin `first_payment_date` → primera cuota 11-abr; con `first_payment_date` fijada se respeta.
- [ ] **Step 2: Run** `docker exec cf-f3-nucleo pytest apps/loans/tests/test_policy_impact.py apps/loans/tests/test_primer_pago_gracia.py apps/tenants/tests/test_default_loan_type.py -q` → FAIL.
- [ ] **Step 3: Implement** servicio (tasa filtrada en Python con `monthly_equivalent_rate(loan.interest_rate, loan.interest_type, loan.payment_frequency)` de `apps/loans/policy.py:124`; monto y plazo por ORM), vista, helper, uso en `disbursement.py` y migración (`RunPython` education→student + `AlterField`, reversible).
- [ ] **Step 4: Run** con `--create-db` → PASS; `pytest apps/loans apps/tenants -q` → PASS.
- [ ] **Step 5: Commit** `feat(loans): impacto de los topes sobre préstamos vivos (monto por moneda), gracia antes del primer pago en el desembolso y tipo por defecto «student»`.

### Task 4: e-CF — pista de la key, proveedores ofrecidos y prueba con latencia (backend)

**Files:**
- Modify: `backend/apps/billing/serializers.py:224-295` (`ECFProviderConfigSerializer`), `backend/apps/billing/views.py` (`provider_status`, ~l.475)
- Test: `backend/apps/billing/tests/test_ecf_settings.py`

**Interfaces:**
- Produces en GET/PATCH `config`: `api_key_hint: str | null` (`"nxc_live_••••4f2a"`: prefijo `nxc_live_`/`nxc_test_` + `••••` + últimos 4; `null` sin key o indescifrable); `ecf_provider_choices` sólo `nexconnect`, `direct`, `none` con etiquetas `NexConnect`, `DGII directo`, `Sin facturación`; `ecf_provider` sigue devolviendo el valor real (puede ser `dgmax`/`ef2`).
- PATCH: `ecf_provider` fuera de los tres → 400 «Ese proveedor ya no se ofrece.»; resultado con `dgii_environment == 'ecf'` y key de prueba (la nueva o la guardada) → 400 `{api_key: 'En producción hace falta una key nxc_live_.'}`.
- Produces en `status`: lo de hoy + `latency_ms: int`, `checked_at: ISO str`, `ultimo_ecf: {encf: str, fecha: ISO str} | null` (la `Invoice` más reciente con `encf_number` no vacío, por `created_at`).

- [ ] **Step 1: Write the failing tests** en `test_ecf_settings.py`:
  - `test_config_devuelve_pista_de_la_key` → key `nxc_live_abcd…4f2a` guardada → `api_key_hint == 'nxc_live_••••4f2a'`; la key completa no aparece en la respuesta.
  - `test_solo_tres_proveedores_ofrecidos` y `test_tenant_con_dgmax_se_lee_y_se_puede_cambiar` (GET 200 con `ecf_provider == 'dgmax'`; PATCH a `nexconnect` 200; PATCH a `dgmax` 400).
  - `test_produccion_con_key_de_prueba_400` → PATCH `{dgii_environment: 'ecf'}` con `nxc_test_…` guardada → 400; con `nxc_live_…` → 200.
  - `test_status_trae_latencia_hora_y_ultimo_ecf` → proveedor simulado (`monkeypatch` de `get_ecf_provider`) → `latency_ms` entero ≥ 0, `checked_at`, `ultimo_ecf.encf` de la factura más reciente.
- [ ] **Step 2: Run** `docker exec cf-f3-nucleo pytest apps/billing/tests/test_ecf_settings.py -q` → FAIL.
- [ ] **Step 3: Implement** (latencia con `time.monotonic()` alrededor de `test_connection()`; `Invoice.encf_number`).
- [ ] **Step 4: Run** → PASS; `pytest apps/billing -q` → PASS.
- [ ] **Step 5: Commit** `feat(billing): la configuración e-CF muestra los últimos 4 de la key, ofrece sólo NexConnect/DGII directo/sin facturación, rechaza producción con key de prueba y la prueba de conexión trae latencia y último e-CF`.

### Task 5: Índice `/settings`

**Files:**
- Modify: `frontend/lib/api/tenants.ts` (`tenantsAPI.getSummary(): Promise<SettingsSummary>` + tipo)
- Rewrite: `frontend/app/settings/page.tsx`
- Test: `frontend/app/settings/settings-index.test.tsx`

**Interfaces:**
- Consumes: `GET /api/tenants/settings/summary/` (Task 1).
- Produces: `SettingsSummary` (mismo shape que Task 1) en `lib/api/tenants.ts`; rutas enlazadas: `/settings/loans`, `/settings/ecf`, `/settings/profile`, `/settings/roles`, `/users`, `/settings/security`, `/settings/organization`, `/settings/appearance`, `/settings/channels`.

- [ ] **Step 1: Write the failing tests** (mock de `tenantsAPI.getSummary` y `useCan`):
  - `muestra las tres secciones con el estado vivo` → «2.0–4.5% · mora RD$ 500.00 tras 3 días» (tasa min–max), «NexConnect · producción · conectado» (`has_api_key`), «9 roles · 1 propio», «14 activos de 20», «2FA: 12 de 14 usuarios», «RNC 1-31-24587-3».
  - `sin topes dice «sin tope»` → `tasa_min/max null` → «Tasa sin tope · …»; `mora_tipo 'none'` → «sin mora».
  - `requiere atención lista las alertas con enlace` → «Requiere atención · 2», cada título enlaza a su `href`; sin alertas no se muestra el bloque.
  - `tarjetas sin dato por permiso` → `ecf: null` → la tarjeta de e-CF no se muestra (sin `billing.view`); `roles/equipo/seguridad null` → esas tarjetas no se muestran, «Tu perfil» y «Seguridad» siempre.
  - `error de carga muestra Reintentar`.
- [ ] **Step 2: Run** `npx vitest run app/settings/settings-index.test.tsx` → FAIL.
- [ ] **Step 3: Implement** con `PageHeader` (eyebrow «Administración — {business_name}», título «Configuración», subtítulo del prototipo), `AlertList` y tarjetas `cf-card` en tres grupos (copias de títulos y descripciones del prototipo, sin «invitaciones», «verificado» ni «sesiones/IP»). Equipo: «{activos} activos» + « de {max_users}» si hay tope.
- [ ] **Step 4: Run** → PASS; `npm run typecheck` → limpio.
- [ ] **Step 5: Commit** `feat(settings): índice de configuración con estado vivo y «Requiere atención»`.

### Task 6: Políticas — borrador, barra de guardado y secciones 01–03

**Files:**
- Create: `frontend/app/settings/loans/useBorradorPolitica.ts`
- Create: `frontend/app/settings/loans/secciones/{ValoresPorDefecto,Limites,Mora}.tsx`
- Rewrite: `frontend/app/settings/loans/page.tsx` (layout con nav lateral de 7 secciones + scroll-spy, rail a la derecha; por ahora secciones 04–07 = el contenido viejo movido tal cual a `secciones/Viejo.tsx`, lo reemplaza Task 7)
- Test: `frontend/app/settings/loans/borrador.test.ts`, Modify: `frontend/tests/unit/settings-loans-page.test.tsx`

**Interfaces:**
- Produces: `useBorradorPolitica(): { original: Politica | null, borrador: Politica | null, set<K extends keyof Politica>(k: K, v: Politica[K]): void, cambios: CampoCambiado[], antes(k: keyof Politica): string | null, guardar(): Promise<void>, descartar(): void, guardando: boolean, error: unknown, soloLectura: boolean }` donde `Politica` = subconjunto de `TenantSettings` que editan las 7 secciones y `CampoCambiado = { campo: keyof Politica, etiqueta: string }`.
- Produces: `ETIQUETAS: Record<keyof Politica, string>` (minúsculas: «tasa por defecto», «tasa máxima», «días de gracia», «monto de mora», …) y `iguales(a, b): boolean` (compara números como decimales: «2.5» = «2.50»; vacío = `null`).
- `guardar()` manda un PATCH sólo con los campos cambiados a `tenantsAPI.updateSettings`; un 400 deja el borrador y marca los errores por campo (`Field error`).
- Secciones (copias exactas del prototipo): 01 «Valores por defecto» (tipo, frecuencia, plazo «meses», tasa «% mensual»; moneda y gracia antes del primer pago las agrega Task 9); 02 «Límites» (Monto {símbolo de la moneda por defecto} a {símbolo}, Plazo a meses, Tasa a % mensual, «Préstamos activos por cliente»; vacío = «sin tope»); 03 «Mora» (nota «Se cobra primero, antes que el interés y el capital de cada cuota.»; Tipo de cargo: «Monto fijo por cuota vencida» / «Porcentaje de la cuota vencida» / «Sin mora»; Monto en la moneda por defecto o %; «Días de gracia» con «la mora empieza el día siguiente»; «Se aplica»: `one_time` «Una vez por cuota vencida», `monthly` «Cada mes de atraso», `daily` «Cada día de atraso»).
- Bajo un campo cambiado: `Antes: {valor original}` (p. ej. «Antes: 5»).

- [ ] **Step 1: Write the failing tests** en `borrador.test.ts` (hook con `renderHook` y API mockeada):
  - `no cuenta como cambio el mismo valor con otro formato` → «2.5» sobre «2.50» → `cambios` vacío.
  - `vaciar un tope es un cambio a null y guarda null` → PATCH `{max_interest_rate: null}`.
  - `descartar vuelve a lo cargado` y `guardar manda sólo lo cambiado`.
  - `400 conserva el borrador y expone el error por campo`.
  Y en `settings-loans-page.test.tsx`: `la barra dice «2 cambios sin guardar · tasa máxima y días de gracia»`, `muestra «Antes: 5» bajo días de gracia`, `sin settings.edit no hay barra y los campos están deshabilitados`, `no rellena con valores de EE. UU.: min_loan_amount null se ve vacío`, `los montos llevan el símbolo de la moneda por defecto` (con `default_currency: 'USD'` se ve «US$», nunca «RD$» fijo). Conservar los tests existentes de topes null y reparto.
- [ ] **Step 2: Run** `npx vitest run app/settings/loans tests/unit/settings-loans-page.test.tsx` → FAIL.
- [ ] **Step 3: Implement** el hook (TanStack Query sobre `tenantsAPI.getSettings`, invalidando también `['settings-summary']` al guardar), las tres secciones en `cf-sec` numeradas «01», «02», «03» y la barra `cf-save-bar`.
- [ ] **Step 4: Run** → PASS; typecheck limpio.
- [ ] **Step 5: Commit** `feat(settings): políticas de préstamo con borrador, «Antes:», barra de guardado y secciones valores por defecto, límites y mora`.

### Task 7: Políticas — secciones 04–07

**Files:**
- Create: `frontend/app/settings/loans/secciones/{Requisitos,Aprobacion,Pagos,Recordatorios}.tsx`
- Move: los bloques ya en DS «Saldo anticipado» y «Cómo se aplican los pagos» de la página vieja a `secciones/Pagos.tsx`; Delete: `secciones/Viejo.tsx`
- Test: Modify `frontend/tests/unit/settings-loans-page.test.tsx`

**Interfaces:**
- Consumes: `useBorradorPolitica` (Task 6): cada sección recibe `{ borrador, set, antes, soloLectura, errores }`.
- Campos: 04 «Requisitos» (Garante obligatorio desde {símbolo} → `require_guarantor` + `guarantor_required_above`; Garantía obligatoria desde {símbolo} → `require_collateral_default` + `collateral_required_above`; Score mínimo → `require_credit_score` + `minimum_credit_score`; Documentos «Cédula siempre. Los demás, según marques.» → `require_proof_of_income`, `require_proof_of_address`, `require_bank_statement`, `require_employment_letter`). 05 «Aprobación y desembolso» (`enable_auto_approval` con texto vivo «Hasta {símbolo} {auto_approval_max_amount} con score de {credit_score_for_auto_approval} o más.»; «Verificación adicional desde» → `enhanced_verification_amount`; `require_disbursement_approval` «El desembolso necesita aprobación aparte»; `allow_partial_disbursement` «Permitir desembolso parcial»). 06 «Pagos» (Métodos: Efectivo/Transferencia/Cheque/Pago móvil/Tarjeta → `enable_cash_payments`, `enable_bank_transfer_payments`, `enable_check_payments`, `enable_mobile_payments`, `enable_card_payments`; Saldo anticipado; Reparto; «Revertir un pago · Siempre con el código del dueño o de un administrador. · Fijo»). 07 «Recordatorios» (WhatsApp/SMS/Correo → `enable_whatsapp_reminders`, `enable_sms_reminders`, `enable_email_reminders`; «Días antes del vencimiento» → `reminder_days_before`).
- Un umbral vacío con su bandera activa = «siempre» (es lo que hace `_required_by_threshold`); el texto bajo el campo lo dice: «Vacío: siempre».

- [ ] **Step 1: Write the failing tests:** `desmarcar todos los métodos de pago avisa «Debe quedar al menos un método»` y no deja guardar; `auto-aprobación muestra el texto vivo con monto y score`; `cambiar el reparto entra en la barra como «reparto de pagos»`; `secciones 04–07 en sólo lectura sin settings.edit`; tests existentes de reparto y saldo anticipado siguen verdes.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** las cuatro secciones y borra lo viejo (la página ya no importa `Card*`).
- [ ] **Step 4: Run** → PASS; typecheck limpio; `wc -l app/settings/loans/page.tsx` < 250.
- [ ] **Step 5: Commit** `feat(settings): políticas — requisitos, aprobación y desembolso, pagos (con saldo anticipado y reparto) y recordatorios en el diseño nuevo`.

### Task 8: Políticas — rail «Así queda un préstamo típico» e impacto

**Files:**
- Create: `frontend/app/settings/loans/RailTipico.tsx`
- Modify: `frontend/lib/api/loans.ts` (`loansAPI.policyImpact(params): Promise<{tasa: number, monto: number, plazo: number}>`)
- Test: `frontend/app/settings/loans/rail.test.tsx`

**Interfaces:**
- Consumes: `useBorradorPolitica` (Task 6); `loansAPI.calculateLoan(SimulationBody)` (`/api/loans/calculate/`, método `french`); `GET /api/loans/policy-impact/` (Task 3).
- Copias: título «Así queda un préstamo típico»; línea «{símbolo} {monto} · {plazo} meses · {tasa}% mensual»; «Cuota» con 2 decimales; «Garante» «Hace falta» / «No hace falta»; «Si la cuota vence el 15 {mes} → mora desde {día mes}» y, si la gracia cambió, «Antes del cambio · desde {día mes}»; impacto: «Bajar la tasa máxima a {x}% no toca los {n} préstamos vivos que tienen más.» (análogos para monto: «…que pasan de {símbolo} {x}», plazo: «…de más de {x} meses»; con 0 no se muestra; subir un tope no muestra nada).
- Monto del ejemplo: 75,000 en la moneda por defecto (DOP; para USD/EUR/GBP, 5,000) acotado a [min, max] del borrador; todos los montos del rail con el símbolo de esa moneda. El impacto pide `currency=<moneda por defecto>`; el rail de las otras monedas no se muestra (una sola tarjeta).

- [ ] **Step 1: Write the failing tests:** `calcula la cuota con el borrador` (mock de `calculateLoan` recibe `interest_rate` del borrador y `term` por defecto); `garante hace falta si el monto supera el umbral`; `mora desde 19 con gracia 3 y «Antes del cambio · desde 21» con gracia original 5`; `bajar la tasa máxima muestra el conteo del backend y no se muestra con 0`; `las llamadas se piden con debounce de 400 ms` (fake timers).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** (TanStack Query con clave del borrador debounced; en móvil el rail va al final de la página).
- [ ] **Step 4: Run** → PASS; typecheck limpio.
- [ ] **Step 5: Commit** `feat(settings): rail con el préstamo típico según el borrador e impacto real de los topes en préstamos vivos`.

### Task 9: Políticas — monedas y gracia antes del primer pago

**Files:**
- Create: `frontend/app/settings/loans/secciones/Monedas.tsx`, `frontend/app/settings/loans/MonedaSeg.tsx`
- Modify: `frontend/app/settings/loans/useBorradorPolitica.ts` (`currency_limits`, `default_currency`, `allow_multiple_currencies`, `supported_currencies`, `default_grace_period_days` en `Politica` y `ETIQUETAS`), `secciones/{ValoresPorDefecto,Limites,Mora,Requisitos,Aprobacion}.tsx` (montos de la moneda elegida en `MonedaSeg`)
- Modify: `frontend/lib/utils/currency.ts` (`simboloMoneda(code: string): string`), `frontend/app/loans/new/schema.ts:304` (`firstPaymentDate(disbursement, f, payday, graciaDias = 0)`) y quien lo llama (lee `default_grace_period_days` de la política)
- Test: `frontend/app/settings/loans/monedas.test.tsx`, Modify: `frontend/app/loans/new/loan-new.test.tsx`

**Interfaces:**
- Consumes: `currency_limits`, `SIMBOLOS_MONEDA` y reglas del PATCH (Task 2); `default_grace_period_days` (Task 3).
- 01 «Valores por defecto» suma: «Moneda por defecto» (`cf-select` DOP/USD/EUR/GBP con «Peso dominicano (RD$)», «Dólar estadounidense (US$)», «Euro (€)», «Libra esterlina (£)»); «Permitir préstamos en otras monedas» + casillas de las demás; «Gracia antes del primer pago» (días, 0–90, nota «Días que se suman a la fecha del primer pago. No es la gracia de la mora.»).
- `MonedaSeg`: segmentado con las monedas admitidas (la de por defecto primero), visible sólo si hay más de una; arriba de 02, 03 (sólo con mora fija), 04 y 05. Con otra moneda, los campos de monto leen/escriben `borrador.currency_limits[moneda][campo]`; las etiquetas de la barra llevan la moneda: «monto máximo (US$)».
- Cambiar la moneda por defecto con préstamos vivos en la vieja pide `useConfirm`: «Los montos de {vieja} se guardan aparte y los préstamos que ya existen no cambian. ¿Cambiar la moneda por defecto a {nueva}?».
- El 400 «Falta el monto de mora en {símbolo}.» se muestra en 03 con `MonedaSeg` puesto en esa moneda.

- [ ] **Step 1: Write the failing tests** en `monedas.test.tsx`: `con una sola moneda no hay segmentado`; `al admitir US$ aparece el segmentado y el monto máximo en US$ escribe currency_limits.USD.max_loan_amount` (PATCH con `currency_limits` completo); `la barra dice «monto máximo (US$)»`; `cambiar la moneda por defecto pide confirmación`; `el error de mora sin monto en US$ cambia el segmentado a US$`; `gracia antes del primer pago fuera de 0–90 avisa`. En `loan-new.test.tsx`: `firstPaymentDate suma la gracia` (mensual 15-ene, gracia 10 → 25-feb) y `el formulario sugiere el primer pago con la gracia de la política`.
- [ ] **Step 2: Run** `npx vitest run app/settings/loans app/loans/new` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; typecheck limpio.
- [ ] **Step 5: Commit** `feat(settings): políticas multimoneda (moneda por defecto, otras monedas y montos por moneda) y gracia antes del primer pago, también en el préstamo nuevo`.

### Task 10: `/settings/ecf`

**Files:**
- Rewrite: `frontend/app/settings/ecf/page.tsx`
- Modify: `frontend/types/billing.ts` (`ECFProviderConfig.api_key_hint`, `ECFProviderStatus.latency_ms/checked_at/ultimo_ecf`)
- Test: `frontend/app/settings/ecf/ecf-page.test.tsx`

**Interfaces:**
- Consumes: `billingAPI.getProviderConfig/updateProviderConfig/testProviderConnection` (`lib/api/billing.ts:179-189`) con los campos de Task 4.
- Copias exactas del prototipo: encabezado «Configuración — comprobantes fiscales electrónicos» / «Facturación electrónica» / «Elige cómo se emiten tus comprobantes electrónicos ante la DGII.»; 01 «Proveedor» (tres tarjetas radio con sus textos; DGII directo enlaza «Certificados» `/billing/certificates` y «Secuencias» `/billing/sequences`); 02 «Ambiente DGII» segmentado «Pruebas · testecf», «Certificación · certecf», «Producción · ecf» y aviso de producción; 03 «API key de NexConnect» (sólo con NexConnect: «Guardada» + pista, «Reemplazar», «Quitar» con `useConfirm`; sin key, input con validación `^nxc_(test|live)_`); «Probar conexión» → «Probar ahora» y resultado (Conectado/Sin conexión/No configurado, Ambiente, Respuesta «{ms} ms», Probado «hoy HH:MM», Último e-CF); pie «Cambiar de proveedor o de ambiente, y guardar o quitar la key, queda en la bitácora.». Botón «Guardar» en el encabezado (con `billing.config`; sin él, sólo lectura).

- [ ] **Step 1: Write the failing tests:** `muestra la pista de la key y no el input`; `elegir producción con key de prueba avisa antes de guardar` (texto del aviso) y el 400 del servidor se muestra en el campo; `proveedor dgmax muestra el aviso y ninguna tarjeta marcada`; `probar ahora muestra latencia, hora y último e-CF`; `sin billing.config no hay Guardar y todo está deshabilitado`; `quitar la key pide confirmación`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; typecheck limpio.
- [ ] **Step 5: Commit** `feat(settings): facturación electrónica en el diseño nuevo (tres proveedores, ambiente, key con pista y prueba de conexión con latencia y último e-CF)`.

### Task 11: Mi perfil y Seguridad

**Files:**
- Create: `frontend/app/settings/profile/page.tsx`, `frontend/app/settings/security/page.tsx`, `frontend/app/settings/security/DosPasos.tsx`
- Modify: `frontend/components/layout/UserMenu.tsx` (entradas «Mi perfil» → `/settings/profile`, «Seguridad» → `/settings/security`)
- Test: `frontend/app/settings/profile/profile-page.test.tsx`, `frontend/app/settings/security/security-page.test.tsx`

**Interfaces:**
- Consumes: `authAPI.updateProfile`, `authAPI.changePassword` y las llamadas de 2FA (setup/verify/disable/backup-codes) que hoy usa `app/settings/general/page.tsx:847-1420` (mover la lógica, no reescribirla); `usersAPI.getTeamMembers({is_active: true, page_size: 100})` para la lista de 2FA del equipo (con `team.view`); `tenant.require_2fa` del contexto (si no viene, agregarlo a `TenantBrandingSerializer` y `TenantSerializer` como sólo lectura, con su test backend en `apps/tenants/tests/test_settings_read.py`).
- Perfil: 01 «Tus datos» (foto, nombre, teléfono, cargo, departamento, biografía; el correo se ve, no se edita) con barra de guardado. Seguridad: 01 «Contraseña» (actual, nueva, confirmar; reglas de F1: «8 o más caracteres», «no sólo números»), 02 «Verificación en dos pasos» (activar con QR + código, códigos de respaldo, desactivar con contraseña + código), 03 «2FA en el equipo» (sólo `team.view`: «{n} de {m} usuarios», lista de quienes no la tienen con enlace a `/users/{id}`, estado de `require_2fa`).

- [ ] **Step 1: Write the failing tests:** perfil guarda sólo lo cambiado y el correo no es editable; seguridad: contraseña nueva ≠ confirmación avisa sin llamar a la API; 2FA activa muestra «Desactivar» y pide código; con `team.view` sale «2FA en el equipo: 12 de 14» y los nombres sin 2FA; sin `team.view` no sale; el menú de usuario tiene «Mi perfil» y «Seguridad».
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; typecheck limpio.
- [ ] **Step 5: Commit** `feat(settings): mi perfil y seguridad (contraseña, 2FA y 2FA del equipo) como páginas propias, enlazadas desde el menú de usuario`.

### Task 12: Organización, Apariencia, Canales y fin de `/settings/general`

**Files:**
- Create: `frontend/app/settings/organization/page.tsx`, `frontend/app/settings/appearance/page.tsx`, `frontend/app/settings/channels/page.tsx`
- Create: `frontend/app/settings/useBorradorFinanciera.ts` (generaliza el hook de Task 6 para cualquier subconjunto de `TenantSettings`; Task 6 lo reusa si el ajuste es directo, si no se deja como está)
- Rewrite: `frontend/app/settings/general/page.tsx` → redirección por hash (tabla en Decisión 1)
- Move/Modify: `frontend/tests/unit/settings-general-readonly.test.tsx` → `frontend/app/settings/organization/organization-readonly.test.tsx`
- Test: `frontend/app/settings/channels/channels-page.test.tsx`, `frontend/app/settings/general/redirect.test.tsx`

**Interfaces:**
- Consumes: `tenantsAPI.getSettings/updateSettings/uploadLogo/removeLogo`.
- Organización: 01 «Datos de la financiera» (razón social `business_name`, RNC `tax_id`, correo, teléfono), 02 «Dirección» (dirección, ciudad, provincia, país, código postal), 03 «Logo» (subir/quitar; «SVG o PNG de 512 px o más, fondo transparente»), 04 «Zona horaria» (`timezone`, por defecto America/Santo_Domingo), 05 «Suscripción» sólo lectura (plan, usuarios máximos). Moneda: texto fijo «Peso dominicano (RD$)».
- Apariencia: 01 «Color de la financiera» (`primary_color` con muestras + hex validado `^#[0-9A-Fa-f]{6}$`, vista previa de botón y barra lateral con ese color).
- Canales: 01 «WhatsApp Business» (`whatsapp_phone_id`, `whatsapp_business_account_id`, token y verify token como «Guardado · Reemplazar» con `has_*`), 02 «Correo» (SMTP/IMAP con la «Configuración rápida» actual; contraseñas como «Guardada · Reemplazar»), 03 «Recordatorios a clientes» → enlace a `/settings/loans#recordatorios` (no duplica campos).
- Los secretos sólo se mandan si se escribieron; un secreto vacío no borra el guardado.

- [ ] **Step 1: Write the failing tests:** organización sin `settings.edit` en sólo lectura (portar el test viejo); el RNC y la razón social guardan con PATCH parcial; canales no manda `whatsapp_token` si no se tocó y muestra «Guardado»; apariencia rechaza «#12345» sin llamar a la API; `/settings/general#business` redirige a `/settings/organization` y sin hash a `/settings`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** y borra el cuerpo viejo de general (2230 líneas).
- [ ] **Step 4: Run** `npx vitest run app/settings tests/unit` → PASS; typecheck limpio; `rg -n "settings/general" frontend/app frontend/components` sólo encuentra la redirección.
- [ ] **Step 5: Commit** `feat(settings): organización, apariencia y canales en páginas propias con el diseño nuevo; /settings/general redirige`.

### Task 13: E2E, rutas y verificación final

**Files:**
- Create: `frontend/tests/e2e/configuracion.spec.ts`
- Modify (si hace falta): `frontend/tests/e2e/rutas.spec.ts` (las rutas nuevas entran solas por `app/**/page.tsx`; sólo comprobar)

- [ ] **Step 1: Write** `configuracion.spec.ts` (proyecto `sesion`, dueño del demo): índice muestra las tres secciones; políticas: cambiar «Días de gracia» → barra «1 cambio sin guardar · días de gracia» → Guardar → recargar conserva el valor y el índice lo refleja («tras N días»); devolver el valor original al final. e-CF: «Probar ahora» muestra un resultado (Conectado o Sin conexión, sin 500). Menú de usuario → «Mi perfil» abre `/settings/profile`.
- [ ] **Step 2: Run** `cd frontend && npx playwright test configuracion rutas --project=chromium --project=mobile` contra :3102 → PASS.
- [ ] **Step 3: Run** suites completas: `docker exec cf-f3-nucleo pytest -q`, `npx vitest run`, `npm run typecheck` → todo verde; anotar conteos.
- [ ] **Step 4: Revisar a ojo** claro y oscuro a 1440 y 375 px: índice, políticas (con barra y rail), e-CF, organización, seguridad.
- [ ] **Step 5: Commit** `test(e2e): configuración — política guardada se refleja en el índice, prueba e-CF y perfil desde el menú`.
