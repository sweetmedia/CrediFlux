# Constructora — Plan 1 de 3: núcleo del backend

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que un tenant con el módulo `constructora` pueda crear proyectos y unidades, vender una unidad con su plan de pagos, cobrar en US$ o RD$ a caja o banco, anular pagos y reacomodar el plan, todo por la API interna.

**Architecture:** App nueva `apps.constructora` (tenant), separada de `Loan`. La lógica vive en módulos de servicio puros (`plan.py`, `sales.py`, `payments.py`, `replan.py`, `rates.py`) y las vistas sólo validan y delegan. El módulo se enciende por tenant con `Tenant.modules`; si está apagado, todas las rutas dan 404.

**Tech Stack:** Django + DRF, django-tenants, djmoney, Celery Beat (django-celery-beat), `requests`, pytest contra Postgres.

**Spec:** `docs/superpowers/specs/2026-11-30-constructora-design.md` (copiarlo al worktree en la Task 0).

**Este plan no cubre** (van en planes aparte, cada uno entregable por sí solo):
- **Plan 2:** API pública de disponibilidad, prospectos (`Lead`), comisiones, impresos PDF y avisos al comprador.
- **Plan 3:** frontend (pantallas del grupo 12 del canvas).

## Global Constraints

- Base: rama `feat/f3-ui` (df23a02). Rama nueva: `feat/constructora`. No se hace push ni merge sin que Juan lo pida.
- Todos los modelos heredan `UUIDModel` y `AuditModel` (`apps/core/models.py`). Montos con `djmoney` (`max_digits=14, decimal_places=2`).
- La moneda de una venta es la del proyecto y no cambia. Monedas válidas: `USD`, `DOP`.
- Las ventas no tienen interés ni mora.
- Todo redondeo es a 2 decimales con `ROUND_HALF_UP`. Nunca `float`: siempre `Decimal`.
- Invariante: la suma de los ítems cobrables del plan (todo menos `entrega`) es igual al inicial. El ítem `entrega` es informativo: no se cobra ni se vence.
- Toda vista usa `permission_classes = [IsAuthenticated, ModuleEnabled.de('constructora'), ViewPermissionRequired]` con su `permission_codes` completo.
- Cada cambio de estado, anulación, tasa editada y reacomodo deja `AuditLog.log(...)` dentro de la misma transacción.
- `DIVISA_API_KEY` sólo en el entorno. Nunca en el repo, ni en fixtures ni en logs.
- La tasa de divisa.do sólo **precarga**: el cliente de la API siempre manda la tasa que usó.
- Textos de error en español, como el resto de la API.
- Pruebas: `docker exec cf-constructora pytest <ruta> -v` (contenedor ya en marcha, monta este worktree); tras migraciones nuevas, `--create-db`.
- Un commit por tarea, mensaje `feat(constructora): …` en español, con la línea `Co-Authored-By` del entorno.

## Decisiones que el spec dejó abiertas (tomadas aquí)

| # | Decisión |
|---|---|
| P1 | La tasa del BCRD se guarda una vez por plataforma en `core.ReferenceRate` (esquema public). La tasa manual es por tenant, en `constructora.ExchangeRate`. La manual del día gana. Esto reemplaza el `ExchangeRate` único con `origen` del spec §5. |
| P2 | Pago en RD$ a proyecto en US$: `convertido = monto / tasa_venta`. Pago en US$ a proyecto en RD$: `convertido = monto × tasa_compra`. Misma moneda: tasa 1. |
| P3 | Un pago se aplica al plan al registrarlo, aunque sea depósito sin confirmar. La venta pasa a `activa` cuando la separación está pagada **y** ese pago es de caja o tiene el depósito confirmado. |
| P4 | Un pago en efectivo exige turno de caja abierto (`find_open_session`). Sin turno, 400. No se registra «en silencio» como en préstamos. |
| P5 | Un pago mayor que todo lo pendiente del inicial se rechaza con 400. |
| P6 | `BankAccount` y `BankMovement` viven en `apps.cashbox`, para que Finanzas los reutilice. |
| P7 | El número `VT-AAAA-NNNN` sale de un contador por año (`SaleSequence`) tomado con `select_for_update`. |
| P8 | Cancelar una venta con pagos no los anula: quedan como cobrados y la respuesta trae `monto_cobrado` para registrar la devolución aparte. |

## Review Focus

1. **Pago sin tasa disponible** (tenant nuevo, la tarea nunca corrió): `rate_for` devuelve `None` y el pago en otra moneda exige la tasa en el cuerpo; nunca se asume 1. → Task 6 y Task 8.
2. **Pago mayor que lo pendiente** → 400 con el máximo aceptado (P5). → Task 8.
3. **Efectivo sin turno de caja abierto** → 400 y no se crea el pago (P4). → Task 8.
4. **Anular un pago cuyo dinero ya se repartió en varios ítems, uno de ellos reacomodado después** → se revierten las asignaciones existentes; los ítems vuelven a `pendiente`/`parcial` y el estado de la venta retrocede si hace falta. → Task 9.
5. **divisa.do responde la misma `effectiveDate` varias veces, `stale=true` o un error** → una sola fila por fecha, no se pisa una tasa buena con una vacía, y el fallo no rompe la tarea. → Task 6.

