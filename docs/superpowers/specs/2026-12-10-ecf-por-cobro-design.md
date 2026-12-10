# e-CF automático por cobro — diseño

Fecha: 2026-12-10 · Estado: borrador para aprobación de Juan

## 1. Intención

Que la financiera que usa CrediFlux esté en regla con la DGII sin trabajo manual: cada cobro
de préstamo genera solo su comprobante fiscal electrónico (e-CF) por la parte que es ingreso
(interés y mora), nunca por el capital, emitido a través de NexConnect.

Por qué: la DGII exige sustentar intereses y moras con comprobante fiscal, sin el capital
(CA4504, CA3311, hilo «capital, interés y mora» de la Comunidad de Ayuda), y respondió el
8-sep-2026 que es «uno por cada cobro», no un consolidado mensual. La Ley 32-23 obliga a que
ese comprobante sea electrónico; para pequeños y micro el plazo venció el 15-nov-2026 y la
DGII fijará nuevas fechas en el primer trimestre de 2027.

Estas fuentes son respuestas del foro de ayuda de la DGII, no normas. Un contador debe validar
el tratamiento antes de encenderlo en producción para una financiera real (ver §10).

## 2. Punto de partida (rama `feat/f3-ui` = `github/v2` = producción v1.2.0)

`master` local está 306 commits detrás; **la rama de trabajo sale de `feat/f3-ui`**.

Ya existe:
- `apps.billing`: `Invoice` (con FK `loan`, `payment`, `customer`, `reference_invoice`),
  `InvoiceItem`, `ECFSubmission`, `NexConnectWebhookEvent`.
- Proveedor NexConnect completo (`billing/services/nexconnect/`): emite E31/E32 con
  Idempotency-Key `crediflux-invoice-{id}`, consulta estado, anula con E34 por el total,
  recibe webhooks firmados por tenant.
- `loans.PaymentAllocation`: una línea por cuota tocada con `late_fee_paid`, `interest_paid`,
  `principal_paid`, `interest_waived`. `LoanPayment` guarda los totales.
- Un pago queda `completed` al crearse (`loans/serializers.py`, ~línea 709) o al confirmarse
  (`LoanPaymentViewSet.confirm`, `loans/views.py` ~1783). Se revierte en
  `LoanPaymentViewSet.reverse` (~1946), dentro de una transacción con el préstamo bloqueado.
- Ajustes e-CF del tenant: `ecf_provider`, `dgii_environment`, `ecf_provider_api_key`,
  webhook. Pantalla `frontend/app/settings/ecf/page.tsx`.

NexFacturas y NexConnect API (leído en el repo `nexconnect`, 10-dic-2026):
- NexFacturas no es un sistema aparte: son apps `api/nexfacturas_*` del mismo backend. Ambos
  escriben el mismo `ecf.Invoice` por la misma función (`create_and_emit_invoice`,
  `api/ecf/services.py`). NexFacturas solo tiene un modelo de borrador.
- Misma organización, mismo emisor (RNC), mismas secuencias de eNCF (bloqueo por fila en
  `ecf/ncf.py`) y misma tabla de clientes (`ecf.Customer`, `get_or_create` por RNC al emitir).
- Por eso lo que CrediFlux emite con su clave `nxc_` **ya aparece** en NexFacturas si la
  organización lo tiene activo: lista de facturas, CxC, 607 y, con el módulo contable
  encendido, el asiento al aceptarse.
- La API pública da XML firmado, `codigo_seguridad` y `fecha_firma`; **no** da el PDF de la
  representación impresa (solo existe para la sesión de oficina) ni envía nada al comprador.
- La API acepta E33 y E34 parcial además del E34 total.
- No hay campo de origen en el documento; solo `metadata` libre, que CrediFlux ya envía
  (`crediflux_invoice_id`) y ninguna pantalla de NexFacturas muestra.
- Los webhooks son por organización: CrediFlux recibe también eventos de facturas hechas en
  NexFacturas. `webhooks.py` ya los acusa y los registra como ignorados.

Roto o ausente:
- `billing.tasks.generate_payment_invoice`: nadie la llama, lee `customer.tax_id` (no existe),
  factura el pago completo con capital y nunca envía. **Se elimina.**
- Revertir un pago no hace nada fiscal.
- El 607 (`billing/reports_dgii.py`) reporta `payment.amount` completo y NCF vacío.
- El recibo de pago no muestra nada fiscal.
- `check_pending_submissions` lee `connection.tenant`, no recorre tenants y no está
  registrada en `setup_periodic_tasks`: hoy no corre.

