---
id: moneda-totales
tipo: corregido
area: Tableros y reportes
---

## Changelog

- **Listas** — Las listas de préstamos, pagos y clientes muestran los totales y el balance por moneda, sin sumar dólares con pesos.
- **Mora** — El tablero de mora da el vencido, la mora y el porcentaje de cartera de cada moneda por separado.
- **Tableros** — El tablero del gerente y el de cobranza traen un selector de moneda y abren en una moneda que tenga datos; los porcentajes (PAR, eficiencia) se calculan dentro de la moneda elegida.
- **Páginas que suman** — Las pantallas que sumaban en el navegador ahora agrupan por moneda y muestran un total para cada una.
- **Caja** — El cierre cuenta sólo la moneda de la sesión en el esperado y la diferencia; lo cobrado en otras monedas sale aparte en «Otras monedas en caja», con el neto por moneda, y no descuadra la caja.
- **Clientes** — El estado de cuenta del cliente separa los saldos por moneda.
- **DGII** — El reporte 607 sólo incluye pagos en pesos y avisa que los pagos en otra moneda necesitan conversión.
- **Asistente de IA** — Las cifras del asistente se dan por moneda y no se mezclan.

## Novedad

Los totales de los tableros, las listas, la mora, la cobranza y la caja ahora se calculan por moneda: nunca se suman dólares con pesos. Con una sola moneda todo se ve igual que antes.

## Interno

- Forma `Montos` de un total en la API: `{"DOP": "1200000.00", "USD": "15000.00"}`, con la moneda por defecto primero y luego por código; sin datos, `{}`.
- Los tableros aceptan `?moneda=XXX` y responden `monedas` (las que tienen datos, la por defecto siempre) y `moneda` (la usada); sin parámetro, o si la moneda por defecto no tiene datos, cae en la primera moneda con datos.
- Los montos negativos se escriben «−US$ …» (signo antes del símbolo).
- El reporte DGII excluye los pagos en otra moneda; convertirlos queda pendiente de decisión de Juan.
- Los dos endpoints de estadísticas (de préstamos y de clientes) devuelven totales con la forma `Montos`.
- Despliegue: cerrar las sesiones de caja abiertas antes de desplegar en las financieras cuya moneda por defecto no es DOP.