---

## Estructura de archivos

```
backend/apps/constructora/
  __init__.py  apps.py  admin.py  urls.py
  models.py        # Project, Building, UnitType, Unit, SaleSequence, Sale, PlanItem,
                   # PlanRevision, SalePayment, PaymentAllocation, ExchangeRate
  plan.py          # cálculo puro: sin BD
  sales.py         # crear, activar, cancelar (candado de unidad)
  payments.py      # registrar, asignar, confirmar depósito, anular
  replan.py        # reacomodo por tramos + PlanRevision
  rates.py         # rate_for, convertir, cliente de divisa
  tasks.py         # fetch_reference_rate
  serializers.py   views.py
  tests/  test_plan.py test_inventory.py test_sales.py test_rates.py
          test_payments.py test_void.py test_replan.py test_module.py
backend/apps/core/models.py            # + ReferenceRate
backend/apps/core/permissions.py       # + ModuleEnabled
backend/apps/cashbox/models.py         # + BankAccount, BankMovement, categoría sale_payment
backend/apps/users/totp_authorization.py   # autorización TOTP extraída de loans/views.py
```

---

### Task 0: Rama y documentos

**Files:** Create: worktree `../CrediFlux-v2-constructora` en `feat/constructora` desde `feat/f3-ui`.

- [ ] **Step 1:** Crear el worktree con `superpowers:using-git-worktrees`.
- [ ] **Step 2:** Copiar el spec y este plan desde `CrediFlux-v2-design/docs/superpowers/{specs,plans}/` a las mismas rutas del worktree nuevo.
- [ ] **Step 3:** `docker compose exec backend pytest -q` en la base. Expected: todo pasa (anotar el número de tests como línea base).
- [ ] **Step 4:** Commit `docs(constructora): spec y plan 1`.

### Task 1: Módulos por tenant

**Files:**
- Modify: `backend/apps/tenants/models.py` (campo junto a `require_2fa`), `backend/apps/tenants/admin.py:385`, `backend/apps/tenants/serializers.py` (`TenantSerializer`, sólo lectura), `backend/apps/core/permissions.py`
- Create: migración en `apps/tenants/migrations/`
- Test: `backend/apps/tenants/tests/test_modules.py`

**Interfaces:**
- Produces: `Tenant.modules: list[str]` (JSONField, `default=["loans"]`); `Tenant.has_module(code: str) -> bool`; `Tenant.MODULE_CODES = ("loans", "constructora")`; `ModuleEnabled.de(code) -> type[BasePermission]`, que lanza `Http404` si `request.tenant` no tiene el módulo.

- [ ] **Step 1: Tests que fallan**

```python
def test_tenant_nace_con_loans(tenant_schema, tenant):
    assert tenant.modules == ["loans"] and tenant.has_module("loans")
    assert not tenant.has_module("constructora")

def test_modules_rechaza_codigos_desconocidos(tenant):
    tenant.modules = ["loans", "inventado"]
    with pytest.raises(ValidationError):
        tenant.full_clean()

def test_serializer_expone_modules_solo_lectura(auth_client):
    r = auth_client.get("/api/tenants/settings/")   # TenantSettingsView
    assert r.data["modules"] == ["loans"]
    r = auth_client.patch("/api/tenants/settings/", {"modules": ["loans", "constructora"]}, format="json")
    tenant.refresh_from_db(); assert tenant.modules == ["loans"]
```

- [ ] **Step 2:** Correr → FAIL (`modules` no existe).
- [ ] **Step 3:** Implementar el campo, `has_module`, la validación en `clean`, la migración (los tenants existentes quedan con `["loans"]`), el campo en el fieldset del admin y en el serializer como `read_only`. Implementar `ModuleEnabled`.
- [ ] **Step 4:** Correr con `--create-db` → PASS.
- [ ] **Step 5:** Commit.

### Task 2: App y permisos

**Files:**
- Create: `backend/apps/constructora/{__init__,apps,urls,views}.py`, `tests/test_module.py`
- Modify: `backend/config/settings/base.py` (`SHARED_APPS` y `TENANT_APPS`, como `apps.cashbox`), `backend/config/urls.py` (`path('api/constructora/', include('apps.constructora.urls'))`), `backend/apps/users/permissions_catalog.py`, `backend/apps/users/tests/test_roles_model.py:47`, `backend/conftest.py`

**Interfaces:**
- Produces: módulo de catálogo `('constructora', 'Constructora', [...])` con 11 códigos, y la fixture `constructora_on` que pone `["loans", "constructora"]` en el tenant de pruebas y lo restaura al terminar.

Códigos y roles por defecto (además de admin, que recibe todos):

