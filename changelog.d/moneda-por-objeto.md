---
id: moneda-por-objeto
tipo: corregido
area: Préstamos
---

## Changelog

- **Préstamos** — Un pago, su recibo y sus cuotas quedan en la moneda del préstamo (US$, € o RD$) y no se mezclan con la moneda por defecto de la financiera.

## Novedad

Los pagos, las cuotas, las garantías, las condonaciones, las gestiones de cobro y los movimientos de caja ahora guardan y muestran su propia moneda, sin importar cuál sea la moneda por defecto de la financiera.

## Interno

- Los serializers exponen `currency` en cuota, pago (y cada línea de su reparto), garantía, condonación, gestión de cobro, movimiento y sesión de caja.
