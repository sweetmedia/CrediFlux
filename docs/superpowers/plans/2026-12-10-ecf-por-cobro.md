# e-CF automático por cobro — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada cobro de préstamo completado genera solo su e-CF por interés y mora (nunca capital), emitido por NexConnect detrás del cobro, con reverso, reintentos, conciliación y pantallas.

**Architecture:** El `Invoice` de `apps.billing` hace de cola: se crea en estado `queued` dentro de la misma transacción que completa el cobro, con `next_attempt_at` ya calculado según el modo del tenant (ahora, o la próxima hora de cierre). Una tarea Celery y un barrido cada 5 minutos envían lo vencido con el proveedor NexConnect existente; el reverso cancela el pendiente o encola una E34.

**Tech Stack:** Django + DRF, django-tenants, Celery + django-celery-beat, djmoney, pytest contra Postgres; Vite + React 19 + TanStack Query, vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-ecf-por-cobro-design.md` (leerla entera antes de empezar; este plan no repite sus razones).

## Global Constraints

- La rama de trabajo sale de `feat/f3-ui` (worktree `/Users/JuanPerez/Documents/Django Projects/CrediFlux-v2-f3-ui`), no de `master`. Copiar a esa rama la spec, este plan y `2026-12-10-ecf-por-cobro-visual.html`.
- Toda ruta de este plan es relativa a la raíz del repo en esa rama.
- Multi-tenant por esquema: toda tarea Celery recibe `schema_name` y trabaja dentro de `schema_context` + `use_tenant_timezone` (patrón de `backend/apps/loans/tasks.py`).
- `apps.billing` está en `SHARED_APPS` y `TENANT_APPS`: las migraciones deben correr en `public`.
- Orden de bloqueos: préstamo → pago → factura. Nunca al revés.
- Dinero con `djmoney`/`Decimal`. Nunca `float`.
- Un e-CF nunca incluye capital ni montos condonados.
- El cobro y el reverso nunca fallan ni esperan por lo fiscal: ninguna llamada de red dentro de sus transacciones.
- Las pruebas nunca llaman a NexConnect ni a la DGII: `NexConnectClient` simulado, como en `backend/apps/billing/tests/test_nexconnect*.py`.
- Producto en español (nombres, textos, mensajes de commit). Pantallas con clases `cf-*` del DS; toda tabla se ordena por cabecera.
- Commits: `feat(billing): …` / `feat(loans): …` en español, terminados con `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. No hacer push ni desplegar.
- Backend: `docker compose exec backend pytest <ruta> -v` (`--create-db` tras una migración). Frontend: `cd frontend && npm test -- <archivo>` y `npm run typecheck`.

## Review Focus

1. **El worker muere después de que NexConnect emitió y antes de guardar.** El reintento envía el mismo cuerpo con la misma clave y recibe el mismo documento: un solo e-NCF, `issue_date` sin cambiar. (Task 4)
2. **Cierre del día con la hora ya pasada o cerca de medianoche, en la zona del tenant.** Un cobro a las 23:30 con cierre 23:00 sale al cierre del día siguiente, no nunca ni de inmediato. (Task 3)
3. **Clave borrada, proveedor cambiado o emisión apagada con comprobantes en cola.** Siguen `queued` con `last_error`, el barrido no revienta y sigue con los demás tenants. (Task 4)
4. **Cliente sin cédula o con pasaporte sobre RD$250,000.** El cobro se completa, el comprobante queda `rejected` con motivo legible y se puede reemitir tras corregir el cliente. (Task 6)
5. **Cobro fechado antes de la activación pero completado después (y al revés).** Manda el momento en que pasa a `completed`, comparado con `ecf_auto_desde`. (Task 3)

---

### Task 0: Prueba en TesteCF (etapa 0 de la spec)

No es código de producto. Bloquea las Tasks 4–6 solo si un resultado contradice la spec.

**Files:**
- Create: `backend/apps/billing/management/commands/ecf_probe.py`
- Modify: `docs/superpowers/specs/2026-12-10-ecf-por-cobro-design.md` (sección nueva «Resultados de la etapa 0»)

- [ ] **Step 1:** Pedir a Juan la clave `nxc_` de pruebas de una cuenta demo de NexConnect con NexFacturas activo (herramienta `request_secret`, nunca por chat) y configurarla en un tenant local con `dgii_environment='testecf'`.
- [ ] **Step 2:** Escribir `ecf_probe`, un comando que con `--schema <tenant>` crea facturas manuales y las emite con `NexConnectProvider(tenant).submit_invoice`, e imprime estado final, e-NCF y motivo de rechazo. Casos, uno por subcomando `--caso`:
  - `e32-exento`: E32, dos líneas exentas (interés 1,200 + mora 300), comprador con cédula.
  - `e32-sin-id`: igual, sin identificación del comprador.
  - `e32-grande`: E32 exento por RD$260,000 con cédula.
  - `e31`: E31 exento a un RNC válido.
  - `e34-total`: anular el `e32-exento` aceptado con `cancel_invoice`.
  - `fecha-atrasada`: E32 con `issue_date` de hace 3 días.
  - `reintento-identico`: enviar dos veces el mismo `Invoice` (misma clave, mismo cuerpo) y confirmar un solo e-NCF.
