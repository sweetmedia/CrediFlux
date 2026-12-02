# Constructora — Plan 2 de 3: API pública, prospectos, comisiones, impresos y avisos

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que la constructora publique su disponibilidad en su web con una clave, reciba solicitudes como prospectos, registre y pague comisiones de vendedores, imprima balance, estado y recibo en PDF y avise al comprador de cada pago.

**Architecture:** Todo vive en `apps.constructora`, encima del núcleo del Plan 1. Cada frente tiene su módulo de servicio (`public.py`, `leads.py`, `commissions.py`, `printouts.py`, `notifications.py`); las vistas sólo validan y delegan. La API pública es un urlconf aparte (`/api/public/v1/`) sin JWT: se autentica con la clave del tenant y abre CORS sólo a los orígenes que el tenant configure.

**Tech Stack:** Django + DRF, django-tenants, djmoney, django-cors-headers (señal `check_request_enabled`), reportlab 4.2.2 (ya instalado), Celery, plantillas de WhatsApp de `apps.communications`, pytest contra Postgres.

**Spec:** `docs/superpowers/specs/2026-11-30-constructora-design.md` (§6 Avisos e Impresos, §7 API pública, §11.4–11.6).

**Este plan no cubre:** el frontend (Plan 3), la página de ejemplo servida por CrediFlux (Plan 3), la migración desde SEANE, la conciliación bancaria y el efectivo en US$ (decisión pendiente de Juan).

## Global Constraints

- Rama `feat/constructora`, encima de a9264ce. Sin push ni merge.
- Todos los modelos heredan `UUIDModel` y `AuditModel`. Montos con `djmoney` (`max_digits=14, decimal_places=2`); nunca `float`; redondeo `ROUND_HALF_UP` a 2 decimales.
- Toda vista interna usa `permission_classes = [IsAuthenticated, ModuleEnabled.de('constructora'), ViewPermissionRequired]` (`PERMISSION_CLASSES` de `views.py`) con su `permission_codes` completo.
- Toda vista pública usa `authentication_classes = []` y `permission_classes = [ModuleEnabled.de('constructora'), HasPublicKey]`, en ese orden (módulo apagado → 404 antes de mirar la clave).
- La API pública nunca devuelve datos de compradores, ventas, montos cobrados ni distingue `bloqueada` de `vendida`. Los serializers públicos listan sus campos uno por uno (nunca `__all__`).
- Cada cambio de estado, cambio de monto, pago de comisión, rotación de clave y cambio de orígenes deja `AuditLog.log(...)` en la misma transacción.
- Todo monto impreso o enviado lleva el símbolo de su moneda: `US$ 1,000.00` o `RD$ 1,000.00`. Nunca «USD» suelto. Sin proyecto de por medio, RD$.
- La caja sólo recibe y entrega efectivo en RD$ (regla `efectivo_moneda` del Plan 1). No se cambia.
- `DIVISA_API_KEY` sólo en el entorno: nunca en el repo, fixtures, logs ni correos.
- `backend/media/` es salida de tests: no se agrega a git.
- Ningún envío (correo o WhatsApp) puede hacer fallar la operación que lo dispara: se encola con `transaction.on_commit` y el fallo se registra.
- Los tests no salen a la red: correo en memoria (`mail.outbox`), WhatsApp con `monkeypatch` sobre `apps.communications.meta_whatsapp.send_template`.
- Textos de error en español.
- Pruebas: `docker exec cf-constructora pytest <ruta relativa a backend/> -q`; tras migraciones nuevas, `--create-db`. La suite completa no baja de 3385 passed.
- Un commit por tarea, `feat(constructora): …` en español, con la línea `Co-Authored-By` del entorno.

## Decisiones que el spec dejó abiertas (tomadas aquí, con el criterio más conservador)

| # | Decisión |
|---|---|
| Q1 | La clave pública se guarda en claro (`pk_live_` + 32 hex): viaja en el JavaScript de la web del cliente, no es secreta. Hay una por tenant. Rotarla invalida la anterior al instante, sin período de gracia. |
| Q2 | Sin clave generada, toda la API pública da 401. Con la lista de orígenes vacía ningún navegador de terceros puede leerla (no salen cabeceras CORS); una llamada de servidor a servidor con la clave sí funciona. |
| Q3 | La API pública sólo muestra proyectos en estado `en_venta`. `planificado` y `cerrado` dan 404. |
| Q4 | Las URL de miniatura y plano son las firmadas de siempre y caducan (`MEDIA_SIGNED_URL_MAX_AGE`). La respuesta lleva `Cache-Control: no-store`: la web del cliente las pide en cada carga. |
| Q5 | Límites: 600/min por clave, 60/min por IP y 5 solicitudes/hora por IP. Se cambian por entorno. |
| Q6 | Anti-spam del POST: campo trampa `website`. El captcha queda para después. |
| Q7 | Una solicitud repetida (mismo proyecto, misma unidad y mismo teléfono o correo, con un prospecto `nuevo` de los últimos 10 minutos) responde 201 pero no crea otro prospecto ni vuelve a avisar. |
| Q8 | Se acepta la solicitud por una unidad que ya no está disponible: igual crea el prospecto. |
| Q9 | Permisos nuevos: `constructora.leads.view`, `constructora.leads.manage` y `constructora.commissions.view` para gerente; `constructora.commissions.manage` (cambiar monto, marcar ganada, pagar, cancelar) sólo dueño y admin. El cajero no recibe ninguno. |
| Q10 | Un prospecto se convierte al crear la venta con `lead` en el cuerpo. La unidad vendida debe ser del mismo proyecto del prospecto. No hay borrado de prospectos: se descartan. |
| Q11 | La comisión copia la regla del proyecto al crear la venta; cambiar la regla después no toca las comisiones ya creadas. Base del porcentaje: el precio pactado. `al_firmar` = los ítems `firma` del plan están pagados y la venta está activa (no existe un evento de firma). `al_saldar_inicial` = inicial saldado y sin depósitos por confirmar. |
| Q12 | Si se anula el pago que hizo ganar una comisión, la `ganada` vuelve a `pendiente`. La `pagada` no se toca: queda un `AuditLog` de advertencia. Cancelar la venta cancela la comisión `pendiente`; la `ganada` y la `pagada` se quedan como están. |
| Q13 | La comisión se paga en la moneda del proyecto. Por caja sólo si es RD$ y hay turno abierto; por banco, con una cuenta de la misma moneda. Una comisión en US$ sólo sale por banco. **Roza el efectivo en US$ pendiente de Juan.** |
| Q14 | Los PDF usan las rutas literales del spec (`sales/{id}/balance.pdf`, sin barra final) y reportlab. El recibo dice «Tasa BCRD del {fecha del pago}». |
| Q15 | El aviso al comprador sale al registrar el pago si entró a caja, y al confirmar el depósito si entró a banco. Anular un pago no avisa. |
| Q16 | El correo lleva el balance en PDF adjunto; el WhatsApp es sólo texto (las plantillas actuales no adjuntan). Canal por proyecto: `notify_channel`, por defecto `ambos`. Se puede apagar por venta. |
| Q17 | El correo sale de `DEFAULT_FROM_EMAIL` con `Reply-To` al correo del tenant (el SMTP por tenant no está cableado). |
| Q18 | Las plantillas de WhatsApp nuevas sólo se crean en la cuenta de Meta de los tenants con el módulo `constructora`. |
| Q19 | El aviso por falla de la tasa va al `ADMIN_EMAIL` de Constance, una vez al día como máximo, y sólo si no hay tasa o la última tiene más de 4 días. |