| Código | Etiqueta | Roles |
|---|---|---|
| `constructora.projects.view` | Ver proyectos | manager, cashier |
| `constructora.projects.manage` | Administrar proyectos y unidades | manager |
| `constructora.sales.view` | Ver ventas | manager, cashier |
| `constructora.sales.create` | Crear ventas | manager |
| `constructora.sales.edit_plan` | Reacomodar el plan | manager |
| `constructora.sales.cancel` | Cancelar ventas | manager |
| `constructora.payments.create` | Registrar pagos de ventas | manager, cashier |
| `constructora.payments.confirm_deposit` | Confirmar depósitos | manager |
| `constructora.payments.void` | Anular pagos de ventas | manager |
| `constructora.rate.override` | Cambiar la tasa de un pago | manager |
| `constructora.settings` | Configurar la constructora | (sólo admin) |

- [ ] **Step 1: Tests que fallan**

```python
def test_catalogo_tiene_61_codigos_unicos(): ...          # cambia el 50 actual por 61
def test_defaults_de_constructora():
    assert "constructora.payments.create" in DEFAULT_ROLE_PERMISSIONS["cashier"]
    assert "constructora.sales.create" not in DEFAULT_ROLE_PERMISSIONS["cashier"]
    assert "constructora.settings" not in DEFAULT_ROLE_PERMISSIONS["manager"]
    assert not any(c.startswith("constructora.") for c in DEFAULT_ROLE_PERMISSIONS["viewer"])

def test_modulo_apagado_da_404(auth_client):
    assert auth_client.get("/api/constructora/projects/").status_code == 404

def test_modulo_encendido_responde(auth_client, constructora_on):
    assert auth_client.get("/api/constructora/projects/").status_code == 200
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Crear la app, registrar la ruta `projects/` con un viewset vacío (lista `[]`) protegido según Global Constraints, y agregar los códigos. Los roles de sistema ya creados reciben los códigos nuevos con una migración de datos en `apps/users` que los **suma** sin pisar roles editados (mismo patrón que `ensure_system_roles`).
- [ ] **Step 4:** Correr `apps/users/tests apps/constructora/tests tests/test_authz_matrix.py` → PASS.
- [ ] **Step 5:** Commit.

### Task 3: Proyectos, edificios, tipos y unidades

**Files:**
- Modify: `apps/constructora/{models,serializers,views,urls,admin}.py`
- Test: `apps/constructora/tests/test_inventory.py`; fábricas en `backend/tests/factories.py`

**Interfaces:**
- Produces (modelos, campos exactos):
  - `Project`: `name`, `code` (único, mayúsculas, máx. 10), `location`, `photo`, `currency` (`USD`/`DOP`), `status` (`planificado`/`en_venta`/`cerrado`), `delivery_date` (opcional), `default_initial_pct` (Decimal, 25), `default_reservation` (1000), `default_signing` (2000), `default_installments` (40), `base_price` y `price_per_floor` (opcionales), `min_installment` (opcional), `notify_buyer` (bool, True).
  - `Building`: `project`, `name`, `floors`.
  - `UnitType`: `project`, `name`, `area_m2`, `bedrooms`, `bathrooms`, `floor_plan`, `thumbnail`.
  - `Unit`: `building`, `floor`, `number`, `unit_type`, `area_m2`, `list_price` (Money), `photo`, `floor_plan`, `status` (`disponible`/`bloqueada`/`vendida`); `unique(building, number)`; propiedad `effective_floor_plan`.
- Produces (rutas): `projects/` (CRUD), `projects/{id}/units/` (GET, mapa: todas las unidades con edificio, piso, tipo y estado), `buildings/`, `unit-types/`, `units/` (CRUD). Lectura: `constructora.projects.view`. Escritura: `constructora.projects.manage`.
- Produces (fábricas): `ProjectFactory`, `BuildingFactory`, `UnitTypeFactory`, `UnitFactory`.

- [ ] **Step 1: Tests que fallan**

```python
def test_crear_proyecto_y_unidad(auth_client, constructora_on): ...   # 201, moneda USD
def test_numero_de_unidad_unico_por_edificio(...): ...               # 400 al repetir 302
def test_precio_por_piso(...):
    # base_price 120_000, price_per_floor 2_500: POST de unidad sin list_price en piso 3 → 125_000.00
def test_unidad_usa_plano_del_tipo_si_no_tiene_propio(...): ...
def test_estado_de_unidad_no_se_edita_por_la_api(...): ...            # PATCH status → se ignora
def test_no_se_borra_unidad_con_venta(...): ...                       # se completa en Task 5
def test_cajero_lee_pero_no_crea(...): ...                            # GET 200, POST 403
def test_mapa_de_unidades_no_hace_n_mas_1(django_assert_max_num_queries, ...): ...  # ≤ 4 consultas con 40 unidades
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar. El precio por piso es `base_price + price_per_floor × (floor − 1)`. Los archivos usan el almacenamiento firmado existente (`SignedFilesModelSerializer`).
- [ ] **Step 4:** Correr → PASS.
- [ ] **Step 5:** Commit.

