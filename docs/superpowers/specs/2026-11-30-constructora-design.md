# Vertical Constructora — spec

- **Fecha:** 2026-11-30
- **Piloto:** Martinsa, SRL (hoy usa SEANE en FoxPro)
- **Fuentes:** reunión del 2026-11-05 (`docs/reuniones/2026-11-05-yuli-martinsa.md`), grupo 12 «14 · Constructora» del canvas (v86) y las respuestas de Juan del 2026-11-06 y del 2026-11-30
- **Estado:** borrador para revisar. Después sigue el plan de implementación.

## 1. Qué es

Es un módulo para que una constructora venda las unidades de un proyecto (apartamentos o casas) y cobre el **inicial** en cuotas. El inicial incluye la separación, la firma, los pagos adicionales y las cuotas mensuales. CrediFlux **no** cobra el saldo a la entrega (~75 %), que el comprador paga con su banco. El sistema sólo lo muestra y lo imprime.

La venta **no es un préstamo**. No tiene tasa ni mora. Las cuotas son irregulares, la moneda va por proyecto y hay tasa de cambio. Por eso usa modelos propios y no se apoya en `Loan`.

## 2. Decisiones tomadas

| # | Decisión | Fuente |
|---|---|---|
| D1 | Sirve para cualquier constructora. Martinsa es el piloto. | Juan, 06-nov |
| D2 | La venta es un modelo aparte de `Loan`. | Juan, 06-nov |
| D3 | Cada proyecto tiene su moneda, pero los pagos pueden llegar en US$ o RD$ y se convierten a la tasa del día. | Juan, 06-nov |
| D4 | CrediFlux cobra el inicial. El saldo a la entrega es informativo. | Juan, 06-nov |
| D5 | La migración desde SEANE queda para después. Primero se hace el módulo. | Juan, 05-nov |
| D6 | **La financiera de Martinsa va en la misma cuenta.** Un tenant tiene préstamos y ventas a la vez. | Juan, 30-nov |
| D7 | La tasa sale del Banco Central por defecto y se puede cambiar a mano. | Juan, 30-nov |
| D8 | La disponibilidad se publica **por la API** para que cada constructora la integre en su web por código. | Juan, 30-nov |
| D9 | Hay un botón aparte, «Nueva venta», para que nadie lo confunda con «Crear préstamo». | Reunión |
| D10 | Cada unidad tiene una foto o miniatura y un plano. El plano viene del tipo de unidad y cada unidad puede tener uno propio. | Juan, 06-nov (v86) |

### Qué cambia por D6

- La Constructora es un **módulo que se suma**, no un «tipo de entidad» que excluye a los demás. Un tenant puede tener Préstamos y Constructora encendidos a la vez.
- En el canvas, el grupo 12 quita del menú Préstamos, SAN, Calculadora y Cobranza (`HIDE` en `_tools/make_constructora.py`). **Eso ya no aplica a Martinsa.** Hay que ajustar el canvas para que el grupo Constructora aparezca **junto** a Operación. Esos ítems sólo se ocultan si el tenant tiene apagado el módulo de Préstamos.
- El cliente es **el mismo modelo `Customer`**. Un comprador de apartamento puede tener además un préstamo con la financiera, y la búsqueda por cédula o pasaporte (padrón JCE) sirve para los dos casos.
- Caja, roles, auditoría, comunicaciones y usuarios se comparten.

## 3. Lo que queda fuera

- Migrar los datos de SEANE (va en un spec aparte).
- Cobrar, dar seguimiento o tramitar con el banco el saldo a la entrega.
- Interés, mora y cargos por atraso en las ventas.
- Contabilidad de la constructora (costos de obra, suplidores, comisiones de vendedores). Las comisiones se anotan como pregunta abierta en el §11.
- Cambios al flujo de la financiera. Usa los préstamos que ya existen.

## 4. Cómo se activa

- En `Tenant` va un campo nuevo, `modules` (JSONField, una lista de códigos: `["loans", "constructora"]`). Los tenants que ya existen nacen con `["loans"]`. Sólo lo edita el admin de la plataforma, igual que `require_2fa`.
- Si el tenant no tiene el módulo, el backend responde 404 en todas las rutas de la Constructora. Lo hace un permiso de DRF del estilo `ModuleEnabled('constructora')`.
- `/api/auth/me` (o su equivalente) devuelve los `modules` del tenant, y con eso el frontend arma el menú.
- Este campo es la semilla de la modularización de F6 (`Module`/`TenantSubscription`). Por ahora no hay precios ni planes.