- [ ] **Step 3:** Correr cada caso; esperar la respuesta final (webhook o `query_status`).
- [ ] **Step 4:** En la cuenta demo de NexFacturas, mirar el `e32-exento`: aparece en la lista, cómo figura en CxC (¿con saldo?), y si creó o reutilizó el cliente.
- [ ] **Step 5:** Escribir en la spec una tabla caso → resultado → consecuencia. Si la DGII rechaza `fecha-atrasada`, la regla de la spec §5.3 cambia a «fecha del día de cada intento con clave de idempotencia nueva por día»: detenerse y avisar a Juan antes de seguir con la Task 4.
- [ ] **Step 6:** Commit (`chore(billing): comando ecf_probe y resultados de la prueba en TesteCF`).

---

### Task 1: Ajustes de emisión automática en el tenant

**Files:**
- Modify: `backend/apps/tenants/models.py` (junto a `ecf_provider`, ~línea 230)
- Create: migración de `tenants`
- Modify: `backend/apps/billing/serializers.py` y `backend/apps/billing/views.py` (`ECFProviderViewSet.config`, ~línea 453)
- Modify: `backend/apps/billing/services/nexconnect/provider.py` (`test_connection`, línea 322)
- Test: `backend/apps/billing/tests/test_ecf_auto_settings.py`

**Interfaces:**
- Produces: campos de `Tenant`
  - `ecf_auto_emision: BooleanField(default=False)`
  - `ecf_modo_emision: CharField(choices=[('inmediato','Al momento'),('cierre_dia','Al cierre del día')], default='inmediato')`
  - `ecf_hora_cierre: TimeField(default=time(23, 0))`
  - `ecf_auto_desde: DateTimeField(null=True, blank=True)`
- Produces: `test_connection()` añade `'emitter_rnc': str | None` (solo dígitos) cuando NexConnect lo devuelve.
- Produces: el endpoint `config` (GET/PATCH) lee y escribe `ecf_auto_emision`, `ecf_modo_emision`, `ecf_hora_cierre`; `ecf_auto_desde` es de solo lectura.

- [ ] **Step 1: Pruebas que fallan** (pytest con `tenant_schema`, `auth_client`; `NexConnectClient.me` simulado):

```python
def test_activar_fija_ecf_auto_desde(...):      # PATCH ecf_auto_emision=True → 200, ecf_auto_desde ≈ now
def test_reactivar_mueve_ecf_auto_desde(...):   # apagar y encender → ecf_auto_desde nuevo, mayor que el anterior
def test_no_activa_sin_nexconnect(...):         # ecf_provider != 'nexconnect' → 400 en 'ecf_auto_emision'
def test_no_activa_sin_clave(...):              # sin ecf_provider_api_key → 400
def test_no_activa_sin_rnc_del_tenant(...):     # tax_id vacío → 400
def test_no_activa_si_rnc_no_coincide(...):     # me() devuelve rnc '101000001', tenant '131000002' → 400 con ambos RNC en el mensaje
def test_activa_si_nexconnect_no_devuelve_rnc(...):  # me() sin rnc → 200
def test_hora_cierre_invalida(...):             # '25:00' → 400
```

- [ ] **Step 2:** Correr; deben fallar por campos inexistentes.
- [ ] **Step 3:** Añadir campos y migración. En el serializer de `config`, validar la activación en `validate()`; fijar `ecf_auto_desde = timezone.now()` cada vez que `ecf_auto_emision` pasa de `False` a `True`. Para el RNC, mirar qué devuelve `/v1/me` en `/Users/JuanPerez/Documents/Django Projects/nexconnect/api` (serializer de esa vista) y leer el RNC del emisor de la clave; comparar solo dígitos.
- [ ] **Step 4:** Correr con `--create-db`; deben pasar. Correr también `apps/billing/tests/test_ecf_settings.py`.
- [ ] **Step 5:** Commit.

---

### Task 2: `Invoice` como cola

**Files:**
- Modify: `backend/apps/billing/constants.py` (`INVOICE_STATUS_CHOICES`)
- Modify: `backend/apps/billing/models.py` (`Invoice`, línea 147)
- Modify: `backend/apps/billing/services/ecf_provider.py` (`EMITTABLE_STATUSES`, línea 39)
- Create: `backend/apps/billing/migrations/0006_invoice_cola.py`
- Test: `backend/apps/billing/tests/test_invoice_cola.py`