## 3. Metas, no-metas y anti-metas

Metas
1. Cada cobro completado con interés o mora genera exactamente un e-CF por esa parte.
2. El cobro nunca espera ni falla por lo fiscal.
3. Ningún comprobante se pierde en silencio: todo pendiente o rechazado es visible y reintentable.
4. Revertir un cobro deja lo fiscal coherente (borrador cancelado o E34).
5. La financiera elige cuándo se emite: al momento o al cierre del día.
6. El recibo y el detalle del cobro muestran el e-NCF cuando existe.
7. Una financiera que también usa NexFacturas ve allí los comprobantes de sus cobros, sin
   segunda emisión y sin sincronizar nada.
8. Se puede comprobar en cualquier momento que no hay cobros con interés o mora sin
   comprobante (conciliación, §5.9).

No-metas (fuera de este proyecto)
- Un proveedor «NexFacturas» en CrediFlux, vinculación de organizaciones y sincronización
  de clientes: no hacen falta, es el mismo almacén (§2, §5.9).
- Configuración fiscal por producto con historial de versiones: hoy solo hay dos conceptos
  (interés y mora), ambos fijos. Se hace cuando existan comisiones y cargos.
- Bus de eventos de dominio: la cola en base de datos ya cumple el papel de outbox.
- E41, E43, E44–E47: son compras, gastos y regímenes que no nacen de un cobro; viven en
  NexFacturas.
- Tablero de métricas fiscales (tasa de aceptación, tiempo de emisión, consumo). Solo los
  contadores de la vista de pendientes.
- SDK compartido de NexConnect.
- Comisiones, gastos de cierre, seguros, penalidad por saldo anticipado: no hay campos de
  donde sacarlos. Proyecto posterior.
- Notas de débito E33.
- Secuencias «B» en papel y el proveedor DGII directo.
- Facturar cobros anteriores a la activación.
- Varios RNC emisores por tenant (caso Martinsa, D11).
- Préstamos en moneda distinta de DOP (ver §9).
- La oferta comercial de NexConnect para financieras con software propio.

Anti-metas (sería un fracaso aunque «funcione»)
- Un e-CF que incluya capital.
- Dos e-CF para el mismo cobro.
- Un cobro bloqueado, lento o revertido porque NexConnect o la DGII fallaron.
- Un comprobante que nunca salió y nadie se enteró.

## 4. Enfoques considerados

- **A. Cola en la base de datos.** Al completarse el cobro se guarda, en la misma
  transacción, la factura «por emitir»; un proceso la envía y reintenta. Nada se pierde si el
  broker cae; el reverso antes de emitir no llega a la DGII.
- **B. Disparar la tarea existente al cobrar.** Menos trabajo, pero una tarea perdida deja un
  cobro sin comprobante sin que nadie lo sepa.
- **C. Lote al cierre del día.** Simple y absorbe reversos del mismo día; el cliente no ve su
  e-NCF hasta el día siguiente.

**Decisión de Juan:** A como mecanismo, y que la financiera elija entre emitir al momento o
al cierre del día (C). En la práctica C es A con el envío retenido hasta la hora de cierre:
una sola cola, dos momentos de envío.

Otras decisiones de Juan: el recibo interno sale al instante y el e-CF se emite detrás.

## 5. Diseño

### 5.1 Ajustes por financiera (modelo `Tenant`)

| Campo | Valores | Defecto |
| --- | --- | --- |
| `ecf_auto_emision` | sí / no | no |
| `ecf_modo_emision` | `inmediato` / `cierre_dia` | `inmediato` |
| `ecf_hora_cierre` | hora local del tenant | 23:00 |
| `ecf_auto_desde` | fecha-hora en que se activó | se fija al activar |

Solo se puede activar con `ecf_provider='nexconnect'`, clave configurada y RNC del tenant.
Al activar se prueba la conexión y, si NexConnect devuelve el RNC del emisor de la clave, se
exige que coincida con el RNC del tenant (`test_connection` hoy no lo compara).
Solo generan comprobante los cobros completados a partir de `ecf_auto_desde`.

### 5.2 La cola: `Invoice`