## 5. Modelos (app nueva `apps.constructora`, tenant)

Todos los modelos heredan `UUIDModel` y `AuditModel`. Los montos usan `djmoney`, con la moneda del proyecto salvo cuando se indica otra cosa.

**Project**
- Nombre, código (p. ej. `GAB3`), ubicación, foto, moneda (`USD`/`DOP`) y estado (`planificado`, `en_venta`, `cerrado`).
- Valores por defecto del plan: % de inicial (25), separación (1,000), firma (2,000), número de cuotas (40) y frecuencia (mensual; por ahora es la única).
- Regla de precio opcional: precio base + incremento por piso (en Gabriel III es +2,500 por piso).

**Building**
- Proyecto, nombre (`Edificio 3`) y número de pisos. Un proyecto de casas usa un solo «bloque».

**UnitType**
- Proyecto, nombre (`Tipo A · 3 hab`), m², habitaciones, baños, plano (archivo) y miniatura.

**Unit**
- Edificio, piso, número (`302`), tipo, m² (por defecto los del tipo), precio de lista, foto propia opcional y plano propio opcional (si no tiene, usa el del tipo).
- Estado: `disponible` · `bloqueada` · `vendida`.
- `unique(building, number)`.

**Sale**
- Número `VT-AAAA-NNNN`, cliente (`Customer`), unidad, vendedor (usuario), fecha de separación.
- Precio pactado (puede diferir del de lista), % de inicial, monto del inicial y saldo a la entrega (calculado).
- Moneda, que se toma del proyecto y no cambia.
- Estado: `borrador` → `separada` (reserva la unidad y la deja bloqueada) → `activa` (se confirmó el depósito de la separación y la unidad pasa a vendida) → `inicial_saldado` → `entregada`. Fuera de esa secuencia está `cancelada`, que libera la unidad.
- **Candado:** `UniqueConstraint(unit, condition=status in {separada, activa, inicial_saldado, entregada})`. Además, al crear o cambiar la venta se toma `select_for_update` sobre la unidad. Así dos ventas no pueden tomar la misma unidad aunque lleguen al mismo tiempo.

**PlanRevision**
- Venta, número de versión, quién lo hizo, cuándo, motivo y una copia de los ítems pendientes anteriores (JSON).

**PlanItem** (el plan de pagos)
- Venta, tipo (`separacion`, `firma`, `adicional`, `cuota`, `entrega`), número de orden, fecha, monto, monto pagado y estado (`pendiente`, `parcial`, `pagado`).
- El ítem `entrega` es informativo: no se cobra y no cuenta como vencido.

**SalePayment**
- Venta, fecha, monto recibido y su moneda, tasa usada, origen de la tasa (`bcrd` o `manual`), `tasa_editada` (bool), monto convertido a la moneda del proyecto.
- Método, referencia o banco, `deposito_confirmado` (bool + quién lo confirmó y cuándo), recibo y anulación.
- El recibo se imprime en la moneda en que llegó el dinero y muestra la conversión.

**PaymentAllocation**
- Pago, ítem del plan y monto (en la moneda del proyecto).

**ExchangeRate** (lo pueden usar también otros módulos)
- Fecha, par (`USD/DOP`), tasa de compra, tasa de venta, origen (`bcrd` o `manual`), quién la puso.
- `unique(fecha, par, origen)`.

## 6. Reglas de negocio

**Generar el plan.** Se parte del inicial (precio × %). Se restan la separación, la firma y los adicionales, y lo que queda se reparte en N cuotas mensuales desde la fecha de la primera. Cada cuota se redondea al centavo y **la última absorbe la diferencia**.
- Caso canónico (VT-2025-0042): inicial 33,473.50; resto 20,473.50; 39 cuotas de 511.84 y la última de 511.74.
- Todo el plan es editable antes de activar la venta: se pueden mover fechas, cambiar montos y agregar o quitar adicionales. Siempre tiene que cumplirse que la suma de los ítems cobrables sea igual al inicial.

