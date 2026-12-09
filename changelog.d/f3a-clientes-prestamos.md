---
id: f3a-clientes-prestamos
tipo: nuevo
area: Clientes y préstamos
---

## Changelog

- **Clientes** — Alta del cliente en cinco pasos con el diseño nuevo: busca la cédula en el padrón de la JCE y cada error se marca en su paso. Se añaden estado civil, sector, municipio, referencias, ingreso mensual, lugar de nacimiento y tipo de vivienda; el correo pasa a ser opcional y los teléfonos de RD se escriben sin +1.
- **Clientes** — Lista, ficha y edición nuevas: cada fila enseña los préstamos del cliente, su balance, su último pago y su mora, y la lista se ordena por cualquier columna.
- **Préstamos** — Solicitud en seis pasos con el contrato a la vista antes de crearla; lista con los indicadores de la cartera y la pestaña «Por desembolsar»; expediente del préstamo con su contrato y un cronograma que cabe sin barra horizontal.
- **Préstamos** — Crear un cliente o un préstamo ya no falla cuando una fecha o un número opcional se deja vacío, y el préstamo se crea junto con su contrato. Sus totales y las fechas de sus cuotas salen del mismo cálculo que la calculadora.
- **Contratos** — Cada financiera nueva trae los modelos de contrato de CrediFlux, sin quitarle el «por defecto» a la plantilla propia; si no hay plantilla, el préstamo lo dice claro. Un contrato sin cronograma dice las cuotas y la última fecha en vez de «N/A».
- **Configuración** — Las tasas de la política de préstamos se leen en % mensual y, si la financiera no pone tope, no lo hay.

## Novedad

Registrar clientes y préstamos es ahora más rápido y no se traba. El alta del cliente va en cinco pasos, busca la cédula en el padrón de la JCE y pide los datos que de verdad usan las financieras (estado civil, sector, referencias, ingreso, tipo de vivienda). La solicitud del préstamo va en seis pasos y enseña el contrato antes de crearla. Las listas de clientes y préstamos dicen de un vistazo el balance, el último pago y la mora, y la pestaña «Por desembolsar» reúne lo aprobado que falta entregar. Ya no falla crear un cliente o un préstamo con un campo opcional vacío, y los totales del préstamo cuadran con la calculadora.

## Interno

- F3a núcleo (plan `docs/superpowers/plans/` 7931bc6; rama `feat/f3-nucleo`, 30 commits hasta ed87d3d, más 9770159 y fc6cc33): piezas comunes F3 (errores de API, payload limpio, PageHeader, Stepper, KpiStrip, pestañas), conteos y KPI de cartera en la BD sin N+1, una sola regla de días de mora, orden en el servidor con desempate por pk, respuestas viejas descartadas en las listas.
- Migraciones: tenants 0022 (tasas a % mensual, topes por defecto nulos, campo por campo; no reversible: rollback = restaurar el dump), modelos de contrato sembrados al crear la financiera (dcc1535), help_text de plantillas. Runbook `docs/deployment/VPS.md` §7c (foto de la política antes y después de la 0022, re-siembra del demo con `--reset` confirmado).
- Siembra del demo con los servicios reales y e2e cliente → préstamo → aprobar → firmar → desembolsar (b7a83f5, 65da63a). `.cf-tabs` sin barra vertical (9770159).