## Review Focus

1. **Clave válida con un `Origin` fuera de la lista** → la respuesta no lleva `Access-Control-Allow-Origin` y el preflight tampoco; el navegador la bloquea. → Task 3.
2. **Solicitud web enviada dos veces o por un bot** → un solo prospecto y un solo aviso; el campo trampa lleno responde 201 sin crear nada. → Task 4.
3. **Se anula el pago que hizo ganar una comisión** → la `ganada` vuelve a `pendiente`; la `pagada` se queda y deja auditoría. → Task 5.
4. **Plan de más de 120 líneas y nombres con `<b>` o `&`** → el PDF sale en varias páginas y no interpreta el marcado. → Task 6.
5. **Falla el correo o el WhatsApp, o el comprador no tiene correo ni teléfono** → el pago queda registrado y el intento queda como `fallido` u `omitido`. → Task 7.

---

## Estructura de archivos

```
backend/apps/constructora/
  models.py          # + ConstructoraSettings, Lead, Commission, SaleNotification; campos nuevos en Project y Sale
  validators.py      # validate_upload (planos y fotos)
  settings_api.py    # get_settings, rotate_public_key, normalize_origins
  public.py          # HasPublicKey, throttles, serializers y vistas públicas, receptor de CORS
  public_urls.py     # /api/public/v1/
  leads.py           # create_inquiry, convert_lead, notify_new_lead
  commissions.py     # create_for_sale, sync_commission, set_amount, pay_commission…
  printouts.py       # datos y render de balance, estado y recibo
  notifications.py   # notify_payment, send_balance
  tasks.py           # + notify_buyer_payment, notify_new_lead_task
  tests/ test_minors.py test_settings.py test_public_api.py test_leads.py
         test_commissions.py test_printouts.py test_notifications.py
backend/apps/communications/whatsapp_templates.py   # + module en TemplateSpec, 3 plantillas
backend/apps/cashbox/models.py                      # + categoría seller_commission
backend/apps/users/permissions_catalog.py           # + 4 códigos (65)
docs/constructora/api-publica.md                    # guía de integración
```

---

### Task 1: Menores diferidos que este plan necesita

**Files:**
- Create: `backend/apps/constructora/validators.py`, `backend/apps/constructora/tests/test_minors.py`
- Modify: `backend/apps/constructora/replan.py`, `backend/apps/constructora/serializers.py` (archivos de `UnitType`, `Unit`, `Project`), `backend/apps/constructora/tasks.py`

**Interfaces:**
- Produces:
  - Tras `apply_replan`, el ítem `entrega` tiene el `order` más alto de la venta y los `order` siguen siendo únicos.
  - `preview_replan(...)["lines"]` incluye la separación conservada: la suma de sus líneas es `sale.pending_total`.
  - `validate_upload(file, *, kind: str) -> None` — `kind='plano'`: extensiones `pdf, png, jpg, jpeg, webp`, máx. 10 MB, y un `.pdf` debe empezar por `%PDF`; `kind='foto'`: `png, jpg, jpeg, webp`, máx. 5 MB. Lanza `serializers.ValidationError`.
  - `fetch_reference_rate` avisa por correo según Q19 (clave de cache `constructora:rate_alert:<fecha>`), sin lanzar.

- [ ] **Step 1: Tests que fallan**

```python
def test_entrega_queda_al_final_tras_reacomodar(...):
    # venta canónica con 2 cuotas pagadas; apply_replan por tramos
    items = list(sale.items.order_by('order'))
    assert items[-1].kind == 'entrega'
    assert len({i.order for i in items}) == len(items)

def test_entrega_queda_al_final_tras_reacomodar_por_lineas(...): ...
def test_preview_lista_la_separacion_conservada(...):
    # separación sin pagar + reacomodo por líneas
    assert sum(D(l['amount']) for l in preview['lines']) == sale.pending_total

def test_plano_con_extension_no_permitida_da_400(...): ...      # .exe y .svg
def test_plano_pdf_que_no_es_pdf_da_400(...): ...               # contenido "hola" con nombre plano.pdf
def test_plano_de_mas_de_10_mb_da_400(...): ...
def test_foto_webp_valida_pasa(...): ...

def test_falla_de_tasa_sin_tasa_reciente_avisa_una_vez_al_dia(monkeypatch, public_schema):
    # fetch_divisa → None, sin ReferenceRate: 1 correo a config.ADMIN_EMAIL; segunda corrida: sigue 1
def test_falla_de_tasa_con_tasa_de_ayer_no_avisa(...): ...
def test_el_aviso_no_lleva_la_api_key(settings, ...):
    settings.DIVISA_API_KEY = 'secreto-123'; assert 'secreto-123' not in mail.outbox[0].body
```

- [ ] **Step 2:** Correr `apps/constructora/tests/test_minors.py` → FAIL.
- [ ] **Step 3:** Implementar. En `replan.py`, al final de aplicar, mover `entrega` a `max(order) + 1`.
- [ ] **Step 4:** Correr `apps/constructora` → PASS (los tests de reacomodo del Plan 1 siguen pasando).
- [ ] **Step 5:** Commit.

### Task 2: Configuración del módulo, campos de proyecto y permisos

**Files:**
- Create: `backend/apps/constructora/settings_api.py`, migración `0007` en `apps/constructora/migrations/`, migración de datos en `apps/users/migrations/` (mismo patrón que `0012_permisos_constructora.py`), `backend/apps/constructora/tests/test_settings.py`
- Modify: `backend/apps/constructora/{models,serializers,views,urls}.py`, `backend/apps/users/permissions_catalog.py`, `backend/apps/users/tests/test_roles_model.py` (61 → 65), `backend/apps/constructora/tests/test_module.py` (11 → 15 códigos)