**Aplicar un pago.**
1. Se convierte a la moneda del proyecto con la tasa del pago.
2. Se aplica a los ítems pendientes en orden de fecha. Si el usuario elige ítems a mano, se respeta su selección. Esto cubre el caso de quien adelanta un adicional.
3. Si sobra dinero, se abona al siguiente pago pendiente, y si lo cubre, al que sigue (decidido por Juan el 30-nov). No cambia el número de cuotas ni los montos del plan.

**Reacomodar el plan.** El cliente puede pedir que se reparta distinto lo que le falta por pagar, en cualquier momento y no sólo al crear la venta. Por ejemplo: «pago 300 los próximos 3 meses porque después recibo más dinero, y luego subo la cuota».
- El reacomodo trabaja por **tramos**. Por ejemplo, 3 cuotas de 300 y después el resto en partes iguales hasta la fecha final. También se puede editar cuota por cuota, agregar o quitar adicionales y mover fechas.
- Sólo toca los ítems **pendientes**. Los pagados y los parcialmente pagados (en su parte pagada) no cambian.
- Regla fija: la suma de los ítems pendientes nuevos tiene que dar exactamente el saldo pendiente del inicial. El redondeo se lo lleva la última cuota del tramo final.
- Se pide confirmación si el plan termina después de la fecha de entrega del proyecto o si un tramo deja la cuota por debajo de un mínimo configurable.
- Cada reacomodo guarda una **versión** del plan (`PlanRevision`: quién, cuándo, motivo y el plan anterior) y queda en `AuditLog`. En la ficha de la venta se puede ver el historial de versiones.
- Hace falta el permiso `constructora.sales.edit_plan`. Al terminar, se ofrece imprimir el balance de cuotas nuevo o enviárselo al comprador.

**Tasa del día.**
- Una tarea de Celery Beat trae cada mañana la tasa del Banco Central y crea un `ExchangeRate` con origen `bcrd`.
- Si falla, se usa la última tasa disponible, se marca con un aviso y se avisa al admin.
- En Configuración › Constructora se puede poner la tasa del día a mano, lo que crea un registro `manual` que gana sobre el del BCRD de ese día.
- En cada pago la tasa viene precargada y se puede cambiar. Cambiarla exige el permiso `constructora.rate.override`, deja `tasa_editada=True` y queda en `AuditLog` con la tasa original y la nueva.

**Estados de la unidad.**
- Crear una venta separada pone la unidad en `bloqueada`.
- Confirmar el depósito de la separación la pasa a `vendida`.
- Cancelar la venta la devuelve a `disponible`, siempre con un motivo y con auditoría. Si había dinero cobrado, la devolución se registra aparte.

**Avisos.** Cuando se registra un pago, el comprador recibe su balance de cuotas por correo o WhatsApp (`apps.communications`), según lo que se configure por proyecto. Viene encendido por defecto.

**Impresos (PDF).** Balance de cuotas, estado del cliente (pagos recibidos) y recibo de pago. Ya están dibujados en `print-sale-balance.html` y `print-sale-statement.html`. Llevan el membrete del tenant.

**Montos y moneda.** Las ventas usan la moneda del proyecto. Cuando no hay proyecto de por medio, como en los reportes generales del tenant, rige la regla de siempre: **RD$**. Nunca se muestra «USD» suelto sin el contexto del proyecto.

## 7. API

**Interna** (con JWT y permisos de rol), bajo `/api/constructora/`:
- `projects/`, `projects/{id}/units/` (mapa de unidades), `unit-types/`, `buildings/`
- `sales/`, `sales/{id}/plan/`, `sales/{id}/payments/`, `sales/{id}/cancel/`, `sales/{id}/confirm-deposit/`
- `sales/{id}/balance.pdf`, `sales/{id}/statement.pdf`, `payments/{id}/receipt.pdf`
- `exchange-rates/` (listar, ver la de hoy y ponerla a mano)
- `plan-preview/` (calcula un plan sin guardarlo, para el asistente «Nueva venta»)