### Task 4: Cálculo del plan (puro)

**Files:** Create: `apps/constructora/plan.py`. Test: `apps/constructora/tests/test_plan.py` (sin BD).

**Interfaces:**
- Produces:
  - `split_evenly(total: Decimal, n: int) -> list[Decimal]` — partes redondeadas; la última absorbe la diferencia.
  - `@dataclass(frozen=True) PlanLine(kind: str, order: int, due_date: date, amount: Decimal)`
  - `build_plan(*, price: Decimal, initial_pct: Decimal, reservation: Decimal, signing: Decimal, extras: list[tuple[date, Decimal]], installments: int, first_due: date, reservation_date: date, signing_date: date, delivery_date: date | None) -> list[PlanLine]` — orden: `separacion`, `firma`, `adicional`…, `cuota` 1..N (mensual, mismo día; si el mes no lo tiene, su último día), `entrega` (saldo = precio − inicial; se omite si `delivery_date` es None).
  - `validate_plan(lines: list[PlanLine], initial: Decimal) -> None` — lanza `PlanError` si la suma cobrable ≠ inicial, hay un monto ≤ 0 o fechas de cuotas fuera de orden.
  - `class PlanError(ValueError)`

- [ ] **Step 1: Tests que fallan**

```python
def test_caso_canonico():
    lines = build_plan(price=D("133894.00"), initial_pct=D("25"), reservation=D("1000"),
                       signing=D("2000"), extras=[(date(2026,6,15), D("5000")), (date(2026,12,15), D("5000"))],
                       installments=40, first_due=date(2025,9,30), ...)
    cuotas = [l.amount for l in lines if l.kind == "cuota"]
    assert cuotas[:39] == [D("511.84")] * 39 and cuotas[39] == D("511.74")
    assert sum(l.amount for l in lines if l.kind != "entrega") == D("33473.50")
    assert next(l for l in lines if l.kind == "entrega").amount == D("100420.50")

@pytest.mark.parametrize("n", [1, 36, 40])
def test_suma_exacta(n): ...                 # sum(split_evenly(D("20473.50"), n)) == D("20473.50")
def test_cuotas_dia_31_caen_en_fin_de_mes(): ...    # 31-ene → 28-feb → 31-mar
def test_separacion_mas_firma_mayor_que_inicial_falla(): ...   # PlanError
def test_cero_cuotas_con_resto_falla(): ...                    # PlanError
def test_validate_rechaza_suma_distinta(): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Correr → PASS.
- [ ] **Step 5:** Commit.

### Task 5: Ventas

**Files:**
- Modify: `apps/constructora/{models,serializers,views,urls}.py`. Create: `apps/constructora/sales.py`.
- Test: `apps/constructora/tests/test_sales.py`

**Interfaces:**
- Consumes: `build_plan`, `validate_plan`, `PlanLine` (Task 4); modelos de Task 3; `loans.Customer`.
- Produces (modelos):
  - `SaleSequence`: `year` (único), `last`.
  - `Sale`: `number`, `customer` (FK `loans.Customer`, PROTECT), `unit` (PROTECT), `seller` (usuario), `reservation_date`, `agreed_price` (Money), `initial_pct`, `initial_amount`, `delivery_balance`, `currency`, `status` (`borrador`/`separada`/`activa`/`inicial_saldado`/`entregada`/`cancelada`), `cancel_reason`, `cancelled_at`, `cancelled_by`. `UniqueConstraint(fields=["unit"], condition=Q(status__in=[separada, activa, inicial_saldado, entregada]), name="constructora_unidad_una_venta_viva")`. Propiedades `paid_total` y `pending_total` (sólo ítems cobrables).
  - `PlanItem`: `sale`, `kind`, `order`, `due_date`, `amount`, `paid_amount` (0), `status` (`pendiente`/`parcial`/`pagado`); propiedad `pending`.
- Produces (servicios en `sales.py`):
  - `create_sale(*, customer, unit, seller, agreed_price: Decimal, initial_pct: Decimal, lines: list[PlanLine], reservation_date: date, user) -> Sale` — en `transaction.atomic`: toma la unidad con `select_for_update`, exige `disponible`, valida el plan, crea la venta `separada`, sus ítems, pone la unidad `bloqueada`. Lanza `SaleError`.
  - `refresh_sale_status(sale) -> None` — aplica P3 y pasa a `inicial_saldado` cuando `pending_total == 0`; también retrocede.
  - `cancel_sale(sale, *, reason: str, user) -> Decimal` — exige motivo, libera la unidad, devuelve lo cobrado (P8).
  - `mark_delivered(sale, user) -> None` — sólo desde `inicial_saldado`.
  - `next_sale_number(year: int) -> str`
- Produces (rutas): `plan-preview/` (POST, no guarda; `sales.create`), `sales/` (GET `sales.view`, POST `sales.create`; el cuerpo trae los parámetros del plan **o** la lista de líneas ya editada), `sales/{id}/` (GET, con plan y pagos), `sales/{id}/cancel/` (`sales.cancel`), `sales/{id}/deliver/` (`sales.create`). No hay PATCH ni DELETE de ventas.

- [ ] **Step 1: Tests que fallan**

```python
def test_crear_venta_bloquea_la_unidad(...): ...          # 201, number "VT-2026-0001", unidad bloqueada
def test_numeros_consecutivos_por_anio(...): ...          # 0001, 0002; otro año reinicia
def test_plan_editado_que_no_suma_el_inicial_da_400(...): ...
def test_unidad_bloqueada_o_vendida_no_se_puede_tomar(...): ...   # 400
@pytest.mark.django_db(transaction=True)
def test_dos_ventas_simultaneas_sobre_la_misma_unidad(...):
    # dos hilos con create_sale; exactamente uno crea, el otro SaleError; queda 1 venta viva