**Interfaces:**
- Produces (modelos):
  - `ConstructoraSettings`: `public_key` (CharField 64, en blanco hasta la primera rotación), `public_key_rotated_at`, `allowed_origins` (JSON, lista), `inquiry_emails` (JSON, lista), `inquiry_phones` (JSON, lista). Una sola fila por tenant.
  - `Project` suma: `publish_price` (bool, True), `notify_channel` (`email`/`whatsapp`/`ambos`, por defecto `ambos`), `commission_enabled` (bool, False), `commission_type` (`porcentaje`/`fijo`, en blanco), `commission_value` (Decimal 14,2, null), `commission_earned_on` (`al_firmar`/`al_saldar_inicial`/`manual`, en blanco).
- Produces (servicios en `settings_api.py`):
  - `get_settings() -> ConstructoraSettings` (crea la fila si falta)
  - `rotate_public_key(user) -> str` — genera `pk_live_` + `secrets.token_hex(16)`, guarda y audita.
  - `normalize_origins(values: list[str]) -> list[str]` — cada origen es `http(s)://host[:puerto]`, sin ruta, sin `*`, en minúsculas, sin barra final, sin repetidos, máx. 20. Lanza `ValueError` con el origen malo.
- Produces (rutas, todas con `constructora.settings`): `settings/` (GET, PATCH de `allowed_origins`, `inquiry_emails`, `inquiry_phones`), `settings/rotate-key/` (POST; responde `{"public_key": "pk_live_…"}`).
- Produces (catálogo): `constructora.leads.view`, `constructora.leads.manage`, `constructora.commissions.view`, `constructora.commissions.manage` con los roles de Q9.
- Regla: los seis campos nuevos de `Project` sólo los cambia quien tiene `constructora.settings`; otro usuario con `projects.manage` que los mande recibe 403. Con `commission_enabled=True` son obligatorios tipo, valor > 0 y `commission_earned_on`; el porcentaje no pasa de 100.

- [ ] **Step 1: Tests que fallan**

```python
def test_catalogo_tiene_65_codigos_unicos(): ...
def test_defaults_de_los_permisos_nuevos():
    m, c = DEFAULT_ROLE_PERMISSIONS['manager'], DEFAULT_ROLE_PERMISSIONS['cashier']
    assert {'constructora.leads.view', 'constructora.leads.manage', 'constructora.commissions.view'} <= m
    assert 'constructora.commissions.manage' not in m
    assert not any(x.startswith(('constructora.leads', 'constructora.commissions')) for x in c)
def test_roles_de_sistema_existentes_reciben_los_codigos(...): ...     # la migración suma sin pisar

def test_settings_nace_sin_clave(auth_client, constructora_on):
    r = auth_client.get('/api/constructora/settings/')
    assert r.data['public_key'] == '' and r.data['allowed_origins'] == []
def test_rotar_genera_clave_y_la_anterior_cambia(...):
    # dos POST rotate-key/: claves distintas, ambas pk_live_ + 32 hex, AuditLog en cada una
def test_origenes_se_normalizan(...):
    # PATCH ["https://Martinsa.com.do/", "https://martinsa.com.do"] → ["https://martinsa.com.do"]
@pytest.mark.parametrize('malo', ['*', 'martinsa.com.do', 'https://a.com/ruta', 'ftp://a.com', 'https://*.a.com'])
def test_origen_invalido_da_400(malo, ...): ...
def test_mas_de_20_origenes_da_400(...): ...
def test_gerente_no_ve_ni_cambia_la_configuracion(...): ...            # 403 en GET, PATCH y rotate-key
def test_gerente_no_cambia_la_comision_del_proyecto(...): ...          # PATCH project commission_enabled → 403
def test_gerente_si_cambia_el_nombre_del_proyecto(...): ...            # 200
def test_comision_encendida_exige_tipo_valor_y_momento(...): ...       # 400 por cada faltante
def test_porcentaje_mayor_que_100_da_400(...): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Correr `apps/constructora apps/users/tests tests/test_authz_matrix.py --create-db` → PASS.
- [ ] **Step 5:** Commit.

### Task 3: API pública de disponibilidad

**Files:**
- Create: `backend/apps/constructora/public.py`, `backend/apps/constructora/public_urls.py`, `backend/apps/constructora/tests/test_public_api.py`
- Modify: `backend/config/urls.py` (`path('api/public/v1/', include('apps.constructora.public_urls'))`), `backend/config/settings/base.py` (tasas de throttle), `backend/apps/constructora/apps.py` (conectar el receptor de CORS en `ready`)

**Interfaces:**
- Consumes: `get_settings()` (Task 2), `signed_media_url(name, schema)` de `apps/core/media.py`, `client_network_key(request)` de `apps/core/net.py`.
- Produces:
  - `HasPublicKey(BasePermission)` — lee `X-CrediFlux-Key`; sin cabecera, sin clave configurada o distinta (`hmac.compare_digest`) lanza `NotAuthenticated`/`AuthenticationFailed` → 401 con `{"detail": "Clave pública inválida."}`.
  - `PublicKeyThrottle` (scope `public_api_key`, identidad: schema del tenant), `PublicIPThrottle` (scope `public_api_ip`), `PublicInquiryThrottle` (scope `public_inquiry_ip`); las dos últimas usan `client_network_key`. Tasas por defecto de Q5 en `DEFAULT_THROTTLE_RATES`, leídas en cada petición (como `TenantRegistrationThrottle`).
  - `cors_allows_public_api(sender, request, **kwargs) -> bool` — receptor de `corsheaders.signals.check_request_enabled`: True sólo si la ruta empieza por `/api/public/v1/`, `request.tenant` tiene el módulo y el `Origin` está en `allowed_origins`.
  - `PublicBaseView(APIView)` — base con autenticación, permisos y throttles de Global Constraints y `Cache-Control: no-store`. La usa Task 4.
  - Rutas: `GET projects/` y `GET projects/<code>/units/` (el `code` no distingue mayúsculas).

Formato de las respuestas (estos campos y ninguno más):

```json
// GET projects/
[{"code": "GAB3", "name": "Residencial Gabriel III", "location": "…", "currency": "USD",
  "delivery_date": "2029-12-01", "photo_url": "http://…/media/s/…/", "units_total": 72, "units_available": 41}]

// GET projects/GAB3/units/
{"project": { …igual que arriba… },
 "units": [{"id": "uuid", "building": "Edificio 3", "floor": 3, "number": "302", "type": "Tipo A · 2 hab",
            "area_m2": "96.40", "bedrooms": 2, "bathrooms": "2.0", "status": "disponible",
            "price": "133894.00", "currency": "USD", "thumbnail_url": "…", "floor_plan_url": "…"}]}