**Pública de disponibilidad** (D8), bajo `/api/public/v1/`, en el host del tenant:
- `GET projects/` y `GET projects/{code}/units/` devuelven por cada unidad: edificio, piso, número, tipo, m², habitaciones, estado (`disponible`/`no_disponible`; `bloqueada` y `vendida` no se distinguen hacia afuera), precio (si el proyecto lo publica), URL de la miniatura y URL del plano.
- `POST projects/{code}/inquiries/` recibe la solicitud de una unidad (nombre, teléfono, correo, unidad y mensaje). Crea un **prospecto**, no un cliente ni una venta, y avisa al equipo.
- Autenticación con una **clave pública por tenant** (`X-CrediFlux-Key`), que se puede rotar desde Configuración. Sólo da acceso de lectura y al POST de solicitudes.
- CORS limitado a los orígenes que configure el tenant (p. ej. `https://martinsa.com.do`).
- Throttle por clave y por IP. El POST lleva además un honeypot o captcha opcional.
- No expone ningún dato de compradores ni montos cobrados.
- Se documenta en Swagger y con un ejemplo de integración (fetch + HTML). La página `availability-public.html` del canvas queda como **ejemplo de referencia**, que se puede servir desde CrediFlux si el cliente no tiene quien programe.

## 8. Permisos (se suman al catálogo de D6)

Un módulo nuevo, `constructora`, con estos permisos:
- `constructora.projects.view`, `constructora.projects.manage`
- `constructora.sales.view`, `constructora.sales.create`, `constructora.sales.edit_plan`, `constructora.sales.cancel`
- `constructora.payments.create`, `constructora.payments.confirm_deposit`, `constructora.payments.void` (con el mismo TOTP de dueño o admin que los pagos de préstamos)
- `constructora.rate.override`
- `constructora.settings` (tasa, clave pública, CORS y avisos)

Los roles de sistema nacen así: dueño y admin con todos; gerente con todo menos `settings`; cajero con `payments.create` y `view`; el resto sin nada. Este reparto se puede ajustar en la revisión.

## 9. Frontend

Hay que implementar las pantallas del grupo 12: `projects-list`, `project-detail` (mapa de unidades), `project-new`, `sales-list`, `sale-new` (asistente con el cliente, la unidad y el plan, más la vista previa), `sale-detail`, `sale-payment` y `settings-constructora`, además de los impresos.

Siguen las convenciones de F3: `cf-root`, clases `cf-*`, DataTable ordenable por cabecera y la navegación por `@/lib/navigation`.

El grupo «Constructora» del menú aparece sólo si `modules` incluye `constructora` y el usuario tiene `constructora.*.view`.

## 10. Pruebas

- **Plan:** el caso canónico (511.84 / 511.74), que la suma sea igual al inicial y los redondeos con N = 1, 36 y 40.
- **Candado:** dos ventas simultáneas sobre la misma unidad (prueba con transacciones). Además, que cancelar libere la unidad y que una unidad vendida no se pueda tomar.
- **Pagos:** pago en RD$ a un proyecto en US$ (conversión y redondeo), pago parcial, adelanto de un adicional, sobrepago, anulación con TOTP y tasa editada sin permiso (403).
- **Tasa:** que la tarea del BCRD falle y quede la última tasa con aviso, y que la tasa manual gane sobre la del BCRD.
- **API pública:** sin clave (401), con la clave de otro tenant (401), un origen fuera de la lista (sin CORS), que no salgan datos de compradores, el throttle y que la solicitud cree un prospecto.
- **Módulo:** tenant sin `constructora` (404 en todas las rutas) y tenant con los dos módulos (préstamos y ventas conviven).
- **Matriz de autorización:** sumar los casos de constructora a `tests/authz_cases.py`.

## 11. Preguntas abiertas