Campos nuevos en `Invoice`:
- `origin`: `manual` (defecto, lo que existe hoy), `cobro`, `reverso`.
- estado nuevo `queued` («Por emitir») en `INVOICE_STATUS_CHOICES`.
- `emit_attempts`, `next_attempt_at`, `last_error`.
- Restricción única parcial: un solo `Invoice` con `origin='cobro'` por `payment`.

### 5.3 Qué lleva el comprobante

Sumas sobre las `PaymentAllocation` del pago. Los préstamos sin cronograma no escriben
líneas (`LoanPaymentSerializer._sin_cronograma`): en ese caso se usan los totales
`LoanPayment.interest_paid` y `late_fee_paid`.
- Línea 1 «Intereses préstamo {número}»: Σ `interest_paid`. Se omite si es 0.
- Línea 2 «Mora préstamo {número}»: Σ `late_fee_paid`. Se omite si es 0.
- Ambas exentas de ITBIS (`itbis_rate='0'`), tipo de ingreso 2 (financieros), como ya hace
  `mapping.py`.
- Si las dos sumas son 0 (abono a capital puro), **no se crea comprobante**.
- El capital y lo condonado nunca aparecen. La descripción puede citar el número de recibo.
- Los conceptos facturables salen de una sola tabla en código (concepto → descripción,
  exento o tasa, fundamento), hoy con dos filas. Añadir una comisión mañana es añadir una
  fila con su tratamiento confirmado, no tocar el flujo.
- `metadata` enviada a NexConnect: además de `crediflux_invoice_id`, `origen: "crediflux"`,
  número de préstamo y número de recibo, para que el documento sea rastreable desde
  NexFacturas y la API.

Tipo:
- E31 si `customer.id_type == 'rnc'`; comprador = RNC y nombre del cliente.
- E32 en cualquier otro caso; si el cliente tiene cédula se envía como identificación.
  NexConnect exige RNC/cédula y nombre desde RD$250,000; un cliente con pasaporte sobre ese
  monto será rechazado y cae en «con problemas».

Forma de pago: contado, con el código DGII que corresponda al `payment_method` del cobro
(tabla de equivalencia a definir por el constructor junto a `mapping.py`).

Fecha de emisión: el día del primer intento de envío, y queda fija. NexConnect devuelve 409
si la misma clave de idempotencia llega con otro cuerpo (`nexconnect/api/ecf/idempotency.py`)
y `mapping.issued_at_for` pone la fecha en el cuerpo, así que un reintento pasada la
medianoche lleva la fecha del primer intento. Si la DGII acepta esa fecha atrasada se
comprueba en la etapa 0.

### 5.4 Cuándo se encola

En el mismo `transaction.atomic()` en que el pago pasa a `completed` (creación y `confirm`),
una función de servicio única en `apps.billing` (p. ej. `services/cobro_ecf.py`) crea el
`Invoice` `queued` con sus líneas. Si el tenant no tiene la emisión activa, no hace nada.
La llamada va explícita desde los dos puntos, no por señal `post_save`, para que sea visible
y no se dispare al reconciliar.

### 5.5 Envío

- Tarea Celery `billing.emit_queued_invoice(schema, invoice_id)`: toma la fila con
  `select_for_update(skip_locked=True)`, llama al proveedor existente y aplica el resultado.
  La clave de idempotencia existente hace seguro el reintento.
- Modo `inmediato`: se lanza con `transaction.on_commit` al encolar.
- Barrido periódico (cada 5 min, registrado en django-celery-beat, recorre tenants con
  `schema_context` como `loans/tasks.py`): envía lo `queued` cuyo `next_attempt_at` venció.
  En modo `cierre_dia` solo toma lo encolado cuando ya pasó `ecf_hora_cierre` de ese día en
  la hora del tenant.
- Fallo de red o 5xx: reintento con espera creciente (5 min, 15, 1 h, luego cada 6 h), sin
  límite; a partir del 4.º intento cuenta como «requiere atención» en la pantalla.
- Rechazo de la DGII o error de validación: estado `rejected` con el motivo; no se reintenta
  solo. Desde la pantalla se corrige el dato y se reemite.
- El barrido también consulta el estado de lo enviado sin respuesta final (sustituye a
  `check_pending_submissions`, que hoy depende de `connection.tenant`). Los webhooks siguen
  siendo la vía principal.

### 5.6 Reverso de un cobro

