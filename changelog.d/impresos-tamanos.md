---
id: impresos-tamanos
tipo: mejora
area: Impresos
---

## Changelog

- **Recibo de pago** — El recibo de oficina sale en carta (ya no en media carta); el ticket de 80 mm sigue disponible para la impresora térmica.
- **Imprimir** — Cada botón de imprimir trae su menú de tamaños, Carta o Ticket 80 mm: recibo, balance de cuotas, tabla de amortización, comprobante de desembolso, compromiso de pago y cierre de caja.
- **Constructora** — El recibo de pago, el balance de cuotas y el comprobante de comisión también salen en ticket de 80 mm.

## Novedad

Todo lo que se imprime en caja ahora deja elegir el tamaño: carta para archivar o ticket de 80 mm para la impresora térmica. El recibo de oficina pasa a carta, y el desembolso, el compromiso de pago y la tabla de amortización ganan el tamaño que les faltaba.

## Interno

- `?formato=carta|ticket` en `amortization-pdf`, `disbursement-ticket`, `promise-ticket` (estas dos siguen en ticket si no viene) y en los PDF de Constructora (`balance.pdf`, `receipt.pdf` de pago y de comisión); `media-carta` se sigue aceptando en el recibo y sale en carta.
- Los tickets de Constructora usan la base de ticket de préstamos (WeasyPrint, `printing/constructora/*.html`); los de carta siguen en ReportLab.
- Contrato, pagaré, intimación, estado de cuenta, estado del cliente, promesa y simulación siguen sólo en carta. Commits 44aae1fd y b740b02d.