**Interfaces:**
- Produces: estado `('queued', 'Por emitir')`, insertado después de `draft`.
- Produces: campos de `Invoice`
  - `origin: CharField(choices=[('manual','Manual'),('cobro','Cobro'),('reverso','Reverso de cobro')], default='manual', db_index=True)`
  - `emit_attempts: PositiveSmallIntegerField(default=0)`
  - `next_attempt_at: DateTimeField(null=True, blank=True, db_index=True)`
  - `last_error: TextField(blank=True, default='')`
- Produces: `UniqueConstraint(fields=['payment'], condition=Q(origin='cobro') & ~Q(status='cancelled'), name='billing_un_comprobante_vivo_por_cobro')`
- Produces: `EMITTABLE_STATUSES = {'draft', 'generated', 'queued'}`

- [ ] **Step 1: Pruebas que fallan:**

```python
def test_origen_por_defecto_es_manual(...)
def test_dos_comprobantes_vivos_del_mismo_cobro_violan_restriccion(...):  # IntegrityError
def test_cancelado_no_bloquea_uno_nuevo(...):    # primero cancelled, segundo se crea
def test_manuales_del_mismo_pago_no_chocan(...): # dos origin='manual' con el mismo payment → ok
```

Para crear préstamo y pago, reutilizar las fixtures de `backend/apps/loans/tests/conftest.py` desde un `backend/apps/billing/tests/conftest.py` nuevo que las importe.

- [ ] **Step 2–4:** Fallar, implementar, pasar (`--create-db`). Añadir `origin` a `InvoiceSerializer` (solo lectura) y a `filterset_fields` de `InvoiceViewSet`.
- [ ] **Step 5:** Commit.

---

### Task 3: Encolar el comprobante al completarse el cobro

**Files:**
- Create: `backend/apps/billing/services/cobro_ecf.py`
- Modify: `backend/apps/loans/serializers.py` (~línea 709, dentro de `if payment.status == 'completed':`)
- Modify: `backend/apps/loans/views.py` (`confirm`, tras `record_payment_inflow`, ~línea 1828)
- Modify: `backend/apps/billing/tasks.py` (borrar `generate_payment_invoice`, líneas 97–154)
- Modify: `backend/apps/billing/services/nexconnect/mapping.py` (`build_invoice_payload`, `metadata`, línea 130)
- Test: `backend/apps/billing/tests/test_cobro_ecf.py`

**Interfaces:**
- Consumes: campos de las Tasks 1 y 2.
- Produces, en `cobro_ecf.py`:

```python
@dataclass(frozen=True)
class Concepto:
    codigo: str          # 'interes' | 'mora'
    campo: str           # atributo en PaymentAllocation y LoanPayment
    descripcion: str     # plantilla con {numero}
    itbis_rate: str      # '0' = exento
    fundamento: str

CONCEPTOS: tuple[Concepto, ...] = (
    Concepto('interes', 'interest_paid', 'Intereses préstamo {numero}', '0', 'DGII CA4504 / CA3311'),
    Concepto('mora', 'late_fee_paid', 'Mora préstamo {numero}', '0', 'DGII, hilo «capital, interés y mora»'),
)

FORMA_PAGO = {'cash': '01', 'check': '02', 'bank_transfer': '02', 'card': '03', 'mobile_payment': '08'}

def montos_facturables(payment) -> dict[str, Decimal]: ...
    # Σ por concepto sobre payment.allocations; si el pago no tiene líneas, los totales del LoanPayment.
def tipo_ecf(customer) -> str: ...            # '31' si customer.id_type == 'rnc', si no '32'
def proximo_envio(tenant, ahora: datetime) -> datetime: ...
    # 'inmediato' → ahora. 'cierre_dia' → próxima ocurrencia de ecf_hora_cierre en tenant.timezone, estrictamente > ahora.
def encolar_comprobante_de_cobro(payment, tenant=None) -> Invoice | None: ...
```

- Reglas de `encolar_comprobante_de_cobro` (devuelve `None` sin crear nada si cualquiera falla): `tenant.ecf_auto_emision`; `timezone.now() >= tenant.ecf_auto_desde`; `payment.status == 'completed'`; moneda del pago `DOP`; al menos un monto > 0. Si ya existe un comprobante vivo de ese cobro, devuelve ese (idempotente). Crea el `Invoice` con `origin='cobro'`, `status='queued'`, `loan`, `payment`, `customer`, `ecf_type`, `issue_date` = hoy en la zona del tenant, `payment_method` de `FORMA_PAGO`, emisor desde el tenant (como `billing/views.py:202`), comprador desde el cliente, una `InvoiceItem` por concepto con monto > 0 (cantidad 1), `next_attempt_at = proximo_envio(...)`, y recalcula totales con el método existente del modelo. No agenda ninguna tarea todavía: el disparo inmediato lo añade la Task 4.
- `metadata` en `build_invoice_payload` pasa a `{'crediflux_invoice_id', 'origen': 'crediflux', 'prestamo': <número>, 'recibo': <payment_number>}`; las dos últimas solo si la factura tiene préstamo y pago.

- [ ] **Step 1: Pruebas que fallan** (emisión activa salvo que se diga):