1. ~~Fuente del BCRD~~: decidido por Juan el 30-nov, **temporalmente divisa.do**. Se busca otra fuente más adelante.
   - Llamada: `GET https://api.divisa.do/v1/rates?currency=USD&entity=bcrd`, con `Authorization: Bearer $DIVISA_API_KEY`. Responde `kind=reference` e `isOfficialSource=true`, con `buy` y `sell` como strings decimales (no float), `effectiveDate` (el día que publicó el BCRD, que puede ser anterior a hoy), `lastCheckedAt` y `stale`.
   - Muestra del 30-nov: compra 60.6460 y venta 61.1019, con `effectiveDate` del 27-nov.
   - Para el historial hay que pedir `/v1/rates/history/series` con `kind=reference`. El `kind` por defecto es `commercial` y devuelve todo vacío para el bcrd.
   - **Cuota:** 1,000 llamadas al día por cuenta, 60 por minuto, y se reinicia a la medianoche de RD. divisa.do consulta a las 08:00, 12:00 y 17:00. La tarea de Celery consulta **una vez por plataforma**, no por tenant, unas 3 veces al día, y guarda el resultado en `ExchangeRate` (en el esquema public o compartido). Nunca se consulta por cada pago. Se usa ETag (`If-None-Match`), aunque las respuestas 304 también cuentan contra la cuota.
   - Se guarda `effectiveDate` como la fecha de la tasa y su origen es `bcrd` (vía divisa).
   - **Términos de uso:** hay que mostrar el crédito «Tasa: Divisa» con enlace a https://divisa.do donde se ve la tasa. Tampoco se puede cachear en caches compartidos de terceros ni revender. Además dicen que, para fijar pagos o emitir documentos fiscales, primero hay que acordar con ellos la fuente y las reglas. **Esto toca de lleno el uso que le damos.** Mientras no haya ese acuerdo, la tasa de divisa sólo **precarga** el campo, el usuario la confirma o la cambia en cada pago, y el recibo dice «Tasa BCRD del {fecha}».
   - La API key va en la variable de entorno `DIVISA_API_KEY`, nunca en el repo. Hay que agregarla a `.env.production.example`.
2. ~~Sobrepago~~: decidido. Lo que sobra se abona al siguiente pago, y el cliente puede reacomodar los pagos por tramos (ver §6, «Reacomodar el plan»).
3. ~~Caja~~: decidido. Cada pago entra a una **caja** (como `CashMovement` dentro de la sesión abierta, con un tipo de movimiento nuevo, `sale_payment`) o a una **cuenta bancaria** (depósito o transferencia). Al registrar el pago se elige el destino.
   - En el backend todavía no hay cuentas bancarias. Están dibujadas en el grupo 9, Finanzas (`bank-accounts.html`), pero no se han programado. Propuesta: crear en esta fase un `BankAccount` mínimo (banco, nombre, número enmascarado, moneda y si está activa) en un lugar que Finanzas pueda reutilizar después, y un `BankMovement` para los depósitos. La conciliación y los saldos completos quedan para Finanzas.
   - Confirmar el depósito (`deposito_confirmado`) aplica sólo a los pagos con destino banco.
4. ~~Precio público~~: decidido. La API **sí** devuelve el precio. El ajuste por proyecto para ocultarlo se mantiene, pero viene encendido.
5. ~~Comisión~~: decidido. Se registra y es **opcional**.
   - En Configuración, por proyecto: comisión encendida o apagada, tipo (`porcentaje` del precio o `monto fijo`), valor y cuándo se gana (`al_firmar`, `al_saldar_inicial` o `manual`).
   - Cada venta guarda su vendedor y una `Commission` (vendedor, base, tasa o monto, monto, estado `pendiente` → `ganada` → `pagada`, con fecha y referencia del pago). El monto se puede cambiar a mano en una venta, con auditoría.
   - Un reporte de comisiones por vendedor y período.
   - Pagar la comisión registra un egreso de caja o banco.
   - Permisos: `constructora.commissions.view`, `constructora.commissions.manage`.
6. ~~Prospectos~~: decidido, **las dos cosas**. La solicitud de la web crea un `Lead` (proyecto, unidad, nombre, teléfono, correo, mensaje, origen y estado `nuevo` → `contactado` → `convertido`/`descartado`) **y** avisa al equipo por correo o WhatsApp.
   - Desde el lead se puede iniciar «Nueva venta» con los datos ya llenos (pasa a `convertido`).
   - Una lista de prospectos, que necesita una pantalla nueva en el canvas.
   - Permiso: `constructora.leads.view`/`manage`.

**Ya no quedan preguntas abiertas.** Hay que dibujar en el canvas lo nuevo: el reacomodo por tramos, el destino caja o banco en el pago, las comisiones y los prospectos.

## 12. Próximos pasos

1. ~~Juan responde el §11~~ (hecho el 30-nov).
2. Ajustar el canvas del grupo 12: el menú ya no oculta los préstamos (D6), la disponibilidad pasa a ser API + ejemplo (D8), la tasa queda como BCRD editable con el crédito a Divisa (D7) y se dibujan las pantallas nuevas (reacomodo por tramos, destino caja o banco, comisiones y prospectos). Después, aprobar la v87.
3. Escribir el plan de implementación en `docs/superpowers/plans/`.