```

`status` es `disponible` o `no_disponible`. `price` es `null` si `publish_price` es False. `thumbnail_url` es la foto de la unidad o, si no tiene, la miniatura del tipo; `floor_plan_url` usa `effective_floor_plan`. Las URL son absolutas (`request.build_absolute_uri`) o `null`.

- [ ] **Step 1: Tests que fallan**

```python
KEY = {'HTTP_X_CREDIFLUX_KEY': clave}
def test_sin_clave_da_401(api_client, constructora_on): ...
def test_clave_incorrecta_da_401(...): ...
def test_sin_clave_generada_todo_da_401(...): ...                   # ni la cadena vacía pasa
def test_clave_de_otro_tenant_da_401(other_tenant, ...): ...        # la clave de otro schema no abre este host
def test_modulo_apagado_da_404_aun_con_clave(...): ...
def test_jwt_no_sirve_de_clave(auth_client, ...): ...               # usuario autenticado sin cabecera → 401
def test_lista_solo_proyectos_en_venta(...): ...                    # planificado y cerrado fuera; units/ de ellos 404
def test_codigo_no_distingue_mayusculas(...): ...                   # projects/gab3/units/ → 200
def test_campos_exactos_de_la_unidad(...):
    assert set(r.data['units'][0]) == {'id', 'building', 'floor', 'number', 'type', 'area_m2', 'bedrooms',
        'bathrooms', 'status', 'price', 'currency', 'thumbnail_url', 'floor_plan_url'}
def test_bloqueada_y_vendida_salen_como_no_disponible(...): ...
def test_no_sale_ningun_dato_del_comprador(...):
    # venta activa de «Laura Méndez», cédula y pagos: nada de eso aparece en el JSON serializado
def test_precio_oculto_si_el_proyecto_no_publica(...): ...          # price None, currency presente
def test_miniatura_cae_al_tipo_y_plano_al_efectivo(...): ...
def test_unidades_no_hace_n_mas_1(django_assert_max_num_queries, ...): ...   # ≤ 6 consultas con 40 unidades
def test_respuesta_lleva_no_store(...): ...

def test_origen_permitido_recibe_cors(...):
    r = api_client.get(url, HTTP_ORIGIN='https://martinsa.com.do', **KEY)
    assert r['Access-Control-Allow-Origin'] == 'https://martinsa.com.do'
def test_origen_fuera_de_la_lista_no_recibe_cors(...):              # Review Focus 1
    assert 'Access-Control-Allow-Origin' not in r
def test_preflight_de_origen_permitido(...):
    # OPTIONS con Access-Control-Request-Method: GET y Access-Control-Request-Headers: x-crediflux-key
    # → Allow-Origin presente y x-crediflux-key en Access-Control-Allow-Headers
def test_preflight_de_origen_fuera_de_la_lista(...): ...            # sin Allow-Origin
def test_origen_de_la_lista_no_abre_la_api_interna(...): ...        # GET /api/constructora/projects/ sin CORS
def test_throttle_por_ip(settings, ...): ...                        # tasa 2/minute con override → tercer GET 429
def test_solo_get(...): ...                                         # POST projects/ → 405
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar. `x-crediflux-key` se suma a `CORS_ALLOW_HEADERS` (partiendo de `corsheaders.defaults.default_headers`).
- [ ] **Step 4:** Correr `apps/constructora` → PASS.
- [ ] **Step 5:** Commit.

### Task 4: Prospectos

**Files:**
- Create: `backend/apps/constructora/leads.py`, migración `0008`, `backend/apps/constructora/tests/test_leads.py`, `docs/constructora/api-publica.md`
- Modify: `backend/apps/constructora/{models,serializers,views,urls,public,public_urls,sales,tasks,admin}.py`, `backend/apps/communications/whatsapp_templates.py`, `backend/apps/communications/whatsapp_template_service.py`, `backend/tests/factories.py` (`LeadFactory`)

**Interfaces:**
- Consumes: `PublicBaseView`, `PublicInquiryThrottle` (Task 3); `get_settings()` (Task 2); `create_sale` (Plan 1); `send_template(tenant, key, to_phone, values, …)` de `whatsapp_template_service`.
- Produces (modelo `Lead`): `project` (PROTECT), `unit` (SET_NULL, opcional), `name` (150), `phone` (30), `email`, `message` (texto, máx. 1000), `source` (`web`/`oficina`/`whatsapp`/`otro`), `origin` (255; el `Origin` de la petición web), `status` (`nuevo`/`contactado`/`convertido`/`descartado`), `assigned_to` (usuario, opcional), `sale` (FK a `Sale`, SET_NULL, opcional), `contacted_at`, `discard_reason`.
- Produces (servicios en `leads.py`):
  - `create_inquiry(*, project, unit, name, phone, email, message, origin) -> Lead | None` — aplica Q7 (devuelve `None` si es repetida); si crea, encola el aviso con `transaction.on_commit`.
  - `convert_lead(lead, sale, user) -> None` — exige estado `nuevo` o `contactado` y mismo proyecto (Q10); lanza `LeadError`.
  - `notify_new_lead(lead) -> dict` — correo a `inquiry_emails` (si la lista está vacía, a `tenant.email`) y plantilla `prospecto_nuevo` a cada teléfono de `inquiry_phones`; devuelve `{"emails": n, "whatsapp": n}`; nunca lanza.
  - `class LeadError(ValueError)`
- Produces (tarea): `constructora.notify_new_lead(lead_id, tenant_schema)`.
- Produces (`create_sale`): parámetro nuevo `lead=None`; si viene, llama a `convert_lead` dentro de la misma transacción. `SaleCreateSerializer` acepta `lead` (id).
- Produces (WhatsApp): `TemplateSpec.module: Optional[str] = None`; `sync_tenant_templates` salta las plantillas cuyo `module` el tenant no tiene (Q18). Plantilla nueva, con `module='constructora'`:
  - `prospecto_nuevo`: `Nueva solicitud en {{1}}: {{2}} pidió información de {{3}}. Teléfono: {{4}}. Revísela en la lista de prospectos.` — ejemplo `('Residencial Gabriel III', 'Miguel Rosario', 'Edificio 2 · 502', '829-555-0142')`.
  - Los valores que vienen del público se limpian antes de enviarlos: espacios y saltos colapsados, máx. 60 caracteres.
- Produces (rutas internas): `leads/` (GET `leads.view`; POST `leads.manage`, crea a mano con `source` por defecto `oficina` y sin aviso), `leads/{id}/` (GET; PATCH `leads.manage`). Sin DELETE (405). Filtros: `status`, `project`, `assigned_to`, `search` (nombre, teléfono, correo).
- Produces (ruta pública): `POST projects/<code>/inquiries/` → 201 `{"detail": "Solicitud recibida."}` (nunca devuelve el id del prospecto).