```python
def test_cobro_mixto_factura_solo_interes_y_mora(...):
    # reparto capital 4000 / interés 1200 / mora 300 → Invoice queued, origin 'cobro',
    # 2 líneas ('Intereses préstamo …' 1200.00, 'Mora préstamo …' 300.00), itbis_rate '0',
    # total 1500.00, total_itbis 0.00
def test_abono_solo_a_capital_no_crea_comprobante(...)
def test_solo_mora_una_linea(...)
def test_prestamo_sin_cronograma_usa_totales_del_pago(...)
def test_lo_condonado_no_se_factura(...):         # allocation con interest_waived > 0 → no suma
def test_cliente_con_rnc_es_e31_y_demas_e32(...)
def test_emision_apagada_no_crea(...)
def test_pago_en_usd_no_crea(...)
def test_llamar_dos_veces_devuelve_el_mismo(...)  # Invoice.objects.count() == 1
def test_completado_antes_de_ecf_auto_desde_no_crea(...)            # Review Focus 5
def test_fechado_ayer_pero_completado_tras_activar_si_crea(...)     # Review Focus 5
def test_proximo_envio_inmediato_es_ahora(...)
def test_proximo_envio_cierre_hoy_si_no_ha_pasado(...)   # 15:00 local, cierre 23:00 → hoy 23:00 local
def test_proximo_envio_cierre_manana_si_ya_paso(...)     # 23:30 local → mañana 23:00 local  (Review Focus 2)
def test_proximo_envio_respeta_zona_del_tenant(...)      # tenant America/New_York, afirmar en UTC
def test_crear_pago_por_api_encola(...):          # POST del pago → 201 y existe el Invoice queued
def test_confirmar_pago_pendiente_encola(...)     # POST confirm → existe el Invoice
def test_fallo_al_encolar_revierte_el_cobro(...): # mock que lanza → no queda ni pago completado ni Invoice
def test_metadata_lleva_origen_prestamo_y_recibo(...)
```

- [ ] **Step 2:** Correr; fallan por módulo inexistente.
- [ ] **Step 3:** Implementar `cobro_ecf.py`; llamar `encolar_comprobante_de_cobro(payment)` en los dos puntos (import dentro de la función, como hace `confirm` con sus servicios); borrar `generate_payment_invoice` y cualquier referencia.
- [ ] **Step 4:** Pasar. Correr además `apps/loans/tests/test_payment_allocation_flow.py` y `test_payment_endpoints_f3b.py`.
- [ ] **Step 5:** Commit.

---

### Task 4: Envío, reintentos y barrido

**Files:**
- Create: `backend/apps/billing/services/cola_ecf.py`
- Modify: `backend/apps/billing/tasks.py`
- Modify: `backend/apps/core/management/commands/setup_periodic_tasks.py`
- Test: `backend/apps/billing/tests/test_cola_ecf.py`

**Interfaces:**
- Consumes: `Invoice` en cola (Task 2), `NexConnectProvider.submit_invoice` (existente), `ECFProviderError` cuyo `__cause__` es `NexConnectError` con `.status_code`.
- Produces, en `cola_ecf.py`:

```python
ESPERAS = (timedelta(minutes=5), timedelta(minutes=15), timedelta(hours=1))
ESPERA_LARGA = timedelta(hours=6)
INTENTOS_AVISO = 4

def espera_tras(intentos: int) -> timedelta: ...   # 1→5 min, 2→15 min, 3→1 h, ≥4→6 h
def es_transitorio(error: ECFProviderError) -> bool: ...
    # True si la causa no tiene status_code (red/timeout), o es 429 o ≥ 500, o el proveedor no está configurado.
def emitir_pendiente(invoice_id, tenant) -> str: ...
    # devuelve 'enviado' | 'reintento' | 'rechazado' | 'omitido'
def vencidos(ahora) -> QuerySet[Invoice]: ...      # status='queued', next_attempt_at <= ahora, por next_attempt_at
```

- `emitir_pendiente`: en `transaction.atomic()`, toma la fila con `select_for_update(skip_locked=True)`; si no la obtiene, no está `queued` o aún no vence → `'omitido'`. Si `emit_attempts == 0`, fija `issue_date` = hoy en la zona del tenant (y no la toca más). Suma un intento y llama al proveedor. Éxito → el proveedor ya deja estado y e-NCF; limpiar `last_error` y `next_attempt_at`. Error transitorio → sigue `queued`, `last_error` = mensaje, `next_attempt_at = ahora + espera_tras(emit_attempts)`. Otro error → `status='rejected'`, `last_error` = mensaje, `next_attempt_at=None`.
- Produces, en `tasks.py`:
  - `@shared_task(name='billing.emit_queued_invoice') def emit_queued_invoice(schema_name: str, invoice_id: str)`
  - `@shared_task(name='billing.sweep_ecf_queue') def sweep_ecf_queue()`: recorre tenants no públicos con `ecf_provider='nexconnect'`; por cada uno, dentro de `schema_context` + `use_tenant_timezone` y un `try/except` que registra y continúa, llama `emitir_pendiente` por cada vencido y luego `_check_pending_nexconnect(tenant)` (existente).
  - Se elimina `check_pending_submissions`.
