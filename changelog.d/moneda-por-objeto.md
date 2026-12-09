---
id: moneda-por-objeto
tipo: corregido
area: Préstamos
---

## Changelog

- **Préstamos** — Un pago, su recibo y sus cuotas quedan en la moneda del préstamo (US$, € o RD$) y no se mezclan con la moneda por defecto de la financiera.
- **Préstamos** — La lista y el detalle de préstamos, los pagos, el registro de pago y el diálogo de reverso muestran cada monto con el símbolo de su préstamo o su pago.
- **Préstamos** — Los recordatorios de WhatsApp, los contratos (con el monto en letras y la mora fija), los recibos y estados de cuenta en PDF, los errores de monto y la búsqueda global nombran la moneda del préstamo, el pago o la cuota.
- **Clientes y cobranza** — La ficha del cliente, las gestiones y recordatorios de cobro, el cobrador y la caja muestran cada monto con la moneda de su préstamo o su sesión; el ingreso del cliente se muestra y se edita en la moneda en que se guardó, y los movimientos manuales de caja se registran en la moneda de la sesión.

## Novedad

Los pagos, las cuotas, las garantías, las condonaciones, las gestiones de cobro y los movimientos de caja ahora guardan y muestran su propia moneda, sin importar cuál sea la moneda por defecto de la financiera.

## Interno

- Los serializers exponen `currency` en cuota, pago (y cada línea de su reparto), garantía, condonación, gestión de cobro, movimiento y sesión de caja.
- `money()` exige la moneda como segundo argumento; los totales de dashboard y cliente usan la moneda por defecto con la marca `parte 2: total por moneda`.
- Los textos del backend usan `formato_monto`, `simbolo_moneda` y `nombre_moneda_letras` con la moneda del objeto; el monto en letras de un contrato en pesos dice «PESOS DOMINICANOS».