Reglas del POST público: `name` obligatorio; hace falta `phone` o `email`; `phone` sólo admite dígitos, `+`, espacios, guiones y paréntesis, con al menos 7 dígitos; `unit` es opcional y, si viene, debe ser un id de unidad de ese proyecto (si no, 400); campo trampa `website` lleno → 201 sin crear nada (Q6).

Reglas del PATCH interno: `status` sólo cambia entre `nuevo`, `contactado` y `descartado` (`convertido` sólo lo pone la venta); pasar a `contactado` fija `contacted_at`; pasar a `descartado` exige `discard_reason`; un prospecto `convertido` no se edita (400). Cada cambio de estado deja `AuditLog`.

- [ ] **Step 1: Tests que fallan**

```python
def test_solicitud_crea_prospecto_y_avisa(api_client, constructora_on, django_capture_on_commit_callbacks, mailoutbox):
    with django_capture_on_commit_callbacks(execute=True):
        r = api_client.post(url, {'name': 'Miguel Rosario', 'phone': '829-555-0142', 'unit': str(unit.id),
                                  'message': 'Me interesa'}, format='json', HTTP_ORIGIN='https://martinsa.com.do', **KEY)
    assert r.status_code == 201 and r.data == {'detail': 'Solicitud recibida.'}
    lead = Lead.objects.get(); assert (lead.status, lead.source, lead.origin) == ('nuevo', 'web', 'https://martinsa.com.do')
    assert len(mailoutbox) == 1 and 'Miguel Rosario' in mailoutbox[0].body
def test_solicitud_no_crea_cliente_ni_venta_ni_bloquea_la_unidad(...): ...
def test_solicitud_repetida_no_duplica_ni_reavisa(...): ...          # Review Focus 2: 201, 1 lead, 1 correo
def test_misma_persona_otra_unidad_si_crea(...): ...
def test_campo_trampa_lleno_responde_201_sin_crear(...): ...         # Review Focus 2
def test_sin_telefono_ni_correo_da_400(...): ...
def test_telefono_con_letras_da_400(...): ...
def test_unidad_de_otro_proyecto_da_400(...): ...
def test_unidad_vendida_igual_crea_prospecto(...): ...               # Q8
def test_mensaje_de_mas_de_1000_da_400(...): ...
def test_sin_clave_da_401_y_no_crea(...): ...
def test_throttle_de_solicitudes(settings, ...): ...                 # tasa 2/hour → tercera 429
def test_falla_del_correo_no_rompe_la_solicitud(monkeypatch, ...): ...   # send lanza → 201 y el lead existe
def test_aviso_por_whatsapp_a_los_telefonos_configurados(monkeypatch, ...):
    # inquiry_phones=['8095550100'], plantilla aprobada: meta send_template recibe 4 parámetros
def test_nombre_con_saltos_de_linea_se_limpia_para_whatsapp(...): ...
def test_sin_correos_configurados_avisa_al_correo_del_tenant(...): ...
def test_plantilla_de_constructora_no_se_sincroniza_sin_el_modulo(monkeypatch, ...): ...   # Q18

def test_gerente_lista_y_edita_cajero_no(...): ...                   # cajero 403
def test_crear_a_mano_no_avisa(...): ...
def test_pasar_a_contactado_fija_la_fecha(...): ...
def test_descartar_exige_motivo(...): ...
def test_convertido_no_se_pone_a_mano(...): ...                      # PATCH status=convertido → 400
def test_no_hay_delete(...): ...                                     # 405
def test_venta_con_lead_lo_convierte(...):
    # POST sales/ con lead: lead.status == 'convertido' y lead.sale == venta
def test_lead_de_otro_proyecto_da_400_y_no_crea_la_venta(...): ...
def test_lead_ya_convertido_da_400(...): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Escribir `docs/constructora/api-publica.md`: cómo obtener la clave y registrar los orígenes, los tres endpoints con sus campos, los códigos de error (401, 404, 429), que las URL de imágenes caducan (Q4) y un ejemplo completo en HTML + `fetch` que pinta las unidades y envía una solicitud.
- [ ] **Step 5:** Correr `apps/constructora apps/communications --create-db` → PASS.
- [ ] **Step 6:** Commit.

### Task 5: Comisiones

**Files:**
- Create: `backend/apps/constructora/commissions.py`, migración `0009`, migración de `apps/cashbox` (sólo `choices`), `backend/apps/constructora/tests/test_commissions.py`
- Modify: `backend/apps/constructora/{models,serializers,views,urls,sales,admin}.py`, `backend/apps/cashbox/models.py`, `backend/tests/factories.py` (`CommissionFactory`)

**Interfaces:**
- Consumes: campos de comisión de `Project` (Task 2); `refresh_sale_status`, `cancel_sale`, `create_sale`, `separation_confirmed` de `sales.py`; `find_open_session`, `CashMovement`, `BankAccount`, `BankMovement`.
- Produces (modelo `Commission`): `sale` (OneToOne, PROTECT, `related_name='commission'`), `seller`, `kind` (`porcentaje`/`fijo`), `value` (Decimal 14,2), `base` (Money: precio pactado), `amount` (Money, moneda del proyecto), `amount_edited` (bool), `earned_on` (`al_firmar`/`al_saldar_inicial`/`manual`), `status` (`pendiente`/`ganada`/`pagada`/`cancelada`), `earned_at`, `paid_at` (fecha), `paid_reference`, `paid_destination` (`caja`/`banco`), `bank_account`, `cash_movement`, `bank_movement`, `paid_by`, `cancel_reason`. `CheckConstraint(amount > 0)`.
- Produces (cashbox): categoría `('seller_commission', 'Comisión de vendedor')` en `CashMovement.category` y en `BankMovement.category`.
- Produces (servicios en `commissions.py`):
  - `commission_amount(*, kind: str, value: Decimal, price: Decimal) -> Decimal` (puro)
  - `create_for_sale(sale, user) -> Commission | None` — `None` si el proyecto no tiene la comisión encendida.
  - `condition_met(commission) -> bool` — Q11.
  - `sync_commission(sale, user=None) -> None` — `pendiente`→`ganada` si se cumple; `ganada`→`pendiente` si dejó de cumplirse y la regla no es `manual`; `pagada` que dejó de cumplirse: sólo `AuditLog` (Q12). Sin comisión, no hace nada.
  - `mark_earned(commission, user) -> None` — sólo regla `manual` y estado `pendiente`.
  - `set_amount(commission, amount: Decimal, *, reason: str, user) -> None` — sólo `pendiente` o `ganada`; exige motivo; audita monto viejo y nuevo.
  - `pay_commission(commission, *, destination, bank_account, reference: str, date, user) -> None` — sólo `ganada`; Q13.
  - `cancel_commission(commission, *, reason: str, user) -> None` — sólo `pendiente` o `ganada`.
  - `class CommissionError(ValueError)` con `code` (`estado`, `efectivo_moneda`, `sin_turno`, `cuenta`, `moneda_cuenta`, `regla`, `motivo`).
- Produces (ganchos): `create_sale` llama a `create_for_sale`; `refresh_sale_status` termina llamando a `sync_commission`; `cancel_sale` cancela la comisión `pendiente` con motivo «Venta cancelada».
- Produces (rutas): `commissions/` (GET, `commissions.view`; filtros `status`, `seller`, `project`, `from` y `to` sobre la fecha de separación de la venta), `commissions/summary/` (GET), `commissions/{id}/` (GET; PATCH `{amount, reason}` con `commissions.manage`), `commissions/{id}/earn/`, `commissions/{id}/pay/`, `commissions/{id}/cancel/` (POST, `commissions.manage`).

`summary/` agrupa por vendedor **y moneda** (nunca suma US$ con RD$):

```json
[{"seller": "uuid", "seller_name": "Carlos Tejada", "currency": "USD",
  "pendiente": {"count": 1, "amount": "3050.00"}, "ganada": {"count": 1, "amount": "2900.00"},
  "pagada": {"count": 2, "amount": "5677.88"}}]