def test_cancelar_exige_motivo_y_libera_la_unidad(...): ...       # sin motivo 400; con motivo unidad disponible
def test_cancelar_dos_veces_da_400(...): ...
def test_unidad_cancelada_se_puede_vender_de_nuevo(...): ...
def test_precio_pactado_distinto_al_de_lista(...): ...            # la venta guarda el pactado
def test_cambiar_el_precio_de_lista_no_toca_la_venta(...): ...
def test_plan_preview_devuelve_el_caso_canonico_sin_guardar(...): ...   # Sale.objects.count() == 0
def test_venta_de_cliente_que_tambien_tiene_prestamo(...): ...    # conviven
def test_no_se_borra_unidad_con_venta(...): ...                   # 400 (pendiente de Task 3)
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar. Cada transición llama a `AuditLog.log`.
- [ ] **Step 4:** Correr con `--create-db` → PASS.
- [ ] **Step 5:** Commit.

### Task 6: Tasa de cambio

**Files:**
- Modify: `apps/core/models.py`, `apps/constructora/{models,serializers,views,urls}.py`, `backend/config/settings/base.py` (`DIVISA_API_KEY`, `DIVISA_BASE_URL`), `.env.production.example`, `apps/core/management/commands/setup_periodic_tasks.py`
- Create: `apps/constructora/rates.py`, `apps/constructora/tasks.py`
- Test: `apps/constructora/tests/test_rates.py` (la red se simula con `monkeypatch` sobre `requests.get`)

**Interfaces:**
- Produces:
  - `core.ReferenceRate`: `date`, `pair` (`USD/DOP`), `buy`, `sell` (Decimal 4 decimales), `source` (`bcrd`), `fetched_at`, `stale`; `unique(date, pair, source)`.
  - `constructora.ExchangeRate`: `date`, `pair`, `buy`, `sell`, `set_by`; `unique(date, pair)`. Sólo manuales.
  - `@dataclass Rate(buy: Decimal, sell: Decimal, date: date, source: str, is_fallback: bool)` — `source` es `manual` o `bcrd`; `is_fallback` es True si la fecha de la tasa es anterior a la pedida por más de 4 días.
  - `rate_for(day: date) -> Rate | None` — manual del día; si no, la `ReferenceRate` más reciente con `date <= day`.
  - `convert(amount: Decimal, from_cur: str, to_cur: str, rate: Decimal) -> Decimal` (P2).
  - `fetch_divisa() -> dict | None` — `GET {DIVISA_BASE_URL}/v1/rates?currency=USD&entity=bcrd`, `Authorization: Bearer`, timeout 10 s; `None` ante cualquier error o sin API key.
  - Tarea `apps.constructora.tasks.fetch_reference_rate` — corre en el esquema public; `update_or_create` por `effectiveDate`; ignora respuestas sin `buy`/`sell`; ante un fallo deja `logger.warning` y no lanza.
  - Rutas: `exchange-rates/today/` (GET, cualquier usuario con `sales.view` o `payments.create`; devuelve `buy`, `sell`, `date`, `source`, `is_fallback`, `credit: {"label": "Tasa: Divisa", "url": "https://divisa.do"}` cuando `source == "bcrd"`), `exchange-rates/` (GET lista; POST pone la manual del día, `constructora.settings`).
  - `setup_periodic_tasks` agenda la tarea a las 08:15, 12:15 y 17:15 `America/Santo_Domingo`.

- [ ] **Step 1: Tests que fallan**

