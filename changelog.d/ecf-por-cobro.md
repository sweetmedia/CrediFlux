---
id: ecf-por-cobro
tipo: nuevo
area: Facturación
---

## Changelog

- **Facturación** — Cada cobro de préstamo puede generar solo su comprobante fiscal electrónico (e-CF) por los intereses y la mora, nunca por el capital; se activa en Configuración › Facturación electrónica y se elige si sale al momento o al cierre del día.
- **Facturación** — Nueva pantalla «Pendientes e-CF» con los comprobantes con problemas, los cobros sin comprobante y los que están por emitir, con un contador en el menú y las acciones Reintentar, Reemitir, Cancelar y Generar comprobante. Cancelar saca de la cola un comprobante que no avanza; si ya se intentó enviar pide confirmación y el motivo.
- **Facturación** — Mientras haya comprobantes por emitir no se puede cambiar de proveedor ni quitar la API key; los cobros en otra moneda se facturan a mano desde «Emitir a mano» en Pendientes e-CF y salen de la lista cuando esa factura se emite.
- **Pagos** — Al revertir un cobro su comprobante se anula solo: si aún no había salido se cancela y, si ya estaba en la DGII, se emite la nota de crédito por el total.
- **Pagos** — El detalle del cobro y el recibo impreso muestran el e-NCF, el código de seguridad y el código QR para consultarlo en la DGII; al registrar un cobro se ve cuánto se va a facturar.
- **Préstamos** — El detalle del préstamo lista sus comprobantes fiscales y notas de crédito.
- **Reportes DGII** — El 607 avisa que incluye el capital cobrado y que la DGII no lo requiere cuando toda la facturación sale por e-CF.

## Novedad

CrediFlux ahora puede emitir el comprobante fiscal electrónico de cada cobro sin que nadie lo haga a mano. Al confirmar un cobro, el recibo sale al instante y el comprobante por los intereses y la mora (el capital no se factura) se envía a la DGII por detrás, al momento o al cierre del día, según lo configure la financiera. Si un comprobante falla o un cobro se queda sin el suyo, aparece en la pantalla «Pendientes e-CF» con lo que hay que hacer, y al revertir un cobro el comprobante se anula o se emite su nota de crédito. Se activa en Configuración › Facturación electrónica y requiere tener NexConnect conectado.

## Interno

- Cola durable en `billing.Invoice` (`status='queued'`, `origin` manual/cobro/reverso, `emit_attempts`, `next_attempt_at`, `last_error`); restricción única parcial `billing_un_comprobante_vivo_por_cobro`. Migraciones `tenants/0027` y `billing/0006`.
- Servicios `billing/services/cobro_ecf.py` (encolado, reverso, reemisión, motivos), `cola_ecf.py` (envío, reintentos 5 min / 15 min / 1 h / cada 6 h, barrido cada 5 minutos), `conciliacion.py` y `consulta_dgii.py`. Tareas `billing.emit_queued_invoice` y `billing.sweep_ecf_queue` (reemplaza a `check_pending_submissions`).
- Idempotency-Key `crediflux-invoice-{id}` con cuerpo idéntico en cada reintento; la fecha de emisión se fija en el primer intento, en una transacción previa a la llamada.
- Campos del tenant `ecf_auto_emision`, `ecf_modo_emision`, `ecf_hora_cierre`, `ecf_auto_desde`; con la emisión activa no se puede cambiar de proveedor ni borrar la clave.
- El `SafeFetcher` de los impresos deja pasar sólo `data:image/png;base64,` con la firma PNG y 64 KB como mucho (el QR del recibo, generado con `qrcode`).
- Lo fiscal nunca tumba el cobro ni el reverso: encolar va en un savepoint propio y el agendado tras el commit no espera al broker (`apply_async(retry=False)`); el barrido (con candado en caché y `expire_seconds`) acredita los cobros revertidos cuyo paso fiscal falló, consulta escalonado por antigüedad y no registra consultas sin cambio de estado.
- `POST /api/billing/invoices/{id}/cancelar/` (`billing.submit`): solo filas en cola; con intentos hechos o una nota de reverso exige `confirmar` y `motivo` (queda en `last_error`); 409 si el envío está en curso. Es la salida de un 409 de idempotencia o de un cambio de proveedor con la cola atascada.
- Comando `ecf_probe` para probar contra TesteCF con una clave de pruebas; resultados en la spec `docs/superpowers/specs/2026-12-10-ecf-por-cobro-design.md` §11.
- Pendiente fuera de esta rama: NexConnect no expone el RNC en `/v1/me` (la validación de RNC al activar queda inerte) y las facturas de contado emitidas por API salen con saldo pendiente en CxC de NexFacturas.
- Despliegue: sin dependencias nuevas; correr las migraciones y `python manage.py setup_periodic_tasks` para registrar el barrido de la cola. Validar con el contador antes de activar en una financiera real.
