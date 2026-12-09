---
id: moneda-por-objeto
tipo: mejora
area: Préstamos
---

## Changelog

- **Préstamos** — Un pago, su recibo y sus cuotas quedan en la moneda del préstamo (US$, € o RD$) y no se mezclan con la moneda por defecto de la financiera.
- **Préstamos** — La lista y el detalle de préstamos, los pagos, el registro de pago y el diálogo de reverso muestran cada monto con el símbolo de su préstamo o su pago.
- **Préstamos** — Los recordatorios de WhatsApp, los contratos (con el monto en letras y la mora fija), los recibos y estados de cuenta en PDF, los errores de monto y la búsqueda global nombran la moneda del préstamo, el pago o la cuota.
- **Clientes y cobranza** — La ficha del cliente, las gestiones y recordatorios de cobro, el cobrador y la caja muestran cada monto con la moneda de su préstamo o su sesión; el ingreso del cliente se muestra y se edita en la moneda en que se guardó, y los movimientos manuales de caja se registran en la moneda de la sesión.
- **Calculadora** — Si la financiera presta en más de una moneda, la calculadora deja elegir en cuál simular; los montos, la tabla, el texto de WhatsApp y el PDF salen con el símbolo de esa moneda.
- **Préstamos** — Si la financiera presta en más de una moneda, el préstamo nuevo deja elegir en cuál prestar; el monto se valida con los topes de esa moneda, las cuotas y la revisión salen con su símbolo, y «Crear préstamo con estos términos» de la calculadora trae la moneda elegida.

## Novedad

Los pagos, las cuotas, las garantías, las condonaciones, las gestiones de cobro y los movimientos de caja ahora guardan y muestran su propia moneda, sin importar cuál sea la moneda por defecto de la financiera.

## Interno

- Los serializers exponen `currency` en cuota, pago (y cada línea de su reparto), garantía, condonación, gestión de cobro, movimiento y sesión de caja.
- `money()` exige la moneda como segundo argumento; los totales de dashboard y cliente usan la moneda por defecto con la marca `parte 2: total por moneda`.
- Los textos del backend usan `formato_monto`, `simbolo_moneda` y `nombre_moneda_letras` con la moneda del objeto; el monto en letras de un contrato en pesos dice «PESOS DOMINICANOS».
- `POST /api/loans/calculate/` y `/calculate/pdf/` aceptan `currency` (por defecto la de la financiera; 400 si no está admitida). `LoanPolicy` (frontend) tipa `allow_multiple_currencies`, `supported_currencies` y `currency_limits`, y `monedasAdmitidas(policy)` calcula la lista.
- `POST /api/loans/` respeta `principal_amount_currency` (400 si la financiera no la admite); una cuota sin moneda toma la del préstamo y una en otra moneda da 400. El asistente manda la moneda en el préstamo y en `/calculate/`; `/loans/new` lee `?currency=`.
- **Asistente de IA** — Las herramientas del asistente dan el ingreso, los préstamos y las cuotas de un cliente en su moneda, y la calculadora usa la moneda por defecto de la financiera.
- Comando `revisar_monedas` (`python manage.py revisar_monedas [--schema <nombre>] [--corregir]`): lista los pagos, líneas de reparto, cuotas, condonaciones y promesas cuya moneda no es la de su préstamo; con `--corregir` reescribe el código de moneda sin convertir cifras.
- Despliegue: tras desplegar, correr `revisar_monedas` en producción primero sin `--corregir`, revisar el listado y sólo entonces repetirlo con `--corregir`.