```python
def test_tarea_guarda_la_tasa_por_effective_date(monkeypatch, public_schema):
    # respuesta {"buy":"60.6460","sell":"61.1019","effectiveDate":"2026-11-27","stale":false}
    # → 1 ReferenceRate con date 2026-11-27, buy D("60.6460")
def test_tarea_dos_veces_no_duplica(...): ...
def test_respuesta_con_error_no_borra_ni_lanza(...): ...     # 500, timeout y JSON sin buy
def test_sin_api_key_no_llama_a_la_red(...): ...
def test_manual_gana_sobre_bcrd(...): ...                    # source == "manual"
def test_sin_tasa_del_dia_usa_la_ultima(...): ...            # lunes usa la del viernes, is_fallback False
def test_tasa_vieja_marca_fallback(...): ...                 # 10 días → is_fallback True
def test_sin_ninguna_tasa_devuelve_none(...): ...            # today/ responde 200 con rate: null
def test_convert():
    assert convert(D("31000.00"), "DOP", "USD", D("61.1019")) == D("507.35")
    assert convert(D("500.00"), "USD", "DOP", D("60.6460")) == D("30323.00")
    assert convert(D("500.00"), "USD", "USD", D("1")) == D("500.00")
def test_poner_tasa_manual_exige_constructora_settings(...): ...   # manager 403, admin 201
def test_tasa_manual_cero_o_negativa_da_400(...): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Correr con `--create-db` → PASS. Además, una vez y a mano: `docker compose exec backend python manage.py shell -c "from apps.constructora.rates import fetch_divisa; print(fetch_divisa())"` con la key real → imprime compra y venta.
- [ ] **Step 5:** Commit.

### Task 7: Cuentas de banco y categoría de caja

**Files:**
- Modify: `apps/cashbox/{models,serializers,views,urls,admin}.py`. El catálogo de permisos no cambia: se reutilizan `cashbox.view` y `cashbox.registers`.
- Test: `apps/cashbox/tests/test_bank_accounts.py`

**Interfaces:**
- Produces:
  - `BankAccount`: `bank_name`, `name`, `number_last4` (4 dígitos), `currency` (`DOP`/`USD`), `is_active`.
  - `BankMovement`: `account`, `movement_type` (`inflow`/`outflow`), `category` (`sale_payment`, `refund`, `other`), `amount` (Money), `date`, `reference`, `description`, `confirmed` (bool), `confirmed_by`, `confirmed_at`, `recorded_by`.
  - `CashMovement.category` suma `('sale_payment', 'Pago de venta')`.
  - Rutas: `api/cashbox/bank-accounts/` (GET `cashbox.view`; POST/PATCH `cashbox.registers`; sin DELETE: se desactiva).

- [ ] **Step 1: Tests que fallan:** crear cuenta (admin 201, cajero 403), listar sólo activas con `?active=1`, `number_last4` con algo que no sean 4 dígitos da 400, DELETE da 405.
- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Correr `apps/cashbox` con `--create-db` → PASS (los tests de caja existentes siguen pasando).
- [ ] **Step 5:** Commit.

### Task 8: Pagos de ventas

**Files:**
- Modify: `apps/constructora/{models,serializers,views,urls}.py`. Create: `apps/constructora/payments.py`.
- Test: `apps/constructora/tests/test_payments.py`

**Interfaces:**
- Consumes: `rate_for`, `convert` (Task 6); `find_open_session` (`apps/cashbox/services.py`); `BankAccount`, `BankMovement`, `CashMovement` (Task 7); `refresh_sale_status` (Task 5).
- Produces (modelos):
  - `SalePayment`: `number` (`PV-AAAA-NNNNNN`, mismo contador que P7 con otra clave), `sale`, `date`, `amount` (Money, moneda recibida), `rate` (Decimal 4), `rate_source` (`bcrd`/`manual`/`none`), `rate_edited` (bool), `rate_original` (Decimal, opcional), `converted_amount` (Money, moneda del proyecto), `method` (`cash`/`transfer`/`deposit`/`check`/`card`), `reference`, `destination` (`caja`/`banco`), `bank_account` (opcional), `deposit_confirmed`, `deposit_confirmed_by`, `deposit_confirmed_at`, `status` (`completado`/`anulado`), `voided_at`, `voided_by`, `void_reason`, `authorized_by`.
  - `PaymentAllocation`: `payment`, `item`, `amount`.
- Produces (servicios):
  - `register_payment(*, sale, amount: Money, date, method, destination, bank_account, reference, rate: Decimal | None, item_ids: list[UUID] | None, user) -> SalePayment`
  - `allocate(payment, items) -> list[PaymentAllocation]` — reparte en orden de fecha (o primero los elegidos y el resto en orden); actualiza `paid_amount` y `status` de cada ítem.
  - `confirm_deposit(payment, user) -> None`
  - `class PaymentError(ValueError)` con `code` (`sin_turno`, `excede`, `sin_tasa`, `venta_cerrada`, `tasa_sin_permiso`).
- Produces (rutas): `sales/{id}/payments/` (GET `sales.view`, POST `payments.create`), `payments/{id}/confirm-deposit/` (`payments.confirm_deposit`).

Reglas de `register_payment`, en este orden:
1. La venta está `separada`, `activa` o `inicial_saldado` con pendiente > 0; si no, `venta_cerrada`.
2. Si la moneda recibida es distinta a la del proyecto: se toma la tasa precargada de `rate_for(date)`. Si el cuerpo trae otra distinta, exige `constructora.rate.override` (si no, `tasa_sin_permiso` → 403), marca `rate_edited` y guarda `rate_original`. Sin tasa precargada ni tasa en el cuerpo: `sin_tasa`.
3. `converted_amount` con `convert` (P2). Si es mayor que `sale.pending_total`: `excede`, con el máximo en el mensaje (P5).
4. Destino `caja`: exige turno abierto (P4) y crea `CashMovement` (`inflow`, `sale_payment`, en la moneda recibida). Destino `banco`: exige `bank_account` activa y crea `BankMovement` sin confirmar.
5. `allocate`, luego `refresh_sale_status`, luego `AuditLog.log`. Todo en una transacción con `select_for_update` sobre la venta.

- [ ] **Step 1: Tests que fallan**

```python
def test_pago_de_la_separacion_en_efectivo_activa_la_venta(...): ...     # venta activa, unidad vendida
def test_deposito_no_activa_hasta_confirmar(...): ...                    # separada → confirm → activa
def test_pago_en_pesos_a_proyecto_en_dolares(...):
    # 31,000.00 DOP a tasa venta 61.1019 → converted 507.35 USD; la cuota 1 (511.84) queda parcial con 507.35