- `encolar_comprobante_de_cobro` y `anular_comprobante_de_cobro` (si ya existe), cuando `next_attempt_at <= now`, agendan `transaction.on_commit(lambda: emit_queued_invoice.delay(schema_name, str(invoice.id)))`. El barrido es la red si esa tarea se pierde.
- `setup_periodic_tasks` registra `billing.sweep_ecf_queue` con `IntervalSchedule` de 5 minutos (`update_or_create`, idempotente) y borra cualquier `PeriodicTask` con `task='billing.check_pending_submissions'`.

- [ ] **Step 1: Pruebas que fallan** (cliente NexConnect simulado):

```python
def test_envio_exitoso_deja_ncf_y_sale_de_la_cola(...)   # status != 'queued', encf_number, emit_attempts == 1
def test_primer_intento_fija_issue_date_de_hoy(...)       # encolado ayer, emitido hoy → issue_date hoy
def test_reintento_no_cambia_issue_date(...)              # falla hoy, reintenta «mañana» (freeze) → issue_date de hoy
def test_error_de_red_reprograma_5_15_60_360(...)         # cuatro fallos seguidos, deltas exactos
def test_error_500_y_429_son_transitorios(...)
def test_error_400_pasa_a_rejected_con_motivo(...)
def test_conflicto_409_pasa_a_rejected(...)
def test_no_vencido_se_omite(...)
def test_dos_llamadas_concurrentes_un_solo_envio(...)     # segunda con la fila bloqueada → 'omitido'; create_invoice llamado 1 vez
def test_reintento_tras_caida_reusa_clave_y_cuerpo(...)   # Review Focus 1: create_invoice llamado 2 veces con la misma
                                                          # Idempotency-Key y payload idéntico; un solo encf_number
def test_sin_clave_queda_en_cola_con_error(...)           # Review Focus 3: api key vacía → 'reintento', sigue queued
def test_barrido_sigue_si_un_tenant_falla(...)            # Review Focus 3: other_tenant lanza → el vencido de tenant se envía
def test_barrido_no_toca_tenant_con_otro_proveedor(...)
def test_modo_inmediato_agenda_tarea_al_confirmar_commit(...)  # django_capture_on_commit_callbacks → delay llamado 1 vez
def test_modo_cierre_no_agenda_tarea(...)
def test_aceptado_solo_tras_respuesta_dgii(...)           # create_invoice devuelve 'submitted' → status 'submitted', no 'accepted'
def test_setup_periodic_tasks_registra_barrido(...)       # call_command dos veces → 1 PeriodicTask
```

- [ ] **Step 2–4:** Fallar, implementar, pasar. Correr todo `apps/billing/tests/`.
- [ ] **Step 5:** Commit.

---

### Task 5: Reverso de un cobro

**Files:**
- Modify: `backend/apps/billing/services/cobro_ecf.py`
- Modify: `backend/apps/billing/services/nexconnect/provider.py` (`cancel_invoice`, línea 266; `_build_cancellation_note`, línea 145)
- Modify: `backend/apps/billing/services/cola_ecf.py`
- Modify: `backend/apps/loans/views.py` (`reverse`, junto a `record_payment_reversal`, ~línea 1999)
- Test: `backend/apps/billing/tests/test_cobro_ecf_reverso.py`

**Interfaces:**
- Produces: `anular_comprobante_de_cobro(payment, motivo: str) -> Invoice | None` en `cobro_ecf.py`. Toma el comprobante vivo del cobro con `select_for_update`:
  - no hay → `None`;
  - `queued` o `rejected` → `status='cancelled'`, devuelve el mismo;
  - cualquier otro (enviado, aceptado) → crea la E34 con `origin='reverso'`, `status='queued'`, `reference_invoice` = original, motivo recortado a `CANCELLATION_REASON_MAX`, mismas líneas, `next_attempt_at = proximo_envio(...)`; devuelve la nota. Si ya existe una nota viva para ese original, devuelve esa.
- Produces: `NexConnectProvider.submit_credit_note(note) -> dict`: emite una nota ya guardada. `cancel_invoice` pasa a ser «construir nota + `submit_credit_note`» sin cambiar su comportamiento público.
- `emitir_pendiente` con `origin='reverso'`: si el original está en `CANCELLABLE_STATUSES` → `submit_credit_note`; si el original sigue en `signed`/`submitted` → reprograma a 5 minutos **sin** sumar intento y devuelve `'reintento'`; si el original terminó `rejected` o `cancelled` → la nota pasa a `cancelled`, devuelve `'omitido'`.

- [ ] **Step 1: Pruebas que fallan:**

