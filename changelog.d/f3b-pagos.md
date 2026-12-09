---
id: f3b-pagos
tipo: nuevo
area: Pagos
---

## Changelog

- **Pagos** — Cada pago se reparte cuota por cuota (mora, interés y capital) y el recibo enseña cuánto fue a cada cuota; antes de cobrar se ve el reparto. Lo que sobra se abona a capital desde la última cuota y le condona su interés; un pago mayor que lo necesario para saldar se rechaza, igual que una fecha de pago futura.
- **Pagos** — Lista, registrar y detalle del pago con el diseño nuevo: indicadores del mes, filtros por mes, cobrador y cédula, orden por cualquier columna, exportación, búsqueda del préstamo, atajos de monto y envío del recibo por WhatsApp. El detalle dice el efecto del pago en el préstamo y su historial, y desde ahí se revierte con autorización.
- **Configuración** — Cada financiera elige cómo se reparten los pagos: el orden de mora, interés y capital, cuota por cuota o por concepto, y qué hacer con el sobrante (abonar a las últimas cuotas o adelantar cuotas). El cambio no toca los pagos ya registrados.
- **Préstamos** — Condonar la mora, toda o una parte, desde el préstamo o al registrar un pago, con un motivo y el código del dueño o de un administrador; la condonación se puede anular y queda en la bitácora. Cobros, cartera, reportes y cuotas vencidas ya restan la mora condonada.
- **Contratos** — La cláusula de mora del contrato y del pagaré dice la política de la financiera: el porcentaje en letras y en cifra, el monto fijo, los días de gracia o que no hay mora.
- **Pagos** — Una cuota con mora pendiente ya no queda como pagada aunque su capital y su interés lo estén, y el préstamo no se salda mientras deba mora.

## Novedad

Registrar un pago ahora enseña antes de guardar cómo se reparte: cuánto va a mora, a interés y a capital de cada cuota, según el orden que fije su financiera en Configuración. El recibo lleva ese reparto y se puede mandar por WhatsApp. La lista de pagos tiene filtros por mes, cobrador y cédula, se ordena por cualquier columna y se exporta. Si hace falta perdonar la mora de un cliente, el dueño o un administrador la condona, toda o una parte, con su código y un motivo, y queda en la bitácora.

## Interno

- F3b-1 (rama `feat/f3-pagos`, 1d5e4bc..eef347a, unida a `feat/f3-ui` por fast-forward con f20a926): `PaymentAllocation` (líneas por cuota, RESTRICT hacia la cuota), cuotas y saldo reconstruidos desde las líneas, `PoliticaReparto` por financiera, vista previa, KPIs/filtros/CSV, recibo por cuota, `LateFeeWaiver` (se anula, no se borra) con permiso `late_fees.waive` (users 0012 lo da a los roles con `payments.void`), autorización TOTP compartida con el reverso, `{{mora_clausula}}` desde `policy_for(tenant)` (loans 0033 sólo en copias sin editar).
- Despliegue: runbook `docs/deployment/VPS.md` §7d — parar backend/celery/celery-beat, migrar y correr `backfill_payment_allocations` (dry-run primero) antes de cobrar; sin el respaldo los pagos viejos dejan de contar. Al unir con `feat/constructora`: `makemigrations users --merge` (dos 0012).
- e2e `flujo-pago` (f9b3f21); demo con préstamo en mora.