Dentro de la transacción de `reverse`:
- Comprobante `queued` (no enviado): pasa a `cancelled`. Nada llega a la DGII.
- Comprobante enviado o aceptado: se crea una E34 por el total (`origin='reverso'`,
  `reference_invoice` = el original, motivo = el del reverso) en `queued`; se envía por la
  misma cola. Si el original aún no tiene respuesta final, la E34 espera a que la tenga.
- Comprobante `rejected`: se marca `cancelled`; no hay nada que anular.
- Sin comprobante: nada.

El reverso nunca falla por lo fiscal.

### 5.7 Pantallas

Con las clases `cf-*` del DS; toda tabla se ordena por cabecera.
- **Ajustes → Facturación electrónica**: interruptor de emisión automática, modo
  (al momento / al cierre del día) y hora de cierre. Texto que explica qué se factura.
- **Facturación (lista)**: filtro por origen y una vista «Por emitir y con problemas» con
  motivo, intentos y acciones Reintentar / Reemitir. Contador visible en el menú si hay
  rechazados o atascados.
- **Detalle del cobro y recibo (pantalla y PDF)**: bloque fiscal con e-NCF, código de
  seguridad y enlace/QR de consulta cuando está aceptado (NexConnect devuelve
  `codigo_seguridad` y `fecha_firma`, no la URL: el enlace de la DGII se arma con ellos); «Comprobante fiscal en proceso» si
  está en cola; nada si el cobro no generó comprobante. Tras un reverso, la E34 enlazada.
  Descarga del XML firmado (ya se guarda en `Invoice.signed_xml`).
- **Registrar cobro**: bajo el desglose, una línea «Se facturará: RD$ X (interés + mora) ·
  E32/E31», para que el cajero distinga lo cobrado de lo facturado. Solo si la emisión
  automática está activa.
- **Detalle del préstamo**: sección «Comprobantes fiscales» con fecha, e-NCF, tipo, cobro,
  monto, estado y la nota de crédito si la hay.

### 5.8 Conciliación

Una consulta, mostrada en la vista «Por emitir y con problemas»: cobros completados desde
`ecf_auto_desde`, no revertidos, con interés o mora mayor que 0 y sin `Invoice` de origen
`cobro`. Debe dar cero; si no, cada fila tiene el botón «Generar comprobante». Es la red
bajo la anti-meta «nunca salió y nadie se enteró», y cubre también los cobros en otra moneda.

### 5.9 NexFacturas

CrediFlux sigue hablando solo con la API de NexConnect. No hay segundo proveedor ni
sincronización: el documento emitido es el mismo registro que NexFacturas lista (§2).
Las tres «modalidades» del planteamiento quedan así:
- CrediFlux + NexConnect API: lo que construye este proyecto.
- CrediFlux + NexFacturas, o los tres: la misma integración, con NexFacturas activado en la
  organización de NexConnect. No requiere código en CrediFlux.
- Doble emisión: no puede ocurrir por tener ambas activas, porque solo CrediFlux factura
  cobros. El riesgo real es humano (alguien factura a mano en NexFacturas un interés ya
  cobrado en CrediFlux); se mitiga con el texto de ajustes y con que el documento se vea
  allí.

Efectos a comprobar en la etapa 0 con una organización de pruebas que tenga NexFacturas:
- **CxC**: la lectura del código indica que CxC no filtra por tipo de pago, así que un e-CF
  de contado emitido por API podría figurar con saldo pendiente.
- **Clientes**: cada cobro con cédula o RNC crea o reutiliza un cliente en NexFacturas. Si
  allí hay dos clientes con el mismo RNC, la emisión podría fallar.
- **Contabilidad**: con el módulo contable de NexFacturas encendido, cada e-CF aceptado
  genera asiento. La financiera debe saberlo para no contabilizar dos veces.

### 5.10 Trabajo en el repo de NexConnect (proyecto aparte, no bloquea)

Lo que haría redonda la experiencia vive en NexConnect, no en CrediFlux:
1. PDF de representación impresa por la API pública (hoy solo sesión de oficina). Es lo que
   falta para entregar el e-CF al cliente desde CrediFlux.
2. Mostrar en NexFacturas el origen (`metadata.origen`, préstamo, recibo) en el detalle.
3. CxC: no dejar saldo en documentos de contado emitidos por API, si la etapa 0 lo confirma.
4. Búsqueda por eNCF/RNC en `GET /v1/invoices`.
6. `GET /v1/me` no devuelve el RNC del emisor de la clave. Sin eso CrediFlux no puede
   comprobar que la clave pertenece al RNC de la financiera: la validación de §5.1 ya está
   escrita y queda inerte hasta que NexConnect exponga el campo.