```python
def test_reverso_con_pendiente_lo_cancela_y_no_envia(...)      # create_invoice nunca llamado
def test_reverso_con_aceptado_encola_e34_total(...)            # ecf_type '34', total == original, reference_invoice
def test_reverso_con_rechazado_lo_cancela(...)
def test_reverso_sin_comprobante_no_hace_nada(...)
def test_reverso_dos_veces_no_duplica_nota(...)
def test_e34_espera_si_el_original_sigue_en_transito(...)      # emit_attempts sin cambiar, next_attempt_at +5 min
def test_e34_se_cancela_si_el_original_fue_rechazado(...)
def test_e34_se_emite_cuando_el_original_es_aceptado(...)
def test_endpoint_reverse_no_falla_con_nexconnect_caido(...)   # POST reverse → 200; pago 'reversed'
def test_tras_reverso_se_puede_encolar_otro_cobro(...)         # la restricción única no estorba a un pago nuevo
def test_cancel_invoice_manual_sigue_igual(...)                # los tests de test_nexconnect_credit_notes.py siguen verdes
```

El endpoint `reverse` pide TOTP: armar la autorización como en `backend/apps/loans/tests/test_payment_reverse_totp.py`.

- [ ] **Step 2–4:** Fallar, implementar, pasar.
- [ ] **Step 5:** Commit.

---

### Task 6: Pendientes, reemisión y conciliación (API)

**Files:**
- Create: `backend/apps/billing/services/conciliacion.py`
- Modify: `backend/apps/billing/services/cobro_ecf.py`
- Modify: `backend/apps/billing/views.py` (`InvoiceViewSet`), `backend/apps/billing/serializers.py`
- Modify: catálogo de permisos si las acciones nuevas necesitan código (ver `backend/apps/billing/tests/test_permission_codes.py`)
- Test: `backend/apps/billing/tests/test_pendientes_api.py`

**Interfaces:**
- Produces: `cobros_sin_comprobante(tenant) -> QuerySet[LoanPayment]` en `conciliacion.py`: `status='completed'`, pasado a completado desde `tenant.ecf_auto_desde` (usar `updated_at` si no hay marca mejor; dejarlo dicho en un comentario), con `interest_paid > 0` o `late_fee_paid > 0`, sin `Invoice` vivo de `origin='cobro'`. Vacío si la emisión no está activa. Incluye los cobros en otra moneda.
- Produces: `reemitir(invoice) -> Invoice` en `cobro_ecf.py`: solo para `origin='cobro'` y `status='rejected'`; cancela el rechazado y encola uno nuevo desde el pago (datos frescos del cliente), con `next_attempt_at = now`.
- Produces: acciones de `InvoiceViewSet` (`/api/billing/invoices/…`):
  - `GET pendientes/` → `{'por_emitir': [...], 'con_problemas': [...], 'sin_comprobante': [...], 'total': int}`. `con_problemas` = rechazados de origen cobro/reverso + `queued` con `emit_attempts >= INTENTOS_AVISO`. Cada factura: `id, encf_number, ecf_type, origin, status, total, emit_attempts, next_attempt_at, last_error, payment: {id, payment_number}, loan: {id, número}, customer: {id, nombre}`. Cada cobro sin comprobante: `id, payment_number, payment_date, facturable, moneda, motivo` (`'otra_moneda'` o `'sin_comprobante'`).
  - `GET pendientes/contador/` → `{'total': int}` (con problemas + sin comprobante).
  - `POST {id}/reintentar/` → pone `next_attempt_at=now`, agenda la tarea; 400 si no está `queued`.
  - `POST {id}/reemitir/` → `reemitir`; 400 si no aplica.
  - `POST generar-de-cobro/` con `{'payment': uuid}` → `encolar_comprobante_de_cobro` saltando solo la regla de `ecf_auto_desde`; 400 con motivo si no genera (otra moneda, sin interés ni mora, emisión apagada).

- [ ] **Step 1: Pruebas que fallan:**

```python
def test_conciliacion_vacia_con_todo_facturado(...)
def test_conciliacion_detecta_cobro_sin_comprobante(...)        # se borra el Invoice → aparece
def test_conciliacion_ignora_revertidos_capital_puro_y_previos_a_activacion(...)
def test_conciliacion_incluye_cobro_en_usd_con_motivo(...)
def test_pendientes_separa_por_emitir_de_con_problemas(...)
def test_contador_suma_problemas_y_sin_comprobante(...)
def test_reintentar_adelanta_el_envio(...)
def test_reemitir_cancela_el_rechazado_y_encola_nuevo(...)      # ids distintos; el nuevo toma la cédula corregida
def test_pasaporte_sobre_250k_rechazado_y_reemitible(...)       # Review Focus 4: 400 simulado → rejected con last_error;
                                                                # se corrige id_type/id_number → reemitir → queued
def test_reemitir_un_aceptado_da_400(...)
def test_generar_de_cobro_crea_el_que_faltaba(...)
def test_generar_de_cobro_en_usd_da_400_con_motivo(...)
def test_otro_tenant_no_ve_pendientes_ajenos(...)               # other_tenant
def test_sin_permiso_de_facturacion_da_403(...)
def test_apagar_emision_conserva_historial(...)                 # las facturas siguen listándose
```