```

- [ ] **Step 1: Tests que fallan**

```python
def test_monto_por_porcentaje_y_fijo():
    assert commission_amount(kind='porcentaje', value=D('2'), price=D('133894.00')) == D('2677.88')
    assert commission_amount(kind='fijo', value=D('1500'), price=D('189600.00')) == D('1500.00')
def test_venta_en_proyecto_sin_comision_no_crea(...): ...
def test_venta_crea_comision_pendiente_con_la_regla_copiada(...): ...   # amount 2677.88 USD, seller = vendedor
def test_cambiar_la_regla_del_proyecto_no_toca_la_comision(...): ...
def test_al_firmar_se_gana_cuando_la_firma_esta_pagada_y_la_venta_activa(...):
    # separación pagada: sigue pendiente; firma pagada: ganada con earned_at
def test_al_firmar_con_deposito_de_separacion_sin_confirmar_sigue_pendiente(...): ...
def test_al_saldar_inicial_se_gana_al_saldar(...): ...
def test_al_saldar_con_deposito_sin_confirmar_sigue_pendiente(...): ...
def test_regla_manual_no_se_gana_sola(...): ...
def test_earn_solo_con_regla_manual(...): ...                        # otra regla → 400 code 'regla'
def test_anular_el_pago_devuelve_la_ganada_a_pendiente(...): ...     # Review Focus 3
def test_anular_el_pago_no_toca_la_pagada_y_deja_auditoria(...): ... # Review Focus 3
def test_cancelar_la_venta_cancela_la_pendiente(...): ...
def test_cancelar_la_venta_no_toca_la_ganada(...): ...
def test_cambiar_monto_exige_motivo_y_audita(...): ...               # amount_edited True; changes con viejo y nuevo
def test_cambiar_monto_a_cero_da_400(...): ...
def test_no_se_cambia_el_monto_de_una_pagada(...): ...
def test_pagar_por_banco_crea_salida(...):
    # cuenta en USD: BankMovement outflow, seller_commission, 2677.88; status pagada, paid_at, paid_reference
def test_pagar_por_caja_en_pesos_crea_salida_en_el_turno(...): ...   # proyecto en DOP
def test_pagar_por_caja_comision_en_dolares_da_400(...): ...         # code efectivo_moneda (Q13)
def test_pagar_por_caja_sin_turno_da_400(...): ...
def test_pagar_con_cuenta_de_otra_moneda_da_400(...): ...
def test_pagar_una_pendiente_da_400(...): ...
def test_pagar_dos_veces_no_duplica_la_salida(...): ...              # segunda 400; un solo movimiento
def test_gerente_ve_pero_no_paga(...): ...                           # GET 200; pay, earn, cancel y PATCH 403
def test_cajero_no_ve_comisiones(...): ...
def test_resumen_separa_por_moneda(...): ...                         # un vendedor con ventas en USD y DOP → 2 filas
def test_resumen_filtra_por_fechas(...): ...
def test_lista_no_hace_n_mas_1(django_assert_max_num_queries, ...): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar. `pay_commission` toma la comisión con `select_for_update`.
- [ ] **Step 4:** Correr `apps/constructora apps/cashbox --create-db` → PASS.
- [ ] **Step 5:** Commit.

### Task 6: Impresos PDF

**Files:**
- Create: `backend/apps/constructora/printouts.py`, `backend/apps/constructora/tests/test_printouts.py`
- Modify: `backend/apps/constructora/{views,urls}.py`

**Interfaces:**
- Consumes: modelos del Plan 1; `Tenant` (membrete: `logo`, `business_name`, `tax_id`, `address`, `city`, `phone`, `email`). Referencia visual: `../CrediFlux-v2-design/design-prototypes/print-sale-balance.html` y `print-sale-statement.html`; patrón de reportlab: `apps/loans/reports.py`.
- Produces (puros, en `printouts.py`):
  - `fmt_money(amount: Decimal, currency: str) -> str` — `'US$ 1,000.00'`, `'RD$ 1,000.00'`.
  - `item_label(item, total_cuotas: int, n: int) -> str` — `Separación`, `Firma`, `Pago adicional`, `Cuota 3 / 40`, `Entrega`.
  - `ordered_items(sale) -> list[PlanItem]` — cobrables por `(due_date, order)` y `entrega` al final.
  - `balance_data(sale, *, today: date) -> dict` — `summary` (`paid`, `paid_pct`, `pending`, `overdue_amount`, `overdue_count`, `next` = `{label, due_date, amount}` o `None`) y `rows` (`due_date`, `label`, `amount`, `receipts`: números de los pagos no anulados aplicados, `remaining`: lo que falta del inicial después de esa fila, `status`: `Pagado`/`Parcial`/`Atrasado`/`''`). La fila `entrega` no tiene `remaining` ni estado.
  - `statement_data(sale, *, today: date) -> dict` — `rows` de pagos no anulados por fecha (`date`, `number`, `concept`, `method`, `received`: texto en la moneda recibida, `rate`: texto o `'—'`, `applied`, `balance`: precio pactado menos lo aplicado acumulado, `unconfirmed`: bool), `totals` (`applied`, `balance`), `upcoming` (los 3 próximos pendientes) y `summary` (`price`, `paid`, `payments_count`, `pending`, `total_balance` = pendiente del inicial + saldo a la entrega).
  - `receipt_data(payment) -> dict` — `received`, `method`, `destination`, `reference`, `rate_line` (`'Tasa BCRD del 02/03/2026: 62.5000'` si `rate_source == 'bcrd'` y no fue editada; `'Tasa aplicada: 62.5000'` en otro caso; `None` con la misma moneda), `applied`, `allocations` (`label`, `amount`), `pending_after`, `voided` (bool) y `void_reason`.
