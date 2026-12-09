---
id: moneda-prestamo-nuevo
tipo: corregido
area: Préstamos
---

## Changelog

- **Préstamos** — El asistente de nuevo préstamo muestra el monto, la cuota, el cronograma, los totales, el tope de la política y el valor de las garantías con el símbolo de la moneda por defecto de la financiera, no siempre con RD$.
- **Préstamos** — El ingreso mensual del cliente y del garante se ve con el símbolo de su propia moneda, y el ingreso del garante creado desde el asistente se guarda en la moneda por defecto de la financiera.
- **Préstamos** — El diálogo para condonar mora (y el de anular una condonación) usa la moneda del préstamo en los montos y en el campo del monto.

## Novedad

Si tu financiera trabaja con una moneda por defecto distinta del peso dominicano, el asistente de nuevo préstamo ya no muestra RD$ fijo: el monto, la cuota, el cronograma, los totales y las garantías salen con el símbolo de esa moneda. El ingreso mensual del cliente o del garante se muestra con la moneda en que está guardado, y al condonar mora los montos usan la moneda del préstamo.

## Interno

- Frontend: `simboloPolitica` (schema.ts) se exporta y lo usan page.tsx y los pasos Prestamo, Terminos, Garantias, Garantes y Revision; Cliente y Revision usan `simboloMoneda(monthly_income_currency ?? 'DOP')`; `WaiveLateFeeDialog` y `VoidLateFeeWaiverDialog` reciben `currency` (loans/[id] y payments/new lo pasan desde `loan.currency`).
- Backend: `monthly_income_currency` de sólo lectura en CustomerSerializer, CustomerListSerializer y GuarantorSerializer; `currency` (la del monto principal) en LoanSerializer y LoanListSerializer; `GuarantorSerializer.create` guarda el ingreso en `tenant.default_currency` (como el valor de las garantías); `update` no cambia la moneda guardada.
- Pruebas: vitest (asistente con USD por defecto e ingreso en EUR, diálogo de condonar con USD) y pytest en `apps/loans/tests/test_guarantor_ingreso.py`.