- [ ] **Step 2–4:** Fallar, implementar, pasar.
- [ ] **Step 5:** Commit.

---

### Task 7: Datos fiscales en el cobro, el préstamo y el recibo (backend)

**Files:**
- Create: `backend/apps/billing/services/consulta_dgii.py`
- Modify: `backend/apps/loans/serializers.py` (`LoanPaymentDetailSerializer`, línea 527)
- Modify: `backend/apps/loans/printing/receipt.py` (`receipt_context`, línea 76) y su plantilla
- Modify: `backend/apps/billing/views.py` (`InvoiceViewSet`: acción `xml`)
- Test: `backend/apps/billing/tests/test_consulta_dgii.py`, `backend/apps/loans/tests/test_payment_receipt_fiscal.py`

**Interfaces:**
- Produces: `url_consulta(invoice) -> str | None` en `consulta_dgii.py`. `None` si falta e-NCF, código de seguridad o estado aceptado. Usa `DGII_BASE_URLS` / `DGII_FC_BASE_URLS` de `billing/constants.py` según ambiente. Copiar el formato exacto de los parámetros del generador de QR de NexConnect (`/Users/JuanPerez/Documents/Django Projects/nexconnect/api/ecf/views_ri.py` y lo que importe): E32 menor de RD$250,000 usa la consulta de facturas de consumo; el resto, la consulta de timbre con `fecha_firma`. Si `fecha_firma` no está en `invoice.dgii_response`, guardarla ahí al aplicar la respuesta del proveedor (`_apply`, `provider.py:73`).
- Produces: `comprobante_fiscal_de(payment) -> dict | None` en `cobro_ecf.py`: `{'id', 'ecf_type', 'encf_number', 'status', 'status_display', 'security_code', 'total', 'url_consulta', 'nota_credito': {'id','encf_number','status'} | None}` del comprobante más reciente de origen `cobro` (vivo, o el cancelado si no hay vivo y tiene nota).
- Produces: `LoanPaymentDetailSerializer.comprobante_fiscal` (SerializerMethodField con lo anterior) y `facturable` (suma de `montos_facturables`).
- Produces: `receipt_context(...)['fiscal']`: `None`, o `{'estado': 'aceptado'|'en_proceso'|'anulado', 'encf', 'codigo_seguridad', 'url_consulta', 'qr_data_uri'}`. La plantilla muestra el bloque con e-NCF, código y QR si `aceptado`; «Comprobante fiscal en proceso» si `en_proceso`; nada si `None`. Para el QR, usar la librería que ya tenga el proyecto; si no hay, `uv add segno`.
- Produces: `GET /api/billing/invoices/{id}/xml/` → `signed_xml` como `application/xml` con `Content-Disposition` `<encf>.xml`; 404 si vacío.
- Los comprobantes de un préstamo salen de `GET /api/billing/invoices/?loan=<id>&origin=cobro` (filtros ya disponibles tras la Task 2; añadir `loan` a `filterset_fields` si falta).

- [ ] **Step 1: Pruebas que fallan:**

```python
def test_url_consulta_e32_menor_250k_usa_consulta_fc(...)     # empieza por DGII_FC_BASE_URLS['testecf'], lleva ENCF y CodigoSeguridad
def test_url_consulta_e31_usa_timbre_con_fecha_firma(...)
def test_url_consulta_none_si_no_aceptado(...)
def test_detalle_del_cobro_trae_comprobante_y_facturable(...) # facturable '1500.00'
def test_detalle_sin_comprobante_trae_null(...)
def test_detalle_tras_reverso_trae_nota_credito(...)
def test_recibo_aceptado_muestra_encf_y_codigo(...)           # texto del HTML/PDF contiene el e-NCF
def test_recibo_en_cola_dice_en_proceso(...)
def test_recibo_de_capital_puro_no_muestra_bloque(...)
def test_xml_descarga_y_404_si_vacio(...)
```

- [ ] **Step 2–4:** Fallar, implementar, pasar. Correr `apps/loans/tests/test_payment_receipt_f3b.py` y `test_impresion_copia.py`.
- [ ] **Step 5:** Commit.

---

### Task 8: Ajustes → Facturación electrónica (frontend)

**Files:**
- Modify: `frontend/app/settings/ecf/page.tsx`, `frontend/lib/api/billing.ts`
- Test: `frontend/app/settings/ecf/ecf-page.test.tsx`