- Produces (render): `render_balance(sale, *, today, user) -> bytes`, `render_statement(sale, *, today, user) -> bytes`, `render_receipt(payment, *, user) -> bytes`. Carta, membrete del tenant, pie «Generado el … por …» y «Página n de N». Todo texto que venga de datos pasa por `xml.sax.saxutils.escape` antes de llegar a `Paragraph`. El recibo anulado lleva «ANULADO» visible.
- Produces (rutas, `constructora.sales.view`, definidas con `path` antes del router): `sales/<uuid:pk>/balance.pdf`, `sales/<uuid:pk>/statement.pdf`, `payments/<uuid:pk>/receipt.pdf`. `Content-Type: application/pdf`; `inline` por defecto y `attachment` con `?download=1`; nombres `balance-VT-2025-0042.pdf`, `estado-VT-2025-0042.pdf`, `recibo-PV-2026-000001.pdf`.

«Atrasado» es un ítem cobrable con pendiente > 0 y `due_date < today`. `entrega` nunca se atrasa ni cuenta en lo pendiente.

- [ ] **Step 1: Tests que fallan**

```python
def test_fmt_money():
    assert fmt_money(D('1000'), 'USD') == 'US$ 1,000.00' and fmt_money(D('31990'), 'DOP') == 'RD$ 31,990.00'
def test_balance_del_caso_canonico(...):
    # venta canónica (133,894.00; inicial 33,473.50) con separación, firma y 5 cuotas pagadas; today = 2026-04-10
    d = balance_data(sale, today=date(2026, 4, 10))
    assert d['rows'][0]['label'] == 'Separación' and d['rows'][0]['remaining'] == D('32473.50')
    assert d['rows'][-1]['label'] == 'Entrega' and d['rows'][-1]['amount'] == D('100420.50')
    assert d['summary']['overdue_count'] == 1 and d['summary']['overdue_amount'] == D('511.84')
    assert d['summary']['paid'] + d['summary']['pending'] == D('33473.50')
def test_cuota_parcial_vencida_sale_atrasada_y_la_futura_no(...): ...
def test_entrega_vencida_no_cuenta_como_atraso(...): ...
def test_recibos_de_la_fila_no_incluyen_pagos_anulados(...): ...
def test_tras_un_reacomodo_las_filas_van_por_fecha_y_la_entrega_al_final(...): ...
def test_cuotas_se_numeran_n_de_total(...): ...                      # 'Cuota 1 / 40' … 'Cuota 40 / 40'
def test_estado_muestra_la_conversion_del_pago_en_pesos(...):
    # pago de RD$ 31,990.00 a 62.5000 → row['received'] == 'RD$ 31,990.00', row['rate'] == '62.5000', applied 511.84
def test_estado_saldo_baja_con_cada_pago_y_total_incluye_la_entrega(...): ...
def test_estado_marca_el_deposito_sin_confirmar(...): ...
def test_recibo_misma_moneda_no_lleva_tasa(...): ...                 # rate_line is None
def test_recibo_con_tasa_bcrd_y_con_tasa_editada(...): ...
def test_recibo_anulado_lo_dice(...): ...
def test_ningun_impreso_dice_usd_suelto(...): ...                    # ni 'USD' ni 'DOP' en los textos de data
def test_pdf_del_balance_responde_inline(auth_client, constructora_on, ...):
    r = auth_client.get(f'/api/constructora/sales/{sale.id}/balance.pdf')
    assert r.status_code == 200 and r['Content-Type'] == 'application/pdf'
    assert r.content.startswith(b'%PDF') and r['Content-Disposition'].startswith('inline')
def test_download_1_lo_baja_como_adjunto(...): ...
def test_estado_y_recibo_responden_pdf(...): ...
def test_plan_de_150_lineas_sale_en_varias_paginas(...): ...         # Review Focus 4: b'/Count' ≥ 2 páginas, sin excepción
def test_nombre_con_marcado_no_se_interpreta(...):                   # Review Focus 4
    # cliente '<b>Ana</b> & <img src="file:///etc/passwd"/>': Paragraph recibe '&lt;b&gt;Ana' (mock con wraps)
def test_venta_sin_logo_ni_rnc_del_tenant_igual_imprime(...): ...
def test_cajero_imprime_y_viewer_no(...): ...                        # 200 / 403
def test_pdf_con_modulo_apagado_da_404(...): ...
def test_pdf_de_venta_inexistente_da_404(...): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar los datos puros y pasar sus tests.
- [ ] **Step 4:** Implementar el render y las rutas. Correr `apps/constructora` → PASS.
- [ ] **Step 5:** Abrir una vez cada PDF generado para la venta canónica (guardarlos en el scratchpad con un script de shell de Django) y comprobar a ojo que el membrete, las tablas y los totales se leen y no se enciman.
- [ ] **Step 6:** Commit.

### Task 7: Avisos al comprador

**Files:**
- Create: `backend/apps/constructora/notifications.py`, migración `0010`, `backend/apps/constructora/tests/test_notifications.py`
- Modify: `backend/apps/constructora/{models,serializers,views,urls,payments,tasks,admin}.py`, `backend/apps/communications/whatsapp_templates.py`

**Interfaces:**
- Consumes: `render_balance`, `balance_data`, `fmt_money` (Task 6); `Project.notify_buyer` (Plan 1) y `Project.notify_channel` (Task 2); `TemplateSpec.module` y `send_template` (Task 4); `register_payment`, `confirm_deposit` (Plan 1).
- Produces (modelos): `Sale.notify_buyer` (bool, True); `SaleNotification`: `sale`, `payment` (opcional), `kind` (`pago`/`balance`), `channel` (`email`/`whatsapp`), `status` (`enviado`/`fallido`/`omitido`), `to` (255), `detail` (texto: por qué falló o se omitió).
- Produces (servicios en `notifications.py`):
  - `channels_for(sale) -> list[str]` — `[]` si el proyecto o la venta tienen el aviso apagado; si no, según `notify_channel`.
  - `notify_payment(payment) -> list[SaleNotification]` — un registro por canal. Correo: asunto `Recibimos su pago — {unidad}`, cuerpo con el monto recibido, el recibo y lo que falta, balance en PDF adjunto, `Reply-To` del tenant (Q17). WhatsApp: plantilla `venta_pago_recibido`. Sin correo o sin teléfono del cliente, sin credenciales o con la plantilla sin aprobar → `omitido` con el motivo. Excepción al enviar → `fallido` con el error; nunca lanza.
  - `send_balance(sale, *, channels: list[str] | None, user) -> list[SaleNotification]` — envío a mano del balance (plantilla `venta_balance`); ignora los interruptores de aviso automático, pero no los datos que falten.
  - `queue_payment_notice(payment) -> None` — `transaction.on_commit` → tarea.
- Produces (tarea): `constructora.notify_buyer_payment(payment_id, tenant_schema)`.
- Produces (ganchos, Q15): `register_payment` llama a `queue_payment_notice` si el destino es `caja`; `confirm_deposit`, al confirmar. `void_payment` no avisa. Un pago anulado antes de que corra la tarea no se avisa.
- Produces (plantillas, `module='constructora'`):
  - `venta_pago_recibido`: `Hola {{1}}, {{2}} confirma que recibió su pago de {{3}} el {{4}} para la unidad {{5}}. Número de recibo: {{6}}. Le falta {{7}} del inicial. Gracias por su pago.` — ejemplo `('Laura', 'Constructora Ejemplo', 'US$ 511.84', '30 de abril de 2026', 'Gabriel III · Ed. 3 · 302', 'PV-2026-000007', 'US$ 24,902.46')`.
  - `venta_balance`: `Hola {{1}}, {{2}} le informa el balance de su unidad {{3}}: ha pagado {{4}} del inicial y le falta {{5}}. Puede pedirnos el detalle por este medio.` — ejemplo `('Laura', 'Constructora Ejemplo', 'Gabriel III · Ed. 3 · 302', 'US$ 8,059.20', 'US$ 25,414.30')`.
- Produces (rutas): `sales/{id}/notifications/` (GET, `sales.view`), `sales/{id}/send-balance/` (POST `{channels?}`, `payments.create`; responde los registros creados), `sales/{id}/notify-buyer/` (POST `{enabled: bool}`, `sales.create`; audita).

- [ ] **Step 1: Tests que fallan**

```python
def test_pago_en_caja_avisa_por_correo_con_el_balance_adjunto(..., django_capture_on_commit_callbacks, mailoutbox):
    assert len(mailoutbox) == 1
    m = mailoutbox[0]; assert m.to == [customer.email] and m.reply_to == [tenant.email]
    assert m.attachments[0][0] == f'balance-{sale.number}.pdf' and m.attachments[0][1].startswith(b'%PDF')
    assert 'US$ 511.84' in m.body and 'USD' not in m.body
    assert SaleNotification.objects.get(channel='email').status == 'enviado'
