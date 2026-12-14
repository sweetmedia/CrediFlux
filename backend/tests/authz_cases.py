"""Matriz de autorización ACTUAL de la API de tenant (caracterización, D6).

Fija lo que cada rol puede hacer HOY, antes de cambiar los chequeos de rol por
permisos editables. Los pasos siguientes (resolutor de permisos y refactor de
cada app) deben dejar esta matriz pasando SIN CAMBIOS; `DEFAULT_ROLE_PERMISSIONS`
(Task 7) se deriva de `EXPECTED`.

* `CASES`: (nombre, método, ruta, cuerpo). La ruta puede llevar marcadores
  `{nombre}` que el test rellena con objetos creados para el caso (ver
  `OBJETOS` en `test_authz_matrix.py`). Para escrituras se manda un cuerpo
  inválido: si el permiso deja pasar, la respuesta es 400 (o 404 si el objeto
  no existe) y no se escribe nada.
* `EXPECTED`: caso → persona → códigos aceptados. Personas: los 8 roles más
  `owner` (dueño del tenant con rol `admin`, como lo crea el registro) y
  `owner_viewer` (dueño con rol `viewer`: el bypass de dueño sin el rol admin). Lo que
  importa es 403 frente a no-403; los conjuntos son tan estrechos como permite
  el comportamiento estable de hoy.
* `VISIBLE`: casos de alcance (no 403): caso → persona → si la respuesta
  incluye el objeto de otro usuario (`objeto` en `SCOPE_OBJECT`).
* `EXTRA_SETUP`: objetos que el caso necesita aunque no aparezcan en la ruta.

Fuera de alcance: los chequeos del admin de Django (`apps/loans/admin.py`,
`apps/users/admin.py`); esta matriz sólo cubre la API.
"""

ROLES = (
    'admin', 'manager', 'loan_officer', 'collector', 'collection_supervisor',
    'accountant', 'cashier', 'viewer',
)
# `owner`: dueño con rol admin (como lo crea el registro). `owner_viewer`: dueño con rol
# viewer, para fijar el bypass de dueño independiente del rol admin.
PERSONAS = ROLES + ('owner', 'owner_viewer')

# Uuid que no existe: para acciones de detalle donde basta ver si el permiso deja pasar.
UUID_INEXISTENTE = '00000000-0000-0000-0000-000000000000'