def test_pago_parcial_y_luego_completa(...): ...
def test_sobrepago_pasa_al_siguiente(...):
    # 1,100.00 USD con cuotas de 511.84 → 511.84 + 511.84 + 76.32 a la tercera; montos del plan intactos
def test_adelantar_un_adicional_por_seleccion(...): ...                  # item_ids=[adicional] aunque haya cuotas antes
def test_item_de_entrega_nunca_recibe_dinero(...): ...
def test_pago_mayor_que_lo_pendiente_da_400(...): ...                    # Review Focus 2
def test_efectivo_sin_turno_da_400_y_no_crea_pago(...): ...              # Review Focus 3
def test_otra_moneda_sin_tasa_da_400(...): ...                           # Review Focus 1
def test_tasa_editada_sin_permiso_da_403(...): ...                       # cajero
def test_tasa_editada_con_permiso_queda_en_auditoria(...): ...           # rate_edited, rate_original, AuditLog
def test_saldar_todo_pasa_a_inicial_saldado(...): ...
def test_pago_a_venta_cancelada_da_400(...): ...
def test_banco_exige_cuenta_activa(...): ...
def test_monto_cero_o_negativo_da_400(...): ...
def test_dos_pagos_simultaneos_no_sobreasignan(...): ...                 # transaction=True, dos hilos
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Correr con `--create-db` → PASS.
- [ ] **Step 5:** Commit.

### Task 9: Anular un pago con TOTP

**Files:**
- Create: `apps/users/totp_authorization.py`
- Modify: `apps/loans/views.py:1145-1196` (pasa a llamar al helper; sin cambio de comportamiento), `apps/constructora/{payments,views,urls}.py`
- Test: `apps/constructora/tests/test_void.py`; los de reverso de préstamos existentes deben pasar sin tocarlos.

**Interfaces:**
- Produces:
  - `authorize_with_totp(request, on_failure: Callable[[User, int], None]) -> tuple[User | None, Response | None]` — el cuerpo actual de `_authorize_reversal`, con el registro del fallo como callback.
  - `void_payment(payment, *, reason: str, authorizer, user) -> None` — revierte cada `PaymentAllocation`, crea el movimiento contrario en caja (`outflow`, `refund`, exige turno abierto si fue efectivo) o banco, marca `anulado`, llama a `refresh_sale_status` y deja `AuditLog`.
  - Ruta: `payments/{id}/void/` (POST `payments.void`; cuerpo `reason`, `authorizer_id`, `code`).

- [ ] **Step 1: Tests que fallan**