def test_pago_a_banco_no_avisa_hasta_confirmar(...): ...             # Q15: 0 correos; tras confirm-deposit, 1
def test_anular_no_avisa(...): ...
def test_pago_anulado_antes_de_la_tarea_no_avisa(...): ...
def test_proyecto_con_aviso_apagado_no_envia_ni_registra(...): ...
def test_venta_con_aviso_apagado_no_envia(...): ...
def test_canal_solo_whatsapp_no_manda_correo(monkeypatch, ...): ...
def test_whatsapp_envia_la_plantilla_con_7_valores(monkeypatch, ...):
    # values[2] == 'US$ 511.84', values[6] empieza por 'US$ '
def test_pago_en_pesos_a_proyecto_en_dolares_muestra_las_dos_monedas(...):
    # cuerpo del correo con 'RD$ 31,990.00' recibido y lo que falta en 'US$ '
def test_cliente_sin_telefono_queda_omitido(...): ...                # Review Focus 5
def test_whatsapp_sin_credenciales_queda_omitido(...): ...
def test_plantilla_sin_aprobar_queda_omitida(...): ...
def test_falla_del_correo_queda_fallido_y_el_pago_existe(monkeypatch, ...): ...   # Review Focus 5
def test_falla_de_meta_queda_fallido(monkeypatch, ...): ...
def test_el_error_del_aviso_no_tumba_la_peticion_del_pago(...): ...  # POST payments → 201
def test_enviar_balance_a_mano_aunque_el_aviso_este_apagado(...): ...
def test_enviar_balance_solo_por_un_canal(...): ...                  # channels=['email']
def test_canal_desconocido_da_400(...): ...
def test_cajero_envia_balance_viewer_no(...): ...
def test_apagar_el_aviso_de_una_venta_audita(...): ...
def test_lista_de_avisos_de_la_venta(...): ...
```

- [ ] **Step 2:** Correr → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Correr `apps/constructora apps/communications --create-db` → PASS (los tests de pagos y anulación del Plan 1 siguen pasando sin tocarlos, salvo los que cuenten correos).
- [ ] **Step 5:** Commit.

### Task 8: Matriz de autorización, barrido del módulo y cierre

**Files:** Modify: `backend/tests/authz_cases.py`, `backend/tests/test_authz_matrix.py` (objetos `prospecto`, `comision`), `backend/apps/constructora/tests/test_module.py`, `CLAUDE.md` de la raíz, `.env.production.example` (tasas de throttle de la API pública).

- [ ] **Step 1:** Agregar a `CASES` un caso por cada ruta nueva de escritura y uno de lectura por recurso (`settings`, `settings/rotate-key`, `leads` leer/crear/editar, `commissions` leer/resumen/editar/earn/pay/cancel, los tres PDF, `notifications`, `send-balance`, `notify-buyer`), con su `EXPECTED` por persona según Q9 y la tabla del Plan 1, y su código.
- [ ] **Step 2:** Extender el barrido de `test_module.py`: (a) las rutas nuevas de `apps.constructora.urls` entran solas; comprobar que el conteo subió; (b) toda ruta de `apps.constructora.public_urls` da 404 con el módulo apagado, con y sin clave; (c) el chequeo estático de la compuerta también recorre `public_urls` y exige `ModuleEnabled` **antes** de `HasPublicKey`.
- [ ] **Step 3:** Tests de cierre:

```python
def test_swagger_incluye_la_api_publica(api_client):
    r = api_client.get('/swagger.json'); assert '/public/v1/projects/' in r.content.decode()
def test_flujo_completo_web_a_venta(...):
    # solicitud pública → prospecto → venta con lead → pago en caja → comisión ganada (al_firmar) →
    # balance.pdf 200 → aviso enviado → la unidad sale 'no_disponible' en la API pública
```

- [ ] **Step 4:** Sumar a `CLAUDE.md` la API pública (`/api/public/v1/`, clave `X-CrediFlux-Key`) y los frentes nuevos de `apps.constructora`.
- [ ] **Step 5:** `docker exec cf-constructora python manage.py makemigrations --check --dry-run` → «No changes detected».
- [ ] **Step 6:** Suite completa: `docker exec cf-constructora pytest --create-db -q`. Expected: ≥ 3385 passed más los tests nuevos, 0 fallos.
- [ ] **Step 7:** Commit.
