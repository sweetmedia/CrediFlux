---
id: impresos
tipo: mejora
area: Impresos
---

## Changelog

- **Diseño nuevo** — Recibos (media carta y ticket de 80 mm), balance, estado de cuenta, contrato, pagaré, intimación, desembolso, compromiso de pago, amortización, simulación de la calculadora y cierre de caja se imprimen con el diseño nuevo.
- **Moneda** — Cada impreso usa la moneda de su préstamo, pago o caja; el estado de cuenta da un total por moneda y el cierre de caja avisa de las otras monedas que no cuentan en el cuadre.
- **Estado de cuenta** — Quien lo pide puede incluir los préstamos en incumplimiento.
- **Copias** — La primera impresión de un recibo es el original; cada reimpresión sale con la marca «COPIA» y su número, fecha y hora. El detalle del pago dice cuántas veces se imprimió y quién lo hizo la última vez.
- **Recibos reversados** — Se imprimen con el sello «REVERSADO».

## Novedad

Los recibos, contratos, estados de cuenta y el cierre de caja salen con el diseño nuevo. Las reimpresiones de un recibo llevan la marca «COPIA».

## Interno

- PDF con plantillas Django + WeasyPrint (`apps/core/printing/`, `backend/templates/printing/`); ReportLab ya no se usa para estos documentos. La imagen del backend necesita pango/harfbuzz/fontconfig (`docker/backend/Dockerfile`): el despliegue reconstruye la imagen.
- Log append-only `ImpresionDocumento` (migración `loans/0038`): una fila por impresión; las del superusuario son `de_soporte` y no gastan el original. Pensado también para el impreso del e-CF cuando exista.
- Las fuentes ABC Whyte van incrustadas en los PDF; la licencia es de Juan (OK 10-dic).