7. Corregir la secuencia E31 de la cuenta demo (la DGII de pruebas la rechaza con el código
   145, «Fecha de vencimiento de secuencia inválida»), para poder probar el E31.
5. Revisar que la clave de plataforma con `NexConnect-Account` elija el emisor de la cuenta
   conectada (la documentación lo dice; el código usa el emisor de la clave). Importa si
   CrediFlux pasa a una sola clave de plataforma en vez de una por financiera.

### 5.11 Reporte 607 (fuera de este proyecto)

El 607 actual está mal (monto con capital, NCF vacío), pero no se rehace aquí. La DGII
responde en su Comunidad de Ayuda (hilos «Eliminación envío 606-607» y «Envío 607 con
facturación electrónica») que el emisor cuya facturación es 100 % electrónica no remite el
607 ni el 608, porque recibe cada e-CF en línea; sí sigue remitiendo el 606 por los NCF
serie B que recibe. Son respuestas de foro: el contador lo confirma (§10). En este proyecto
solo se añade un aviso en la pantalla del 607: incluye capital, no lleva NCF y no hace
falta enviarlo si toda la facturación sale por e-CF.

Lo que el proyecto no cubre y la financiera sigue debiendo: el 606 de sus compras y gastos
(está en NexFacturas) y sus declaraciones (IT-1, ISR y anticipos), que presenta su contador
con los e-CF como base.

## 6. Etapas

0. **Prueba en TesteCF** con las dos cuentas demo que ya existen en NexConnect y
   NexFacturas (Juan, 10-dic) y un tenant local de CrediFlux: E32 con todas las líneas exentas (bajo y
   sobre RD$250,000), E31 a un RNC, E34 total, y qué pasa al reemitir un rechazado. Si algo
   no pasa, se ajusta el diseño antes de seguir. Con NexFacturas activo en esa organización,
   mirar cómo queda el documento en lista, CxC y clientes (§5.9).
1. Modelo y ajustes (§5.1–5.2), servicio de encolado (§5.3–5.4), eliminar la tarea rota.
2. Envío, barrido y reintentos (§5.5).
3. Reverso (§5.6).
4. Pantallas (§5.7), conciliación (§5.8) y aviso en el 607 (§5.11).

Cada etapa con sus pruebas (pytest contra Postgres con el proveedor simulado, como los tests
actuales de `billing/tests/test_nexconnect_*`; vitest en frontend). Nunca se emite contra
producción de la DGII en pruebas ni con datos reales de clientes.

Casos de aceptación (cada uno es al menos una prueba):
1. Cobro solo a capital: sin comprobante.
2. Cobro mixto: comprobante solo por interés y mora; total = suma de ambas.
3. Las líneas van exentas: ITBIS 0.
4. Completar o confirmar dos veces el mismo cobro: un solo comprobante.
5. Dos procesos toman el mismo pendiente a la vez: un solo envío.
6. Webhook repetido: el estado no cambia dos veces.
7. Webhook de una factura que CrediFlux no emitió: ignorado.
8. NexConnect caído: el cobro se completa, el comprobante queda pendiente y sale al volver.
9. Rechazado: visible con su motivo, reemitible.
10. Reverso antes de enviar: cancelado, nada llega a la DGII. Reverso después: E34 total.
11. Modo cierre del día: nada sale antes de la hora; el reverso del mismo día no deja rastro.
12. Un tenant no ve ni envía comprobantes de otro.
13. Apagar la emisión o quitar la clave conserva el historial.
14. «Aceptado» solo tras la respuesta de la DGII, no al recibir NexConnect la solicitud.
15. La conciliación detecta un cobro con interés al que se le borró el comprobante.

## 7. Restricciones

- Multi-tenant por esquema: toda tarea recibe el esquema y usa `schema_context`.
- `apps.billing` también está en `SHARED_APPS`; las migraciones deben correr en `public`.
- Bloqueos en el orden existente: préstamo → pago.
- Producto en español; dinero con `djmoney`.

## 8. Queda a criterio del constructor

- Nombres exactos de campos, tareas y rutas.
- Tabla `payment_method` → código DGII de forma de pago.
- Diseño visual fino de las pantallas dentro del DS.
- Cómo se reemite un rechazado frente a NexConnect (nueva factura o misma), según lo que
  muestre la etapa 0 y el código de `nexconnect/api/ecf`.