CASES = [
    # --- Préstamos: aprobar / rechazar (CanApproveLoan, loans/permissions.py:8; views.py:476,562)
    ('prestamo_aprobar', 'POST', '/api/loans/{prestamo_activo}/approve/', {}),
    ('prestamo_rechazar', 'POST', '/api/loans/{prestamo_activo}/reject/', {}),
    # Desembolsar (CanApproveLoan, views.py:516) + maker-checker de policy.py:241-245: el
    # préstamo lo aprobó quien desembolsa; admin/dueño están exentos (200), el resto 400.
    ('prestamo_desembolsar_aprobado_por_mi', 'POST', '/api/loans/{prestamo_aprobado_por_mi}/disburse/', {}),

    # --- CanManageLoans (loans/permissions.py:62): escrituras; lectura abierta
    ('cliente_crear', 'POST', '/api/loans/customers/', {}),  # views.py:54
    ('cliente_documento_crear', 'POST', '/api/loans/customer-documents/', {}),  # views.py:175
    ('prestamo_crear', 'POST', '/api/loans/', {}),  # views.py:373
    ('garantia_crear', 'POST', '/api/loans/collaterals/', {}),  # views.py:1237
    ('plantilla_contrato_crear', 'POST', '/api/loans/contract-templates/', {}),  # views.py:1497
    ('contrato_crear', 'POST', '/api/loans/contracts/', {}),  # views.py:1564
    ('garante_crear', 'POST', '/api/loans/guarantors/', {}),  # views.py:2450
    ('pago_confirmar', 'POST', '/api/loans/payments/{pago_completado}/confirm/', {}),  # views.py:944
    ('pago_cancelar', 'POST', '/api/loans/payments/{pago_completado}/cancel/', {}),  # views.py:1040
    ('cliente_leer', 'GET', '/api/loans/customers/', {}),  # lectura abierta de CanManageLoans

    # --- CanRegisterPayments (loans/permissions.py:88; views.py:896)
    ('pago_registrar', 'POST', '/api/loans/payments/', {}),
    # Reverso: payments.void + motivo + TOTP de un dueño o admin (Task 14); el cuerpo vacío da 400.
    ('pago_revertir', 'POST', '/api/loans/payments/{pago_completado}/reverse/', {}),
    # F3b: la vista previa del reparto es parte de registrar (cuerpo vacío → 400).
    ('pago_vista_previa', 'POST', '/api/loans/payments/preview/', {}),
    # F3b-1b: condonar/anular mora exigen late_fees.waive + motivo + TOTP (cuerpo vacío → 400;
    # anular una condonación que no existe → 404); la lista es lectura del préstamo.
    ('mora_condonar', 'POST', '/api/loans/{prestamo_activo}/waive-late-fee/', {}),
    ('mora_condonacion_anular', 'POST',
     f'/api/loans/{{prestamo_activo}}/late-fee-waivers/{UUID_INEXISTENTE}/void/', {}),
    ('mora_condonaciones_leer', 'GET', '/api/loans/{prestamo_activo}/late-fee-waivers/', {}),

    # --- CanManageCollections (loans/permissions.py:117): escrituras; lectura abierta
    ('recordatorio_crear', 'POST', '/api/loans/collection-reminders/', {}),  # views.py:1289
    ('contacto_cobro_crear', 'POST', '/api/loans/collection-contacts/', {}),  # views.py:1379
    ('telefono_cliente_crear', 'POST', '/api/loans/customer-phones/', {}),  # views.py:2479
    ('correo_cliente_crear', 'POST', '/api/loans/customer-emails/', {}),  # views.py:2487
    ('visita_cobrador_crear', 'POST', '/api/loans/collector-visits/', {}),  # views_geolocation.py:103
    ('ubicacion_cobrador_ping', 'POST', '/api/loans/collector-locations/ping/', {}),  # views_geolocation.py:190
    # Alcance de visitas: COLLECTOR_OVERSIGHT_ROLES (views_geolocation.py:23,28) ve las de otros.
    ('visitas_de_otro_cobrador', 'GET', '/api/loans/collector-visits/', {}),

    # --- CanLookupCedula (core/views.py:49): customers.create o customers.edit, también en GET
    ('cedula_consultar', 'GET', '/api/validate-cedula/?cedula=1', {}),

    # --- CanManageCashOperations (cashbox/views.py:28): escrituras; lectura abierta
    ('caja_crear', 'POST', '/api/cashbox/registers/', {}),  # views.py:58
    # Borrar caja: además dueño/admin/superusuario (cashbox/views.py:65); la caja tiene turnos → 400.
    ('caja_borrar', 'DELETE', '/api/cashbox/registers/{caja_con_turnos}/', {}),
    ('turno_abrir', 'POST', '/api/cashbox/sessions/open/', {}),  # views.py:84
    ('turno_cerrar', 'POST', '/api/cashbox/sessions/{turno_cerrado}/close/', {}),  # views.py:121
    ('movimiento_caja_crear', 'POST', '/api/cashbox/movements/', {}),  # views.py:217
    # Cuentas de banco: crear/editar exigen cashbox.registers (sólo dueño/admin); lectura abierta.
    ('cuenta_banco_crear', 'POST', '/api/cashbox/bank-accounts/', {}),
    ('conteo_denominaciones_crear', 'POST', '/api/cashbox/denominations/', {}),  # views.py:250

    # --- Ajustes del tenant: dueño/admin/superusuario (tenants/views.py:483)
    ('ajustes_tenant_editar', 'PATCH', '/api/tenants/settings/', {}),

    # --- Auditoría: rol admin/manager (audit/views.py:17 lista, :82 stats)
    ('auditoria_lista', 'GET', '/api/audit/', {}),
    ('auditoria_stats', 'GET', '/api/audit/stats/', {}),

    # --- Configuración IA: dueño/admin/superusuario (ai/views.py:283)
    ('ia_config_editar', 'PUT', '/api/ai/config/', {}),

    # --- CanManageBilling (billing/permissions.py:8): escrituras y acciones DGII aunque sean GET
    ('secuencia_fiscal_crear', 'POST', '/api/billing/sequences/', {}),  # billing/views.py:81
    ('factura_estado_dgii', 'GET', f'/api/billing/invoices/{UUID_INEXISTENTE}/dgii-status/', {}),  # :93
    ('secuencia_fiscal_leer', 'GET', '/api/billing/sequences/', {}),  # lectura abierta
    # Config del proveedor e-CF: CanManageBilling y además dueño/admin/superusuario (billing/views.py:425)
    ('proveedor_ecf_config_editar', 'PATCH', '/api/billing/ecf-provider/config/', {}),

    # --- Comunicaciones (communications/permissions.py)
    ('whatsapp_enviar', 'POST', '/api/communications/whatsapp/conversations/18095550000/send/', {}),  # CanSendMessages, views_whatsapp.py:167
    ('tarea_crear', 'POST', '/api/communications/tasks/', {}),  # CanManageTasks, communications/views.py:36
    ('tarea_leer', 'GET', '/api/communications/tasks/', {}),  # lectura abierta de CanManageTasks

    # --- Gestión de usuarios: team.view/create/edit/delete (users/views.py), team.assign_roles al
    # cambiar el rol y puede_gestionar (users/authz.py) sobre el destino; por defecto, dueño/admin.
    ('usuario_crear', 'POST', '/api/users/team/create/', {}),  # users/views.py:512
    ('usuario_editar', 'PATCH', '/api/users/team/{usuario_destino}/', {}),  # users/views.py:650
    ('usuario_desactivar', 'DELETE', '/api/users/team/{usuario_destino}/', {}),  # users/views.py:682
    # Asignar rol admin: sólo dueño/superusuario (users/serializers.py:688; también :618 en el alta)
    ('usuario_asignar_admin', 'PATCH', '/api/users/team/{usuario_destino}/', {'role': 'admin'}),
    # El rol del dueño no cambia (users/serializers.py:682)
    ('dueno_cambiar_rol', 'PATCH', '/api/users/team/{dueno_destino}/', {'role': 'manager'}),
    # El dueño no se desactiva (users/serializers.py:700)
    ('dueno_desactivar', 'PATCH', '/api/users/team/{dueno_destino}/', {'is_active': False}),
    ('usuario_reemplazar', 'PUT', '/api/users/team/{usuario_destino}/', {}),  # users/views.py:623
    # --- Roles y catálogo (users/views_roles.py, Task 12). Cuerpos inválidos: si el permiso
    # deja pasar, 400 (alta/edición) o 404 (borrar una clave que no existe), antes de R14.
    ('rol_leer', 'GET', '/api/users/roles/', {}),
    ('rol_crear', 'POST', '/api/users/roles/', {}),
    ('rol_editar', 'PATCH', '/api/users/roles/{rol_propio}/', {'permissions': 'no-es-lista'}),
    ('rol_borrar', 'DELETE', '/api/users/roles/no-existe/', {}),
    ('catalogo_leer', 'GET', '/api/users/permissions/catalog/', {}),

    # =====================================================================================
    # Lecturas (cada una tendrá su `.view`). Abiertas a todo autenticado salvo donde se indica.
    # =====================================================================================
    ('prestamo_leer', 'GET', '/api/loans/', {}),  # CanManageLoans, lectura abierta
    ('cliente_documento_leer', 'GET', '/api/loans/customer-documents/', {}),
    ('garantia_leer', 'GET', '/api/loans/collaterals/', {}),
    ('garante_leer', 'GET', '/api/loans/guarantors/', {}),
    ('contrato_leer', 'GET', '/api/loans/contracts/', {}),
    ('plantilla_contrato_leer', 'GET', '/api/loans/contract-templates/', {}),
    ('pago_leer', 'GET', '/api/loans/payments/', {}),  # CanRegisterPayments, lectura abierta
    ('pago_stats', 'GET', '/api/loans/payments/stats/', {}),
    ('pago_exportar', 'GET', '/api/loans/payments/export/', {}),
    ('recordatorio_leer', 'GET', '/api/loans/collection-reminders/', {}),  # CanManageCollections
    ('contacto_cobro_leer', 'GET', '/api/loans/collection-contacts/', {}),
    ('telefono_cliente_leer', 'GET', '/api/loans/customer-phones/', {}),
    ('correo_cliente_leer', 'GET', '/api/loans/customer-emails/', {}),
    # Abierta, pero con alcance (views_geolocation.py:28): el resto sólo ve sus ubicaciones.
    ('ubicaciones_cobrador_leer', 'GET', '/api/loans/collector-locations/', {}),
    ('caja_leer', 'GET', '/api/cashbox/registers/', {}),  # CanManageCashOperations, lectura abierta
    ('turno_leer', 'GET', '/api/cashbox/sessions/', {}),  # IsAuthenticated (cashbox/views.py:78)
    ('movimiento_caja_leer', 'GET', '/api/cashbox/movements/', {}),
    ('cuenta_banco_leer', 'GET', '/api/cashbox/bank-accounts/', {}),
    ('factura_leer', 'GET', '/api/billing/invoices/', {}),  # CanManageBilling, lectura abierta
    ('certificado_leer', 'GET', '/api/billing/certificates/', {}),
    ('proveedor_ecf_config_leer', 'GET', '/api/billing/ecf-provider/config/', {}),  # billing/views.py:409
    ('equipo_leer', 'GET', '/api/users/team/', {}),  # IsAuthenticated (users/views.py:453)
    ('ajustes_tenant_leer', 'GET', '/api/tenants/settings/', {}),  # IsAuthenticated (tenants/views.py:347)
    ('ia_config_leer', 'GET', '/api/ai/config/', {}),  # IsAuthenticated (ai/views.py:249)
    # Fila añadida en la ola final de F2: el asistente exige ai.access (antes sólo sesión).
    # Todos los roles de sistema lo traen por defecto, así que nadie pierde acceso hoy.
    ('ia_agentes_leer', 'GET', '/api/ai/agents/', {}),
    # Fila añadida en la ola final de F2: la búsqueda global sólo pide sesión (código None) y
    # filtra cada sección por su código (apps/core/tests/test_global_search.py).
    ('busqueda_global', 'GET', '/api/search/?q=zz', {}),
    # F3b-2: el dashboard de Gerencia sólo pide sesión y recorta cada bloque por su código
    # (apps/loans/tests/test_dashboard_endpoints.py); el de Cobranza exige collections.view.
    ('dashboard_gerencia', 'GET', '/api/loans/dashboard/manager/', {}),
    ('dashboard_cobranza', 'GET', '/api/loans/dashboard/collections/', {}),
    # Detalle de auditoría: mismo queryset que la lista (audit/views.py:17) → 404 fuera de alcance.
    ('auditoria_detalle', 'GET', '/api/audit/{registro_auditoria}/', {}),

    # =====================================================================================
    # Ediciones y borrados (se separarán en `.edit`/`.delete`). Uuid inexistente: el permiso
    # se comprueba en initial(), antes de get_object → 404 si pasa, 403 si no.
    # =====================================================================================
    ('cliente_editar', 'PATCH', f'/api/loans/customers/{UUID_INEXISTENTE}/', {}),
    ('cliente_borrar', 'DELETE', f'/api/loans/customers/{UUID_INEXISTENTE}/', {}),
    ('prestamo_editar', 'PATCH', f'/api/loans/{UUID_INEXISTENTE}/', {}),
    ('prestamo_borrar', 'DELETE', f'/api/loans/{UUID_INEXISTENTE}/', {}),
    ('garantia_editar', 'PATCH', f'/api/loans/collaterals/{UUID_INEXISTENTE}/', {}),
    ('garantia_borrar', 'DELETE', f'/api/loans/collaterals/{UUID_INEXISTENTE}/', {}),
    ('garante_editar', 'PATCH', f'/api/loans/guarantors/{UUID_INEXISTENTE}/', {}),
    ('garante_borrar', 'DELETE', f'/api/loans/guarantors/{UUID_INEXISTENTE}/', {}),
    ('plantilla_contrato_editar', 'PATCH', f'/api/loans/contract-templates/{UUID_INEXISTENTE}/', {}),
    ('plantilla_contrato_borrar', 'DELETE', f'/api/loans/contract-templates/{UUID_INEXISTENTE}/', {}),
    ('tarea_editar', 'PATCH', f'/api/communications/tasks/{UUID_INEXISTENTE}/', {}),  # CanManageTasks
    ('tarea_borrar', 'DELETE', f'/api/communications/tasks/{UUID_INEXISTENTE}/', {}),
    # Editar caja: sólo CanManageCashOperations (el borrado, con chequeo propio, es caja_borrar).
    ('caja_editar', 'PATCH', f'/api/cashbox/registers/{UUID_INEXISTENTE}/', {}),
    ('cuenta_banco_editar', 'PATCH', f'/api/cashbox/bank-accounts/{UUID_INEXISTENTE}/', {}),

    # --- Acciones: documentos de cliente (CanManageLoans, loans/views.py:191,218)
    ('cliente_documento_verificar', 'POST', f'/api/loans/customer-documents/{UUID_INEXISTENTE}/verify/', {}),
    ('cliente_documento_rechazar', 'POST', f'/api/loans/customer-documents/{UUID_INEXISTENTE}/reject/', {}),
    # --- Acciones de contrato (CanManageLoans, loans/views.py:1660-1951)
    ('contrato_regenerar', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/regenerate/', {}),
    ('contrato_firmar_cliente', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/sign_customer/', {}),
    ('contrato_firmar_oficial', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/sign_officer/', {}),
    ('contrato_activar', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/activate/', {}),
    ('contrato_cancelar', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/cancel/', {}),
    ('contrato_archivar', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/archive/', {}),
    ('contrato_desarchivar', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/unarchive/', {}),
    ('contrato_enviar_a_firma', 'POST', f'/api/loans/contracts/{UUID_INEXISTENTE}/send_for_signature/', {}),
    # --- Certificado digital (CanManageBilling, billing/views.py:69)
    ('certificado_crear', 'POST', '/api/billing/certificates/', {}),

    # =====================================================================================
    # Constructora (apps/constructora/views.py; `permission_codes` de cada vista). El módulo va
    # encendido en el tenant para estos casos (test_authz_matrix.py). Las escrituras mandan un
    # cuerpo inválido (400) o un uuid inexistente (404): el permiso se comprueba antes y no se
    # escribe nada.
    # =====================================================================================
    # Inventario: lectura = projects.view; escritura = projects.manage
    ('cstr_proyecto_leer', 'GET', '/api/constructora/projects/', {}),
    ('cstr_edificio_leer', 'GET', '/api/constructora/buildings/', {}),
    ('cstr_tipo_unidad_leer', 'GET', '/api/constructora/unit-types/', {}),
    ('cstr_unidad_leer', 'GET', '/api/constructora/units/', {}),
    ('cstr_proyecto_mapa_unidades', 'GET', '/api/constructora/projects/{proyecto}/units/', {}),
    ('cstr_proyecto_resumen', 'GET', '/api/constructora/projects/summary/', {}),
    # Detalle por id (uuid inexistente: 404 si pasa el permiso; la lectura de un objeto real
    # comparte vista y permiso con la lista).
    ('cstr_proyecto_detalle', 'GET', f'/api/constructora/projects/{UUID_INEXISTENTE}/', {}),
    ('cstr_edificio_detalle', 'GET', f'/api/constructora/buildings/{UUID_INEXISTENTE}/', {}),
    ('cstr_tipo_unidad_detalle', 'GET', f'/api/constructora/unit-types/{UUID_INEXISTENTE}/', {}),
    ('cstr_unidad_detalle', 'GET', f'/api/constructora/units/{UUID_INEXISTENTE}/', {}),
    ('cstr_proyecto_crear', 'POST', '/api/constructora/projects/', {}),
    ('cstr_proyecto_editar', 'PATCH', f'/api/constructora/projects/{UUID_INEXISTENTE}/', {}),
    ('cstr_proyecto_borrar', 'DELETE', f'/api/constructora/projects/{UUID_INEXISTENTE}/', {}),
    ('cstr_edificio_crear', 'POST', '/api/constructora/buildings/', {}),
    # Unidades en bloque: sin `positions` → 400 y no se crea nada.
    ('cstr_unidades_en_bloque', 'POST', '/api/constructora/buildings/{edificio}/units/bulk/', {}),
    # Galería del proyecto (Plan 3b): ver = projects.view; subir sin archivo, reordenar sin lista (400)
    # y editar o borrar una foto inexistente (404) = projects.manage.
    ('cstr_galeria_leer', 'GET', '/api/constructora/projects/{proyecto}/photos/', {}),
    ('cstr_galeria_subir', 'POST', '/api/constructora/projects/{proyecto}/photos/', {}),
    ('cstr_galeria_reordenar', 'POST', '/api/constructora/projects/{proyecto}/photos/reorder/', {}),
    ('cstr_galeria_editar', 'PATCH', f'/api/constructora/projects/{{proyecto}}/photos/{UUID_INEXISTENTE}/', {}),
    ('cstr_galeria_borrar', 'DELETE', f'/api/constructora/projects/{{proyecto}}/photos/{UUID_INEXISTENTE}/', {}),
    ('cstr_edificio_editar', 'PATCH', f'/api/constructora/buildings/{UUID_INEXISTENTE}/', {}),
    ('cstr_edificio_borrar', 'DELETE', f'/api/constructora/buildings/{UUID_INEXISTENTE}/', {}),
    ('cstr_tipo_unidad_crear', 'POST', '/api/constructora/unit-types/', {}),
    ('cstr_tipo_unidad_editar', 'PATCH', f'/api/constructora/unit-types/{UUID_INEXISTENTE}/', {}),
    ('cstr_tipo_unidad_borrar', 'DELETE', f'/api/constructora/unit-types/{UUID_INEXISTENTE}/', {}),
    ('cstr_unidad_crear', 'POST', '/api/constructora/units/', {}),
    ('cstr_unidad_editar', 'PATCH', f'/api/constructora/units/{UUID_INEXISTENTE}/', {}),
    ('cstr_unidad_borrar', 'DELETE', f'/api/constructora/units/{UUID_INEXISTENTE}/', {}),
    # Ventas
    ('cstr_venta_leer', 'GET', '/api/constructora/sales/', {}),
    ('cstr_venta_detalle', 'GET', '/api/constructora/sales/{venta_activa}/', {}),
    ('cstr_plan_preview', 'POST', '/api/constructora/plan-preview/', {}),
    ('cstr_venta_crear', 'POST', '/api/constructora/sales/', {}),
    ('cstr_venta_cancelar', 'POST', '/api/constructora/sales/{venta_activa}/cancel/', {}),
    # Entregar exige sales.create; la venta no tiene el inicial saldado → 400 y no cambia.
    ('cstr_venta_entregar', 'POST', '/api/constructora/sales/{venta_activa}/deliver/', {}),
    # Pagos de venta
    ('cstr_venta_pagos_leer', 'GET', '/api/constructora/sales/{venta_activa}/payments/', {}),
    ('cstr_venta_pago_crear', 'POST', '/api/constructora/sales/{venta_activa}/payments/', {}),
    # El pago de la prueba es a la caja: confirmar un depósito que no lo es da 400 sin cambios.
    ('cstr_pago_confirmar_deposito', 'POST', '/api/constructora/payments/{pago_venta}/confirm-deposit/', {}),
    # Anular sin motivo: 400 antes de pedir el TOTP.
    ('cstr_pago_anular', 'POST', '/api/constructora/payments/{pago_venta}/void/', {}),
    # Comprobante del pago: ver = sales.view (el pago de la prueba no tiene: 404); subir sin archivo y
    # quitar sin comprobante dan 400 sin cambiar nada (payments.create).
    ('cstr_pago_comprobante_ver', 'GET', '/api/constructora/payments/{pago_venta}/voucher/', {}),
    ('cstr_pago_comprobante_subir', 'POST', '/api/constructora/payments/{pago_venta}/voucher/', {}),
    ('cstr_pago_comprobante_quitar', 'DELETE', '/api/constructora/payments/{pago_venta}/voucher/', {}),
    # Plan de la venta
    ('cstr_plan_previsualizar', 'POST', '/api/constructora/sales/{venta_activa}/plan/preview/', {}),
    ('cstr_plan_aplicar', 'POST', '/api/constructora/sales/{venta_activa}/plan/', {}),
    ('cstr_plan_revisiones', 'GET', '/api/constructora/sales/{venta_activa}/plan/revisions/', {}),
    # Impresos PDF (sales.view): balance, estado del cliente y recibo de un pago
    ('cstr_impreso_balance', 'GET', '/api/constructora/sales/{venta_activa}/balance.pdf', {}),
    ('cstr_impreso_estado', 'GET', '/api/constructora/sales/{venta_activa}/statement.pdf', {}),
    ('cstr_impreso_recibo', 'GET', '/api/constructora/payments/{pago_venta}/receipt.pdf', {}),
    # Avisos al comprador: lista = sales.view; enviar el balance = payments.create (canal
    # desconocido → 400, no envía); interruptor de la venta = sales.create (sin `enabled` → 400).
    ('cstr_venta_avisos_leer', 'GET', '/api/constructora/sales/{venta_activa}/notifications/', {}),
    ('cstr_venta_enviar_balance', 'POST', '/api/constructora/sales/{venta_activa}/send-balance/',
     {'channels': ['fax']}),
    ('cstr_venta_aviso_interruptor', 'POST', '/api/constructora/sales/{venta_activa}/notify-buyer/', {}),
    # Plan 3b: co-comprador y promesa (sin cuerpo válido → 400, no cambia nada), promesa en PDF (sales.view)
    # y borradores del asistente (sales.create; un uuid inexistente → 404).
    ('cstr_venta_cocomprador', 'PATCH', '/api/constructora/sales/{venta_activa}/co-buyer/', {}),
    ('cstr_venta_promesa_firmada', 'POST', '/api/constructora/sales/{venta_activa}/promise-signed/', {}),
    ('cstr_impreso_promesa', 'GET', '/api/constructora/sales/{venta_activa}/promise.pdf', {}),
    ('cstr_borrador_leer', 'GET', '/api/constructora/sale-drafts/', {}),
    ('cstr_borrador_crear', 'POST', '/api/constructora/sale-drafts/', {}),
    ('cstr_borrador_detalle', 'GET', f'/api/constructora/sale-drafts/{UUID_INEXISTENTE}/', {}),
    ('cstr_borrador_editar', 'PATCH', f'/api/constructora/sale-drafts/{UUID_INEXISTENTE}/', {}),
    ('cstr_borrador_borrar', 'DELETE', f'/api/constructora/sale-drafts/{UUID_INEXISTENTE}/', {}),
    # Tasas de cambio
    ('cstr_tasa_hoy', 'GET', '/api/constructora/exchange-rates/today/', {}),
    ('cstr_tasas_leer', 'GET', '/api/constructora/exchange-rates/', {}),
    ('cstr_tasa_manual_crear', 'POST', '/api/constructora/exchange-rates/', {}),
    ('cstr_ajustes_leer', 'GET', '/api/constructora/settings/', {}),
    ('cstr_reglas_leer', 'GET', '/api/constructora/settings/rules/', {}),
    ('cstr_ajustes_editar', 'PATCH', '/api/constructora/settings/', {'inquiry_emails': ['no-es-un-correo']}),
    ('cstr_ajustes_rotar_clave', 'POST', '/api/constructora/settings/rotate-key/', {}),
    ('cstr_ajustes_ejemplo_promesa', 'POST', '/api/constructora/settings/promise-preview/', {}),
    # Sin `?days=` el permiso deja pasar y la vista responde 400 (la ruta va sin query: `resolve` no la admite).
    ('cstr_ajustes_impacto_bloqueo', 'GET', '/api/constructora/settings/hold-impact/', {}),
    # Prospectos: lectura = leads.view; alta y edición = leads.manage
    ('cstr_prospecto_leer', 'GET', '/api/constructora/leads/', {}),
    ('cstr_prospecto_detalle', 'GET', f'/api/constructora/leads/{UUID_INEXISTENTE}/', {}),
    ('cstr_prospecto_crear', 'POST', '/api/constructora/leads/', {}),
    ('cstr_prospecto_editar', 'PATCH', f'/api/constructora/leads/{UUID_INEXISTENTE}/', {}),
    # Comisiones: lectura y resumen = commissions.view; monto, ganar, pagar y cancelar = commissions.manage
    ('cstr_comision_leer', 'GET', '/api/constructora/commissions/', {}),
    ('cstr_comision_detalle', 'GET', f'/api/constructora/commissions/{UUID_INEXISTENTE}/', {}),
    ('cstr_comision_resumen', 'GET', '/api/constructora/commissions/summary/', {}),
    ('cstr_comision_comprobante', 'GET', f'/api/constructora/commissions/{UUID_INEXISTENTE}/receipt.pdf', {}),
    ('cstr_comision_editar', 'PATCH', f'/api/constructora/commissions/{UUID_INEXISTENTE}/', {}),
    ('cstr_comision_ganar', 'POST', f'/api/constructora/commissions/{UUID_INEXISTENTE}/earn/', {}),
    ('cstr_comision_pagar', 'POST', f'/api/constructora/commissions/{UUID_INEXISTENTE}/pay/', {}),
    ('cstr_comision_cancelar', 'POST', f'/api/constructora/commissions/{UUID_INEXISTENTE}/cancel/', {}),
    # Plan 3b: pago en lote (commissions.manage; sin cuerpo válido → 400) y ficha del vendedor
    # (lista = sales.view; PUT = constructora.settings, usuario inexistente → 404).
    ('cstr_comision_pagar_lote', 'POST', '/api/constructora/commissions/pay-batch/', {}),
    ('cstr_vendedores_leer', 'GET', '/api/constructora/sellers/', {}),
    ('cstr_venta_exportar', 'GET', '/api/constructora/sales/export/', {}),
    ('cstr_prospecto_exportar', 'GET', '/api/constructora/leads/export/', {}),
    ('cstr_comision_exportar', 'GET', '/api/constructora/commissions/export/', {}),
    ('cstr_vendedor_ficha', 'PUT', f'/api/constructora/sellers/{UUID_INEXISTENTE}/', {'kind': 'externo'}),
    ('cstr_vendedor_foto_subir', 'POST', f'/api/constructora/sellers/{UUID_INEXISTENTE}/photo/', {}),
    ('cstr_vendedor_foto_quitar', 'DELETE', f'/api/constructora/sellers/{UUID_INEXISTENTE}/photo/', {}),
    ('cstr_vendedor_alta', 'POST', '/api/constructora/sellers/', {}),
    ('cstr_vendedor_candidatos', 'GET', '/api/constructora/sellers/candidates/', {}),
]

CASE_NAMES = [case[0] for case in CASES]


def _matrix(allowed, ok, denied=frozenset({403})):
    """Persona → códigos: `ok` para las personas de `allowed`, `denied` para el resto."""
    return {p: set(ok) if p in allowed else set(denied) for p in PERSONAS}


# Grupos de personas que pasan cada chequeo de hoy. `owner` pasa siempre (bypass o rol admin);
# `owner_viewer` pasa por el bypass de dueño (OWNERS se une a cada grupo), también en auditoría
# desde D6 (R5).
OWNERS = {'owner', 'owner_viewer'}
APPROVERS = {'admin', 'manager', 'loan_officer'} | OWNERS                    # CanApproveLoan
LOAN_MANAGERS = {'admin', 'manager', 'loan_officer'} | OWNERS                # CanManageLoans
PAYMENT_TAKERS = {'admin', 'manager', 'loan_officer', 'collector',
                  'collection_supervisor', 'cashier'} | OWNERS               # CanRegisterPayments
COLLECTIONS = {'admin', 'manager', 'loan_officer', 'collector',
               'collection_supervisor'} | OWNERS                             # CanManageCollections y afines
CASH = {'admin', 'manager', 'accountant', 'cashier'} | OWNERS               # CanManageCashOperations
OWNER_ADMIN = {'admin'} | OWNERS                                             # dueño/admin(/superusuario)
BILLING = {'admin', 'accountant'} | OWNERS                                   # CanManageBilling
# cambio intencional D6 (R5): el dueño conserva todos los permisos. Hasta aquí la auditoría sólo
# miraba el rol admin/manager y dejaba fuera al dueño con otro rol (`owner_viewer`).
AUDIT = {'admin', 'manager'} | OWNERS                                        # settings.audit
OVERSIGHT = {'admin', 'manager', 'collection_supervisor'} | OWNERS           # COLLECTOR_OVERSIGHT_ROLES
EVERYONE = set(PERSONAS)
# Constructora (default de `DEFAULT_ROLE_PERMISSIONS`): admin y dueños todo; gerente todo menos
# `constructora.settings`; cajero sólo ver proyectos y ventas y registrar pagos.
CSTR_VER = {'admin', 'manager', 'cashier'} | OWNERS          # projects.view, sales.view, payments.create
CSTR_GERENTE = {'admin', 'manager'} | OWNERS                 # projects.manage, sales.create/cancel/edit_plan, ...
CSTR_AJUSTES = OWNER_ADMIN                                   # constructora.settings
CSTR_COMISIONES_GESTION = OWNER_ADMIN                        # constructora.commissions.manage

EXPECTED = {
    'prestamo_aprobar': _matrix(APPROVERS, {400}),
    'prestamo_rechazar': _matrix(APPROVERS, {400}),
    # Pasa CanApproveLoan; admin/dueño exentos del maker-checker → 200; manager/oficial → 400.
    'prestamo_desembolsar_aprobado_por_mi': {
        **_matrix(APPROVERS, {400}),
        'admin': {200},
        'owner': {200},
        'owner_viewer': {200},
    },

    'cliente_crear': _matrix(LOAN_MANAGERS, {400}),
    'cliente_documento_crear': _matrix(LOAN_MANAGERS, {400}),
    'prestamo_crear': _matrix(LOAN_MANAGERS, {400}),
    'garantia_crear': _matrix(LOAN_MANAGERS, {400}),
    'plantilla_contrato_crear': _matrix(LOAN_MANAGERS, {400}),
    'contrato_crear': _matrix(LOAN_MANAGERS, {400}),
    'garante_crear': _matrix(LOAN_MANAGERS, {400}),
    'pago_confirmar': _matrix(LOAN_MANAGERS, {400}),
    'pago_cancelar': _matrix(LOAN_MANAGERS, {400}),
    'cliente_leer': _matrix(EVERYONE, {200}),

    'pago_registrar': _matrix(PAYMENT_TAKERS, {400}),
    # cambio intencional (Task 14): revertir exige payments.void + TOTP del dueño o un admin.
    # Quien tiene payments.void pasa la puerta y recibe 400 (sin motivo ni autorizador); hasta
    # aquí sólo pasaba el dueño (regla R3 en la vista).
    'pago_revertir': _matrix(LOAN_MANAGERS, {400}),
    'pago_vista_previa': _matrix(PAYMENT_TAKERS, {400}),
    'mora_condonar': _matrix(LOAN_MANAGERS, {400}),
    'mora_condonacion_anular': _matrix(LOAN_MANAGERS, {404}),
    'mora_condonaciones_leer': _matrix(EVERYONE, {200}),

    'recordatorio_crear': _matrix(COLLECTIONS, {400}),
    'contacto_cobro_crear': _matrix(COLLECTIONS, {400}),
    'telefono_cliente_crear': _matrix(COLLECTIONS, {400}),
    'correo_cliente_crear': _matrix(COLLECTIONS, {400}),
    'visita_cobrador_crear': _matrix(COLLECTIONS, {400}),
    'ubicacion_cobrador_ping': _matrix(COLLECTIONS, {400}),
    'visitas_de_otro_cobrador': _matrix(EVERYONE, {200}),  # alcance en VISIBLE

    # Cambio intencional D5 (R8): el padrón es dato personal, sólo con customers.create o
    # customers.edit; cobrador y supervisor de cobros (que hoy pasaban) ya no lo consultan.
    'cedula_consultar': _matrix(LOAN_MANAGERS, {400}),

    'caja_crear': _matrix(CASH, {400}),
    # Gerente/contabilidad/caja pasan la clase pero el borrado exige dueño/admin → 403.
    'caja_borrar': _matrix(OWNER_ADMIN, {400}),
    'turno_abrir': _matrix(CASH, {400}),
    'turno_cerrar': _matrix(CASH, {400}),
    'movimiento_caja_crear': _matrix(CASH, {400}),
    'cuenta_banco_crear': _matrix(OWNER_ADMIN, {400}),
    'conteo_denominaciones_crear': _matrix(CASH, {400}),

    'ajustes_tenant_editar': _matrix(OWNER_ADMIN, {200}),

    'auditoria_lista': _matrix(EVERYONE, {200}),  # alcance en VISIBLE
    'auditoria_stats': _matrix(AUDIT, {200}),

    'ia_config_editar': _matrix(OWNER_ADMIN, {200}),

    'secuencia_fiscal_crear': _matrix(BILLING, {400}),
    'factura_estado_dgii': _matrix(BILLING, {404}),
    'secuencia_fiscal_leer': _matrix(EVERYONE, {200}),
    # Contabilidad pasa CanManageBilling pero la vista exige dueño/admin → 403.
    'proveedor_ecf_config_editar': _matrix(OWNER_ADMIN, {200}),

    'whatsapp_enviar': _matrix(COLLECTIONS, {400}),
    'tarea_crear': _matrix(COLLECTIONS, {400}),
    'tarea_leer': _matrix(EVERYONE, {200}),

    'usuario_crear': _matrix(OWNER_ADMIN, {400}),
    'usuario_editar': _matrix(OWNER_ADMIN, {200}),
    'usuario_desactivar': _matrix(OWNER_ADMIN, {200}),
    # El admin que no es dueño llega al serializer y recibe 400; el dueño lo asigna.
    'usuario_asignar_admin': {**_matrix(OWNER_ADMIN, {400}), 'owner': {200}, 'owner_viewer': {200}},
    'dueno_cambiar_rol': _matrix(OWNER_ADMIN, {400}),
    'dueno_desactivar': _matrix(OWNER_ADMIN, {400}),
    'usuario_reemplazar': _matrix(OWNER_ADMIN, {200}),
    'rol_leer': _matrix(EVERYONE, {200}),
    'rol_crear': _matrix(OWNER_ADMIN, {400}),
    'rol_editar': _matrix(OWNER_ADMIN, {400}),
    'rol_borrar': _matrix(OWNER_ADMIN, {404}),
    'catalogo_leer': _matrix(EVERYONE, {200}),

    # Lecturas
    'prestamo_leer': _matrix(EVERYONE, {200}),
    'cliente_documento_leer': _matrix(EVERYONE, {200}),
    'garantia_leer': _matrix(EVERYONE, {200}),
    'garante_leer': _matrix(EVERYONE, {200}),
    'contrato_leer': _matrix(EVERYONE, {200}),
    'plantilla_contrato_leer': _matrix(EVERYONE, {200}),
    'pago_leer': _matrix(EVERYONE, {200}),
    'pago_stats': _matrix(EVERYONE, {200}),
    'pago_exportar': _matrix(EVERYONE, {200}),
    'recordatorio_leer': _matrix(EVERYONE, {200}),
    'contacto_cobro_leer': _matrix(EVERYONE, {200}),
    'telefono_cliente_leer': _matrix(EVERYONE, {200}),
    'correo_cliente_leer': _matrix(EVERYONE, {200}),
    'ubicaciones_cobrador_leer': _matrix(EVERYONE, {200}),  # alcance en VISIBLE
    'caja_leer': _matrix(EVERYONE, {200}),
    'turno_leer': _matrix(EVERYONE, {200}),
    'movimiento_caja_leer': _matrix(EVERYONE, {200}),
    'cuenta_banco_leer': _matrix(EVERYONE, {200}),
    'factura_leer': _matrix(EVERYONE, {200}),
    'certificado_leer': _matrix(EVERYONE, {200}),
    'proveedor_ecf_config_leer': _matrix(EVERYONE, {200}),
    'equipo_leer': _matrix(EVERYONE, {200}),
    'ajustes_tenant_leer': _matrix(EVERYONE, {200}),
    'ia_config_leer': _matrix(EVERYONE, {200}),
    'ia_agentes_leer': _matrix(EVERYONE, {200}),
    'busqueda_global': _matrix(EVERYONE, {200}),
    'dashboard_gerencia': _matrix(EVERYONE, {200}),
    'dashboard_cobranza': _matrix(EVERYONE, {200}),
    # Fuera de alcance el queryset está vacío: 404, no 403.
    'auditoria_detalle': _matrix(AUDIT, {200}, denied={404}),

    # Ediciones y borrados (uuid inexistente → 404 si el permiso pasa)
    'cliente_editar': _matrix(LOAN_MANAGERS, {404}),
    'cliente_borrar': _matrix(LOAN_MANAGERS, {404}),
    'prestamo_editar': _matrix(LOAN_MANAGERS, {404}),
    'prestamo_borrar': _matrix(LOAN_MANAGERS, {404}),
    'garantia_editar': _matrix(LOAN_MANAGERS, {404}),
    'garantia_borrar': _matrix(LOAN_MANAGERS, {404}),
    'garante_editar': _matrix(LOAN_MANAGERS, {404}),
    'garante_borrar': _matrix(LOAN_MANAGERS, {404}),
    'plantilla_contrato_editar': _matrix(LOAN_MANAGERS, {404}),
    'plantilla_contrato_borrar': _matrix(LOAN_MANAGERS, {404}),
    'tarea_editar': _matrix(COLLECTIONS, {404}),
    'tarea_borrar': _matrix(COLLECTIONS, {404}),
    'caja_editar': _matrix(CASH, {404}),
    'cuenta_banco_editar': _matrix(OWNER_ADMIN, {404}),

    # Acciones
    'cliente_documento_verificar': _matrix(LOAN_MANAGERS, {404}),
    'cliente_documento_rechazar': _matrix(LOAN_MANAGERS, {404}),
    'contrato_regenerar': _matrix(LOAN_MANAGERS, {404}),
    'contrato_firmar_cliente': _matrix(LOAN_MANAGERS, {404}),
    'contrato_firmar_oficial': _matrix(LOAN_MANAGERS, {404}),
    'contrato_activar': _matrix(LOAN_MANAGERS, {404}),
    'contrato_cancelar': _matrix(LOAN_MANAGERS, {404}),
    'contrato_archivar': _matrix(LOAN_MANAGERS, {404}),
    'contrato_desarchivar': _matrix(LOAN_MANAGERS, {404}),
    'contrato_enviar_a_firma': _matrix(LOAN_MANAGERS, {404}),
    'certificado_crear': _matrix(BILLING, {400}),

    # Constructora
    'cstr_proyecto_leer': _matrix(CSTR_VER, {200}),
    'cstr_edificio_leer': _matrix(CSTR_VER, {200}),
    'cstr_tipo_unidad_leer': _matrix(CSTR_VER, {200}),
    'cstr_unidad_leer': _matrix(CSTR_VER, {200}),
    'cstr_proyecto_mapa_unidades': _matrix(CSTR_VER, {200}),
    'cstr_proyecto_resumen': _matrix(CSTR_VER, {200}),
    'cstr_proyecto_detalle': _matrix(CSTR_VER, {404}),
    'cstr_edificio_detalle': _matrix(CSTR_VER, {404}),
    'cstr_tipo_unidad_detalle': _matrix(CSTR_VER, {404}),
    'cstr_unidad_detalle': _matrix(CSTR_VER, {404}),
    'cstr_proyecto_crear': _matrix(CSTR_GERENTE, {400}),
    'cstr_proyecto_editar': _matrix(CSTR_GERENTE, {404}),
    'cstr_proyecto_borrar': _matrix(CSTR_GERENTE, {404}),
    'cstr_edificio_crear': _matrix(CSTR_GERENTE, {400}),
    'cstr_unidades_en_bloque': _matrix(CSTR_GERENTE, {400}),
    'cstr_galeria_leer': _matrix(CSTR_VER, {200}),
    'cstr_galeria_subir': _matrix(CSTR_GERENTE, {400}),
    'cstr_galeria_reordenar': _matrix(CSTR_GERENTE, {400}),
    'cstr_galeria_editar': _matrix(CSTR_GERENTE, {404}),
    'cstr_galeria_borrar': _matrix(CSTR_GERENTE, {404}),
    'cstr_edificio_editar': _matrix(CSTR_GERENTE, {404}),
    'cstr_edificio_borrar': _matrix(CSTR_GERENTE, {404}),
    'cstr_tipo_unidad_crear': _matrix(CSTR_GERENTE, {400}),
    'cstr_tipo_unidad_editar': _matrix(CSTR_GERENTE, {404}),
    'cstr_tipo_unidad_borrar': _matrix(CSTR_GERENTE, {404}),
    'cstr_unidad_crear': _matrix(CSTR_GERENTE, {400}),
    'cstr_unidad_editar': _matrix(CSTR_GERENTE, {404}),
    'cstr_unidad_borrar': _matrix(CSTR_GERENTE, {404}),
    'cstr_venta_leer': _matrix(CSTR_VER, {200}),
    'cstr_venta_exportar': _matrix(CSTR_VER, {200}),
    'cstr_venta_detalle': _matrix(CSTR_VER, {200}),
    'cstr_plan_preview': _matrix(CSTR_GERENTE, {400}),
    'cstr_venta_crear': _matrix(CSTR_GERENTE, {400}),
    'cstr_venta_cancelar': _matrix(CSTR_GERENTE, {400}),
    'cstr_venta_entregar': _matrix(CSTR_GERENTE, {400}),
    'cstr_venta_pagos_leer': _matrix(CSTR_VER, {200}),
    'cstr_venta_pago_crear': _matrix(CSTR_VER, {400}),
    'cstr_pago_confirmar_deposito': _matrix(CSTR_GERENTE, {400}),
    'cstr_pago_anular': _matrix(CSTR_GERENTE, {400}),
    'cstr_pago_comprobante_ver': _matrix(CSTR_VER, {404}),
    'cstr_pago_comprobante_subir': _matrix(CSTR_VER, {400}),
    'cstr_pago_comprobante_quitar': _matrix(CSTR_VER, {400}),
    'cstr_plan_previsualizar': _matrix(CSTR_GERENTE, {400}),
    'cstr_plan_aplicar': _matrix(CSTR_GERENTE, {400}),
    'cstr_plan_revisiones': _matrix(CSTR_VER, {200}),
    'cstr_impreso_balance': _matrix(CSTR_VER, {200}),
    'cstr_impreso_estado': _matrix(CSTR_VER, {200}),
    'cstr_impreso_recibo': _matrix(CSTR_VER, {200}),
    'cstr_venta_avisos_leer': _matrix(CSTR_VER, {200}),
    'cstr_venta_enviar_balance': _matrix(CSTR_VER, {400}),
    'cstr_venta_aviso_interruptor': _matrix(CSTR_GERENTE, {400}),
    'cstr_venta_cocomprador': _matrix(CSTR_GERENTE, {400}),
    'cstr_venta_promesa_firmada': _matrix(CSTR_GERENTE, {400}),
    'cstr_impreso_promesa': _matrix(CSTR_VER, {200}),
    'cstr_borrador_leer': _matrix(CSTR_GERENTE, {200}),
    'cstr_borrador_crear': _matrix(CSTR_GERENTE, {400}),
    'cstr_borrador_detalle': _matrix(CSTR_GERENTE, {404}),
    'cstr_borrador_editar': _matrix(CSTR_GERENTE, {404}),
    'cstr_borrador_borrar': _matrix(CSTR_GERENTE, {404}),
    'cstr_tasa_hoy': _matrix(CSTR_VER, {200}),
    'cstr_tasas_leer': _matrix(CSTR_VER, {200}),
    'cstr_tasa_manual_crear': _matrix(CSTR_AJUSTES, {400}),
    'cstr_ajustes_leer': _matrix(CSTR_AJUSTES, {200}),
    'cstr_reglas_leer': _matrix(CSTR_VER, {200}),
    'cstr_ajustes_editar': _matrix(CSTR_AJUSTES, {400}),
    'cstr_ajustes_rotar_clave': _matrix(CSTR_AJUSTES, {200}),  # genera una clave: está bien
    'cstr_ajustes_ejemplo_promesa': _matrix(CSTR_AJUSTES, {200}),  # PDF de ejemplo: no guarda nada
    'cstr_ajustes_impacto_bloqueo': _matrix(CSTR_AJUSTES, {400}),  # sólo cuenta; sin `days` → 400
    'cstr_prospecto_leer': _matrix(CSTR_GERENTE, {200}),
    'cstr_prospecto_exportar': _matrix(CSTR_GERENTE, {200}),
    'cstr_prospecto_detalle': _matrix(CSTR_GERENTE, {404}),
    'cstr_prospecto_crear': _matrix(CSTR_GERENTE, {400}),
    'cstr_prospecto_editar': _matrix(CSTR_GERENTE, {404}),
    'cstr_comision_leer': _matrix(CSTR_GERENTE, {200}),
    'cstr_comision_exportar': _matrix(CSTR_GERENTE, {200}),
    'cstr_comision_detalle': _matrix(CSTR_GERENTE, {404}),
    'cstr_comision_comprobante': _matrix(CSTR_GERENTE, {404}),
    'cstr_comision_resumen': _matrix(CSTR_GERENTE, {200}),
    'cstr_comision_editar': _matrix(CSTR_COMISIONES_GESTION, {404}),
    'cstr_comision_ganar': _matrix(CSTR_COMISIONES_GESTION, {404}),
    'cstr_comision_pagar': _matrix(CSTR_COMISIONES_GESTION, {404}),
    'cstr_comision_cancelar': _matrix(CSTR_COMISIONES_GESTION, {404}),
    'cstr_comision_pagar_lote': _matrix(CSTR_COMISIONES_GESTION, {400}),
    'cstr_vendedores_leer': _matrix(CSTR_VER, {200}),
    'cstr_vendedor_ficha': _matrix(CSTR_AJUSTES, {404}),
    'cstr_vendedor_foto_subir': _matrix(CSTR_AJUSTES, {404}),
    'cstr_vendedor_foto_quitar': _matrix(CSTR_AJUSTES, {404}),
    'cstr_vendedor_alta': _matrix(CSTR_AJUSTES, {400}),
    'cstr_vendedor_candidatos': _matrix(CSTR_AJUSTES, {200}),
}

# Casos de alcance: ¿la respuesta incluye el objeto de otro usuario?
SCOPE_OBJECT = {
    'visitas_de_otro_cobrador': 'visita_ajena',      # views_geolocation.py:23,28
    'auditoria_lista': 'registro_auditoria',         # audit/views.py:17
    'ubicaciones_cobrador_leer': 'ubicacion_ajena',  # views_geolocation.py:28
}
VISIBLE = {
    'visitas_de_otro_cobrador': {p: p in OVERSIGHT for p in PERSONAS},
    'auditoria_lista': {p: p in AUDIT for p in PERSONAS},
    'ubicaciones_cobrador_leer': {p: p in OVERSIGHT for p in PERSONAS},
}

# Objetos que el caso necesita además de los marcadores de su ruta.
EXTRA_SETUP = {
    'visitas_de_otro_cobrador': ['visita_ajena'],
    'auditoria_lista': ['registro_auditoria'],
    'ubicaciones_cobrador_leer': ['ubicacion_ajena'],
    'prestamo_desembolsar_aprobado_por_mi': ['politica_permisiva'],
}

assert set(EXPECTED) == set(CASE_NAMES), set(EXPECTED) ^ set(CASE_NAMES)
assert len(CASE_NAMES) == len(set(CASE_NAMES))
assert all(set(row) == set(PERSONAS) for row in EXPECTED.values())


# =========================================================================================
# CODE: caso → código de permiso que exigirá el endpoint tras Tasks 9–11 (D6, R7), o None
# para los casos con regla propia fuera del catálogo. `DEFAULT_ROLE_PERMISSIONS`
# (apps/users/permissions_catalog.py) debe dar, para cada uno de los 8 roles, el mismo
# sí/no que `permitido_hoy` — lo comprueba apps/users/tests/test_roles_model.py.
# =========================================================================================
CODE = {
    'prestamo_aprobar': 'loans.approve',
    'prestamo_rechazar': 'loans.reject',
    # El 200/400 lo decide la exención maker-checker de admin/dueño (regla aparte, R3/R4);
    # el permiso de entrar al endpoint es loans.disburse.
    'prestamo_desembolsar_aprobado_por_mi': 'loans.disburse',

    'cliente_crear': 'customers.create',
    # Subir un documento modifica la ficha del cliente; verificar/rechazar es aparte.
    'cliente_documento_crear': 'customers.edit',
    'prestamo_crear': 'loans.create',
    'garantia_crear': 'loans.edit',
    'plantilla_contrato_crear': 'contracts.templates',
    'contrato_crear': 'contracts.create',
    'garante_crear': 'loans.edit',
    'pago_confirmar': 'payments.void',  # R6: confirmar/cancelar exigen anular, no registrar
    'pago_cancelar': 'payments.void',
    'cliente_leer': 'customers.view',

    'pago_registrar': 'payments.create',
    # Task 14: la puerta es payments.void; la vista exige además motivo y el TOTP de un
    # dueño o admin con 2FA.
    'pago_revertir': 'payments.void',
    'pago_vista_previa': 'payments.create',
    'mora_condonar': 'late_fees.waive',
    'mora_condonacion_anular': 'late_fees.waive',
    'mora_condonaciones_leer': 'loans.view',

    'recordatorio_crear': 'collections.reminders',
    'contacto_cobro_crear': 'collections.contacts',
    'telefono_cliente_crear': 'collections.contacts',
    'correo_cliente_crear': 'collections.contacts',
    'visita_cobrador_crear': 'collections.mobile',
    'ubicacion_cobrador_ping': 'collections.mobile',
    # Alcance: el código decide si se ven las visitas de otros cobradores (VISIBLE).
    'visitas_de_otro_cobrador': 'collections.supervise',

    # CanLookupCedula acepta customers.create O customers.edit (restricción global del
    # padrón) y su 403 nombra customers.create. Cambio intencional D5 (R8) en EXPECTED.
    'cedula_consultar': 'customers.create',

    # Crear/editar caja exigen hoy CanManageCashOperations (los mismos roles que abrir
    # turno); borrarla, además dueño/admin → cashbox.registers («Administrar cajas»).
    'caja_crear': 'cashbox.open',
    'caja_borrar': 'cashbox.registers',
    'turno_abrir': 'cashbox.open',
    'turno_cerrar': 'cashbox.close',
    'movimiento_caja_crear': 'cashbox.movements',
    'cuenta_banco_crear': 'cashbox.registers',
    # Conteo de billetes de apertura o cierre: se registra como movimiento de caja.
    'conteo_denominaciones_crear': 'cashbox.movements',

    'ajustes_tenant_editar': 'settings.edit',

    # La lista queda abierta y filtrada por queryset: el código decide si se ven los
    # registros (VISIBLE); stats y detalle lo exigen directamente.
    'auditoria_lista': 'settings.audit',
    'auditoria_stats': 'settings.audit',

    'ia_config_editar': 'settings.edit',

    'secuencia_fiscal_crear': 'billing.create',
    'factura_estado_dgii': 'billing.submit',  # acción DGII aunque sea GET
    'secuencia_fiscal_leer': 'billing.view',
    'proveedor_ecf_config_editar': 'billing.config',

    'whatsapp_enviar': 'comms.whatsapp',
    'tarea_crear': 'comms.tasks',
    # Leer el tablero está abierto a todos hoy; comms.tasks queda para escribir.
    'tarea_leer': 'comms.view',

    'usuario_crear': 'team.create',
    'usuario_editar': 'team.edit',
    'usuario_desactivar': 'team.delete',
    # R4: dar el rol admin es sólo del dueño/superusuario, siempre; no es un código.
    'usuario_asignar_admin': None,
    # Cambiar el rol de alguien (aquí, el del dueño, que el serializer rechaza con 400).
    'dueno_cambiar_rol': 'team.assign_roles',
    'dueno_desactivar': 'team.edit',  # PATCH is_active
    'usuario_reemplazar': 'team.edit',
    'rol_leer': 'team.view',
    'rol_crear': 'team.assign_roles',
    'rol_editar': 'team.assign_roles',
    'rol_borrar': 'team.assign_roles',
    'catalogo_leer': None,  # sólo sesión: el editor de roles y el shell lo leen

    # Lecturas
    'prestamo_leer': 'loans.view',
    'cliente_documento_leer': 'customers.documents.view',
    'garantia_leer': 'loans.view',
    'garante_leer': 'loans.view',
    'contrato_leer': 'contracts.view',
    'plantilla_contrato_leer': 'contracts.view',  # contracts.templates queda para escribir
    'pago_leer': 'payments.view',
    'pago_stats': 'payments.view',
    'pago_exportar': 'payments.view',
    'recordatorio_leer': 'collections.view',
    'contacto_cobro_leer': 'collections.view',
    'telefono_cliente_leer': 'collections.view',
    'correo_cliente_leer': 'collections.view',
    # Alcance: el código decide si se ven las ubicaciones de otros cobradores (VISIBLE).
    'ubicaciones_cobrador_leer': 'collections.supervise',
    'caja_leer': 'cashbox.view',
    'turno_leer': 'cashbox.view',
    'movimiento_caja_leer': 'cashbox.view',
    'cuenta_banco_leer': 'cashbox.view',
    'factura_leer': 'billing.view',
    'certificado_leer': 'billing.view',
    'proveedor_ecf_config_leer': 'billing.view',  # billing.config queda para escribir
    'equipo_leer': 'team.view',
    'ajustes_tenant_leer': None,  # regla propia: identidad de la financiera (R13)
    'ia_config_leer': 'settings.view',
    'ia_agentes_leer': 'ai.access',
    'busqueda_global': None,  # regla propia: abierta; cada sección exige su código
    'dashboard_gerencia': None,  # regla propia: abierto; cada bloque exige su código
    'dashboard_cobranza': 'collections.view',
    'auditoria_detalle': 'settings.audit',  # fuera de alcance → 404 (DENEGADO)

    # Ediciones y borrados
    'cliente_editar': 'customers.edit',
    'cliente_borrar': 'customers.delete',
    'prestamo_editar': 'loans.edit',
    # No hay loans.delete en el catálogo aprobado: borrar un préstamo (sólo en borrador)
    # es una edición del expediente.
    'prestamo_borrar': 'loans.edit',
    'garantia_editar': 'loans.edit',
    'garantia_borrar': 'loans.edit',
    'garante_editar': 'loans.edit',
    'garante_borrar': 'loans.edit',
    'plantilla_contrato_editar': 'contracts.templates',
    'plantilla_contrato_borrar': 'contracts.templates',
    'tarea_editar': 'comms.tasks',
    'tarea_borrar': 'comms.tasks',
    'caja_editar': 'cashbox.open',  # igual que caja_crear
    'cuenta_banco_editar': 'cashbox.registers',

    # Acciones
    'cliente_documento_verificar': 'customers.documents.verify',
    'cliente_documento_rechazar': 'customers.documents.verify',
    # El catálogo sólo tiene contracts.view/create/templates: todas las acciones sobre un
    # contrato (regenerar, firmas, activar, cancelar, archivar, enviar a firma) son parte
    # de generarlo y formalizarlo → contracts.create.
    'contrato_regenerar': 'contracts.create',
    'contrato_firmar_cliente': 'contracts.create',
    'contrato_firmar_oficial': 'contracts.create',
    'contrato_activar': 'contracts.create',
    'contrato_cancelar': 'contracts.create',
    'contrato_archivar': 'contracts.create',
    'contrato_desarchivar': 'contracts.create',
    'contrato_enviar_a_firma': 'contracts.create',
    # El certificado digital es la llave con que se firman los e-CF.
    'certificado_crear': 'billing.sign',

    # Constructora (permission_codes de apps/constructora/views.py)
    'cstr_proyecto_leer': 'constructora.projects.view',
    'cstr_edificio_leer': 'constructora.projects.view',
    'cstr_tipo_unidad_leer': 'constructora.projects.view',
    'cstr_unidad_leer': 'constructora.projects.view',
    'cstr_proyecto_mapa_unidades': 'constructora.projects.view',
    'cstr_proyecto_resumen': 'constructora.projects.view',
    'cstr_proyecto_detalle': 'constructora.projects.view',
    'cstr_edificio_detalle': 'constructora.projects.view',
    'cstr_tipo_unidad_detalle': 'constructora.projects.view',
    'cstr_unidad_detalle': 'constructora.projects.view',
    'cstr_proyecto_crear': 'constructora.projects.manage',
    'cstr_proyecto_editar': 'constructora.projects.manage',
    'cstr_proyecto_borrar': 'constructora.projects.manage',
    'cstr_edificio_crear': 'constructora.projects.manage',
    'cstr_unidades_en_bloque': 'constructora.projects.manage',
    'cstr_galeria_leer': 'constructora.projects.view',
    'cstr_galeria_subir': 'constructora.projects.manage',
    'cstr_galeria_reordenar': 'constructora.projects.manage',
    'cstr_galeria_editar': 'constructora.projects.manage',
    'cstr_galeria_borrar': 'constructora.projects.manage',
    'cstr_edificio_editar': 'constructora.projects.manage',
    'cstr_edificio_borrar': 'constructora.projects.manage',
    'cstr_tipo_unidad_crear': 'constructora.projects.manage',
    'cstr_tipo_unidad_editar': 'constructora.projects.manage',
    'cstr_tipo_unidad_borrar': 'constructora.projects.manage',
    'cstr_unidad_crear': 'constructora.projects.manage',
    'cstr_unidad_editar': 'constructora.projects.manage',
    'cstr_unidad_borrar': 'constructora.projects.manage',
    'cstr_venta_leer': 'constructora.sales.view',
    'cstr_venta_exportar': 'constructora.sales.view',
    'cstr_venta_detalle': 'constructora.sales.view',
    'cstr_plan_preview': 'constructora.sales.create',
    'cstr_venta_crear': 'constructora.sales.create',
    'cstr_venta_cancelar': 'constructora.sales.cancel',
    'cstr_venta_entregar': 'constructora.sales.create',
    'cstr_venta_pagos_leer': 'constructora.sales.view',
    'cstr_venta_pago_crear': 'constructora.payments.create',
    'cstr_pago_confirmar_deposito': 'constructora.payments.confirm_deposit',
    'cstr_pago_anular': 'constructora.payments.void',
    'cstr_pago_comprobante_ver': 'constructora.sales.view',
    'cstr_pago_comprobante_subir': 'constructora.payments.create',
    'cstr_pago_comprobante_quitar': 'constructora.payments.create',
    'cstr_plan_previsualizar': 'constructora.sales.edit_plan',
    'cstr_plan_aplicar': 'constructora.sales.edit_plan',
    'cstr_plan_revisiones': 'constructora.sales.view',
    'cstr_impreso_balance': 'constructora.sales.view',
    'cstr_impreso_estado': 'constructora.sales.view',
    'cstr_impreso_recibo': 'constructora.sales.view',
    'cstr_venta_avisos_leer': 'constructora.sales.view',
    'cstr_venta_enviar_balance': 'constructora.payments.create',
    'cstr_venta_aviso_interruptor': 'constructora.sales.create',
    'cstr_venta_cocomprador': 'constructora.sales.create',
    'cstr_venta_promesa_firmada': 'constructora.sales.create',
    'cstr_impreso_promesa': 'constructora.sales.view',
    'cstr_borrador_leer': 'constructora.sales.create',
    'cstr_borrador_crear': 'constructora.sales.create',
    'cstr_borrador_detalle': 'constructora.sales.create',
    'cstr_borrador_editar': 'constructora.sales.create',
    'cstr_borrador_borrar': 'constructora.sales.create',
    'cstr_tasa_hoy': 'constructora.sales.view',
    'cstr_tasas_leer': 'constructora.sales.view',
    'cstr_tasa_manual_crear': 'constructora.settings',
    'cstr_ajustes_leer': 'constructora.settings',
    'cstr_reglas_leer': 'constructora.sales.view',
    'cstr_ajustes_editar': 'constructora.settings',
    'cstr_ajustes_rotar_clave': 'constructora.settings',
    'cstr_ajustes_ejemplo_promesa': 'constructora.settings',
    'cstr_ajustes_impacto_bloqueo': 'constructora.settings',
    'cstr_prospecto_leer': 'constructora.leads.view',
    'cstr_prospecto_exportar': 'constructora.leads.view',
    'cstr_prospecto_detalle': 'constructora.leads.view',
    'cstr_prospecto_crear': 'constructora.leads.manage',
    'cstr_prospecto_editar': 'constructora.leads.manage',
    'cstr_comision_leer': 'constructora.commissions.view',
    'cstr_comision_exportar': 'constructora.commissions.view',
    'cstr_comision_detalle': 'constructora.commissions.view',
    'cstr_comision_comprobante': 'constructora.commissions.view',
    'cstr_comision_resumen': 'constructora.commissions.view',
    'cstr_comision_editar': 'constructora.commissions.manage',
    'cstr_comision_ganar': 'constructora.commissions.manage',
    'cstr_comision_pagar': 'constructora.commissions.manage',
    'cstr_comision_cancelar': 'constructora.commissions.manage',
    'cstr_comision_pagar_lote': 'constructora.commissions.manage',
    'cstr_vendedores_leer': 'constructora.sales.view',
    'cstr_vendedor_ficha': 'constructora.settings',
    'cstr_vendedor_foto_subir': 'constructora.settings',
    'cstr_vendedor_foto_quitar': 'constructora.settings',
    'cstr_vendedor_alta': 'constructora.settings',
    'cstr_vendedor_candidatos': 'constructora.settings',
}

# Respuesta que significa «denegado» cuando no es 403 (restricción por queryset).
DENEGADO = {'auditoria_detalle': {404}}


def permitido_hoy(case, persona):
    """¿La persona pasa HOY el chequeo del caso? Alcance → VISIBLE; si no, no denegado."""
    if case in VISIBLE:
        return VISIBLE[case][persona]
    return EXPECTED[case][persona] != DENEGADO.get(case, {403})


# (caso, rol) cuyo resultado cambiará A PROPÓSITO al pasar a permisos, con el motivo.
# El test de coherencia exige que éstas sean exactamente las discrepancias.
# Vacío: el único cambio previsto (cedula_consultar para cobrador y supervisor, R8) ya está
# aplicado en EXPECTED (Task 9).
CAMBIOS_PREVISTOS = {}

assert set(CODE) == set(CASE_NAMES), set(CODE) ^ set(CASE_NAMES)
