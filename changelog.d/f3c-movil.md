---
id: f3c-movil
tipo: nuevo
area: Móvil
---

## Changelog

- **Móvil** — En el teléfono, el inicio enseña los indicadores en cifras cortas, lo que hay que cobrar hoy y lo que requiere atención; las listas de clientes y préstamos van en filas fáciles de tocar.
- **Móvil** — La ficha del cliente tiene llamada y WhatsApp a un toque, sus indicadores y sus préstamos; el préstamo enseña el balance, las cuotas en filas y las acciones fijas abajo.
- **Móvil** — Registrar un pago en el teléfono: atajos de monto, método de pago en un selector, botón fijo abajo y la flecha de atrás vuelve al préstamo. La lista de clientes dice los días de atraso.
- **Móvil** — Las vistas del teléfono funcionan en tema oscuro, los campos ya no hacen zoom al tocarlos y los botones tienen tamaño de dedo.

## Novedad

CrediFlux se usa cómodo en el teléfono. El inicio dice lo que hay que cobrar hoy y lo que pide atención; clientes y préstamos van en filas grandes; la ficha del cliente lo llama o le escribe por WhatsApp con un toque, y el préstamo enseña su balance y sus cuotas. Cobrar es rápido: el monto con atajos, el método con un toque y el botón siempre a mano. También en tema oscuro.

## Interno

- F3c (rama `feat/f3-movil`, 032bc61..4765aae): piezas `components/mobile/` (m-* con tokens, `MSticky`, `montoCorto`), `days_in_arrears` en la lista de clientes, `InicioMovil` sobre el endpoint de Gerencia, balance de capital = principal − Σ principal_paid, `/loans?status=pending`.
- `cf-root` en cada `<main>` móvil para el tema oscuro; campos a 16 px y botones sm de 44 px en móvil.
- e2e `movil.spec.ts` (recorrido en teléfono) y specs viejos al día (83c6130).