```python
def test_anular_exige_motivo_autorizador_y_codigo(...): ...        # 400 por cada uno que falte
def test_codigo_incorrecto_cuenta_y_bloquea_al_tercero(...): ...   # 400, 400, 429
def test_admin_autoriza_su_propia_anulacion(...): ...              # R21
def test_anular_devuelve_los_items_a_pendiente(...): ...
def test_anular_un_sobrepago_repartido_en_tres_items(...): ...
def test_anular_tras_un_reacomodo(...): ...       # Review Focus 4; se completa cuando exista Task 10
def test_anular_la_separacion_devuelve_la_venta_a_separada(...): ...   # la unidad vuelve a bloqueada
def test_anular_dos_veces_da_400(...): ...
def test_cajero_sin_permiso_da_403(...): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Extraer el helper y cambiar `loans/views.py` para usarlo. Correr `apps/loans/tests -k revers` → PASS antes de seguir.
- [ ] **Step 4:** Implementar `void_payment` y la ruta. Correr → PASS.
- [ ] **Step 5:** Commit.

### Task 10: Reacomodar el plan

**Files:** Create: `apps/constructora/replan.py`. Modify: `apps/constructora/{models,serializers,views,urls}.py`. Test: `apps/constructora/tests/test_replan.py`.

**Interfaces:**
- Consumes: `split_evenly`, `PlanLine`, `PlanError` (Task 4); `PlanItem`, `Sale` (Task 5).
- Produces:
  - `PlanRevision`: `sale`, `version` (1, 2, …), `reason`, `previous_items` (JSON: copia de los ítems pendientes anteriores), más `created_by`/`created_at` de `AuditModel`.
  - `@dataclass Tramo(count: int, amount: Decimal | None)` — `amount=None` significa «el resto en partes iguales»; sólo el último tramo puede llevar `None`.
  - `tramos_to_lines(*, total: Decimal, dates: list[date], tramos: list[Tramo]) -> list[PlanLine]` (puro)
  - `preview_replan(sale, *, tramos=None, lines=None) -> dict` — `{"lines": [...], "warnings": ["termina_despues_de_la_entrega", "cuota_bajo_el_minimo"]}`; no guarda.
  - `apply_replan(sale, *, tramos=None, lines=None, reason: str, confirm_warnings: bool, user) -> PlanRevision`
  - Rutas: `sales/{id}/plan/preview/` y `sales/{id}/plan/` (POST, `sales.edit_plan`), `sales/{id}/plan/revisions/` (GET, `sales.view`).

Reglas: sólo se reemplazan ítems `pendiente` y la parte pendiente de los `parcial` (el ítem parcial queda `pagado` por lo ya pagado y su resto entra al reparto). Los tramos reparten sólo las cuotas; los adicionales pendientes se conservan salvo que vengan en `lines`. La suma nueva tiene que ser igual a lo pendiente. Con avisos y `confirm_warnings=False` → 409 con la lista. Exige motivo.

- [ ] **Step 1: Tests que fallan**

```python
def test_tramos_caso_canonico():
    # total de cuotas pendientes 17,914.30 en 35 fechas; tramos [Tramo(3, D("300")), Tramo(32, None)]
    # → 3 × 300.00, 31 × 531.70 y la última 531.60
def test_reacomodo_conserva_adicionales_pendientes(...): ...   # lo pendiente sigue en 25,414.30
def test_reacomodo_no_toca_items_pagados(...): ...
def test_item_parcial_se_cierra_y_su_resto_se_reparte(...): ...
def test_suma_distinta_da_400(...): ...
def test_tramos_que_cubren_mas_que_el_total_dan_400(...): ...  # 3 × 10,000
def test_aviso_si_termina_despues_de_la_entrega(...): ...      # 409 sin confirmar; 201 confirmando
def test_aviso_si_la_cuota_baja_del_minimo(...): ...
def test_guarda_revision_con_el_plan_anterior(...): ...        # version 1, previous_items con 35 cuotas
def test_segundo_reacomodo_es_version_2(...): ...
def test_exige_motivo_y_permiso(...): ...                      # 400 sin motivo; cajero 403
def test_no_se_reacomoda_venta_cancelada_ni_saldada(...): ...
def test_anular_tras_un_reacomodo(...): ...                    # el de Task 9: el dinero vuelve como pendiente repartible
```

Para anular un pago cuyos ítems ya fueron reemplazados: el monto de esas asignaciones se suma a un ítem `adicional` nuevo con fecha de hoy, y queda en `AuditLog`. Así el invariante de la suma se conserva.

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Correr con `--create-db` → PASS.
- [ ] **Step 5:** Commit.

### Task 11: Matriz de autorización y cierre

**Files:** Modify: `backend/tests/authz_cases.py`, `backend/tests/test_authz_matrix.py` (objetos `venta_activa`, `pago_venta`, `proyecto`; la matriz corre los casos de constructora con el módulo encendido), `backend/apps/constructora/tests/test_module.py`, `CLAUDE.md` de la raíz (sumar `apps.constructora` a la lista de apps).

- [ ] **Step 1:** Agregar un caso por cada ruta de escritura y uno de lectura por recurso a `CASES`, con su `EXPECTED` por persona según la tabla de la Task 2 y su `CODE`.
- [ ] **Step 2:** Test que recorre **todas** las rutas de `apps.constructora.urls` con el módulo apagado y exige 404 en cada una (se arma desde el `urlpatterns`, para que una ruta nueva no se escape).
- [ ] **Step 3:** Test: tenant con `["loans", "constructora"]` crea un préstamo y una venta al mismo cliente; tenant con sólo `["constructora"]` sigue respondiendo en `/api/constructora/`.
- [ ] **Step 4:** Correr la suite completa: `docker compose exec backend pytest --create-db -q`. Expected: línea base de la Task 0 más los tests nuevos, 0 fallos.
- [ ] **Step 5:** `docker compose exec backend python manage.py makemigrations --check --dry-run` → «No changes detected». Commit.