## 9. Decisiones tomadas por Claude (Juan las puede cambiar)

- Emisión apagada por defecto y activable por tenant.
- Solo e-CF vía NexConnect; sin secuencias «B».
- Sin retroactivo.
- E31 solo si el cliente tiene RNC; todo lo demás E32.
- Solo préstamos en DOP en esta versión: un cobro en otra moneda no genera comprobante y
  aparece en «con problemas» con el motivo, para emitirlo a mano. El e-CF en otra moneda
  requiere tasa de cambio y es un proyecto aparte.
- Fecha de emisión = día del primer intento de envío, fija en los reintentos.
- Hora de cierre fija y configurable (23:00), no atada al cierre de caja.
- Reintentos sin límite con aviso desde el 4.º intento.
- Rehacer el 607 sale de este proyecto hasta que el contador confirme si aplica.
- Del planteamiento largo del 10-dic se toma: conciliación, sección fiscal en el préstamo,
  monto facturable en la pantalla de cobro, tabla única de conceptos, `metadata` de origen,
  validación del RNC al activar y los casos de aceptación. Se deja fuera lo listado en
  no-metas (§3) y los quince entregables previos: este documento y el plan los sustituyen.
- NexFacturas no se integra desde CrediFlux; lo pendiente es trabajo en NexConnect (§5.10).
- E34 siempre por el total del comprobante. La API admite parcial, pero un cobro se revierte
  entero.

## 10. A validar con un contador antes de producción

- Mora facturada por primera vez junto al interés del cobro (no como nota de débito).
- Reverso de un cobro en un mes distinto al de su comprobante: E34 y su efecto en el 607/IT-1.
- Si el cobro de una empresa (E31) lleva retención de ISR sobre intereses (art. 287/306) que
  deba figurar en el comprobante.
- Fecha de emisión distinta a la del cobro en reintentos tardíos.
- Si un emisor electrónico debe seguir enviando el 607 por sus e-CF y cómo van los E32
  menores de RD$250,000.

## 11. Resultados de la etapa 0 (10-dic-2026)

Corrida con `manage.py ecf_probe` desde un tenant local contra `api.nexconnect.do`, con una
clave de pruebas creada ese día en la organización demo «NexFacturas Demo» (emisor en
sandbox, RNC de NexConnect), que envía a TesteCF. La clave necesita los permisos
`invoices:emit` e `invoices:read`.

| Caso | Resultado en TesteCF | Consecuencia |
| --- | --- | --- |
| E32 todo exento, interés 1,200 + mora 300, con identificación | Aceptado (E320000100023) | El comprobante de §5.3 es válido tal cual. |
| E32 todo exento sin identificación del comprador | Aceptado (E320000100024) | Un cliente sin cédula no bloquea la emisión bajo RD$250,000. |
| E32 exento por RD$260,000 con identificación | Aceptado condicional (E320000100025) | Sobre RD$250,000 va por la vía completa y pasa. «Aceptado condicional» cuenta como emitido. |
| E32 con fecha de emisión de 3 días atrás | Aceptado (E320000100026) | La regla de fecha fija en el primer intento (§5.3) se mantiene. |
| Mismo envío dos veces, misma clave de idempotencia | Mismo documento las dos veces (E320000100027) | El reintento es seguro: no duplica. |
| E34 por el total sobre el primer E32 | Aceptado condicional (E340000100002) | El reverso de §5.6 funciona. |
| E31 exento a un RNC | Rechazado, código 145 «Fecha de vencimiento de secuencia inválida» | No concluyente: es la secuencia E31 de la cuenta demo (sus dos E31 anteriores fallaron igual), no el contenido. Repetir cuando NexConnect la corrija. |

Otros hallazgos:
- El motivo de un rechazo de la DGII llega en `dgii_error_code` y `dgii_error_message` de la
  respuesta de NexConnect; `last_error` debe tomarlo de ahí.
- NexFacturas, CxC (`nexfacturas_cxc/services.py`, `facturas_cobrables`): entra toda factura
  de venta viva que no tenga una regularización de contado. Un e-CF de CrediFlux figura con
  saldo pendiente hasta que alguien lo regularice allí. Confirmado por código; es trabajo de
  NexConnect (§5.10, punto 3).
- Cada comprobante con identificación creó o reutilizó un cliente en la organización demo.