**Interfaces:**
- Consumes: endpoint `config` de la Task 1.
- Produces: sección «Emisión automática por cobro» con interruptor, selector de modo («Al momento» / «Al cierre del día»), hora de cierre (visible solo en modo cierre) y este texto fijo: «Cada cobro genera un comprobante por los intereses y la mora. El capital no se factura. No facture a mano esos mismos cobros en NexFacturas.» Muestra «Activa desde {fecha}» si lo está. Los errores 400 de activación salen junto al interruptor.

- [ ] **Step 1: Pruebas que fallan:** el interruptor refleja el valor del servidor; la hora solo aparece en modo cierre; activar envía PATCH con los tres campos; un 400 de RNC distinto muestra su mensaje.
- [ ] **Step 2–4:** Fallar, implementar con componentes y clases `cf-*` ya usados en la página, pasar; `npm run typecheck`.
- [ ] **Step 5:** Commit.

---

### Task 9: Vista de pendientes y contador en el menú (frontend)

**Files:**
- Create: `frontend/app/billing/pendientes/page.tsx`, `frontend/app/billing/pendientes/pendientes.test.tsx`
- Modify: `frontend/app/billing/page.tsx` (filtro por origen, enlace a pendientes), `frontend/lib/api/billing.ts`
- Modify: `frontend/components/layout/AppLayout.tsx` y `MobileNav.tsx` (contador junto a Facturación)

**Interfaces:**
- Consumes: `pendientes/`, `pendientes/contador/`, `reintentar/`, `reemitir/`, `generar-de-cobro/` (Task 6).
- Produces: ruta `/billing/pendientes` con tres tablas ordenables por cabecera: «Con problemas» (motivo, intentos, acciones Reintentar o Reemitir según estado), «Cobros sin comprobante» (acción «Generar comprobante»; los de otra moneda sin acción y con la nota «Emitir a mano»), «Por emitir» (próximo envío). Estado vacío por tabla. El contador del menú se pide con TanStack Query cada 5 minutos, solo para usuarios con permiso de facturación, y no se muestra si es 0.

- [ ] **Step 1: Pruebas que fallan:** tres tablas con sus filas; Reintentar llama al endpoint e invalida la consulta; un rechazado ofrece Reemitir y no Reintentar; fila en otra moneda sin botón; ordenar por cabecera cambia el orden; contador oculto con 0 y visible con 3.
- [ ] **Step 2–4:** Fallar, implementar, pasar; `npm run typecheck`.
- [ ] **Step 5:** Commit.

---

### Task 10: Cobro, préstamo y aviso del 607 (frontend)

**Files:**
- Modify: `frontend/app/payments/[id]/page.tsx`, `frontend/app/payments/new/page.tsx`, `frontend/app/loans/[id]/tabs.tsx`, `frontend/app/billing/dgii-reports/page.tsx`, `frontend/lib/api/loans.ts`
- Test: `frontend/app/payments/[id]/payment-detail.test.tsx`, `frontend/app/payments/new/payment-new.test.tsx`, `frontend/app/loans/loans-pages.test.tsx`, `frontend/app/billing/dgii-reports/dgii-monedas.test.tsx`

**Interfaces:**
- Consumes: `comprobante_fiscal` y `facturable` del detalle del cobro (Task 7); `GET /api/billing/invoices/?loan=&origin=cobro`; `ecf_auto_emision` de la configuración.
- Produces:
  - Detalle del cobro: bloque «Comprobante fiscal» con e-NCF, tipo, estado, código de seguridad, enlace «Consultar en la DGII», «Descargar XML» y la nota de crédito si existe; «Comprobante fiscal en proceso» si está en cola; sin bloque si es `null`.
  - Registrar cobro: bajo el desglose, «Se facturará: RD$ {interés + mora} · {E31|E32}», calculado del reparto que la pantalla ya muestra; solo con la emisión activa y monto > 0. Con monto 0: «Este cobro no genera comprobante (solo capital)».
  - Detalle del préstamo: sección «Comprobantes fiscales», tabla ordenable (fecha, e-NCF, tipo, cobro, monto, estado).
  - Reportes DGII, 607: aviso fijo «Este reporte incluye el capital cobrado y no lleva NCF. Si toda su facturación sale por e-CF, la DGII no requiere el envío del 607; confírmelo con su contador.»

- [ ] **Step 1: Pruebas que fallan,** una por comportamiento de la lista anterior (incluidos los tres estados del bloque y la línea de capital puro).
- [ ] **Step 2–4:** Fallar, implementar, pasar; `npm run typecheck`; `npm test` completo.
- [ ] **Step 5:** Commit.

---

### Cierre

- [ ] `docker compose exec backend pytest` completo y `cd frontend && npm test` completos, en verde.
- [ ] Recorrido manual en local con el tenant demo y la clave de pruebas: cobro mixto → recibo → comprobante aceptado → bloque fiscal en el cobro y el recibo → reverso → E34; repetir en modo cierre del día.
- [ ] Añadir la entrada de novedades en `changelog.d/` si la rama base ya lo trae.
- [ ] Avisar a Juan: no activar en una financiera real hasta la validación del contador (spec §10).
