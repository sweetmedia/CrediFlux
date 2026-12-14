# F3b-1b · Condonar mora y cláusula de mora del contrato — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal:** Que la financiera pueda condonar mora pendiente (total o parcial) con autorización del dueño o un administrador, y que la cláusula de mora del contrato y del pagaré diga exactamente la política configurada (porcentaje, monto fijo o sin mora; frecuencia; días de gracia).

**Decisiones de Juan (4-dic):** sí a condonar mora. El modelo de contrato de referencia es `~/Documents/NexConnect Solutions/Crediflux/Pkantillas/Plantilla de contrato_tmp_pagarecodeudormontototalconinteres.docx` (cláusula: «una suma adicional equivalente a un DOS PUNTO CINCO (2.5%) por ciento del valor de dicha cuota por cada día de retraso en el pago de la misma, a título de interés indemnizatorio, o mora»); el repo ya lo tiene como `backend/apps/loans/contract_templates/pagare_notarial_codeudor.txt`.

**Rama:** `feat/f3-pagos` (worktree `../CrediFlux-v2-f3-nucleo`), sigue desde 0fb129a. Tests: `docker exec cf-f3-nucleo pytest …`; front `cd frontend && npx vitest run …`.

## Global Constraints
- Igual que F3b-1 (`2026-12-04-f3b-pagos.md` § Global Constraints): `cf-root`, clases `cf-*`, claro/oscuro, 390 px, español, `RD$ 12,345.00`, `Decimal` + `quantize(0.01)`, errores junto al campo.
- Condonar exige **motivo + código TOTP del dueño o un administrador**, con el mismo mecanismo que revertir pago (`verify_totp_once`, `apps/users/lockout.py`: 3 fallos bloquean 15 min, `/api/users/authorizers/`). Permiso nuevo `late_fees.waive` en `apps/users/permissions_catalog.py`, asignado a los mismos roles que `payments.void`.
- Una condonación no se borra ni se edita; se puede **anular** con la misma autorización (queda en bitácora).
- Toda cifra de mora pendiente en el sistema = `late_fee_amount − late_fee_paid − late_fee_waived`.

## Task 1: Condonación en el backend
**Files:** `backend/apps/loans/models.py` (modelo `LateFeeWaiver`; `LoanSchedule.late_fee_waived` MoneyField default 0), migración nueva, `backend/apps/loans/services/payment_allocation.py`, `backend/apps/loans/signals.py`, `backend/apps/loans/late_fees.py` y `management/commands/calculate_late_fees.py`, `backend/apps/loans/views.py` (acción en `LoanViewSet`), serializers, `apps/users/permissions_catalog.py`, `tests/test_authz_matrix.py` (o donde viva la matriz).
**Interfaces:**
- `LateFeeWaiver(loan FK, schedule FK related_name='late_fee_waivers' on_delete=RESTRICT, amount MoneyField DOP, reason TextField, authorized_by FK user, created_by FK user, created_at, voided_at null, voided_by null, void_reason blank)`.
- `POST /api/loans/{id}/waive-late-fee/` (`late_fees.waive`) cuerpo `{items: [{schedule, amount}], reason, authorizer_id, code}` → 201 `{waivers: [...], loan: {outstanding_balance, mora_pendiente}}`. Errores en español por campo: monto mayor que la mora pendiente de esa cuota («La mora pendiente de la cuota 3 es RD$ 500.00.»), cuota de otro préstamo, motivo vacío, código (`{'code': ['Código incorrecto. Quedan N intentos.']}`), 429 bloqueo. Sin `items` → condona toda la mora pendiente del préstamo.
- `POST /api/loans/{id}/late-fee-waivers/{waiver_id}/void/` (`late_fees.waive`, misma autorización) → la anula.
- `GET /api/loans/{id}/late-fee-waivers/` (`loans.view`).
- `LoanSchedule.late_fee_waived` = Σ condonaciones no anuladas; se reconstruye en el mismo `reconcile` que las líneas de pago, con el préstamo bloqueado (`select_for_update`, orden préstamo → cuota).
- `open_installments`: mora pendiente resta `late_fee_waived`. `cubierta` (signals): `late_fee_paid + late_fee_waived ≥ late_fee_amount`. `reconcile_loan_state` no cierra con mora pendiente neta.
- `calculate_late_fees`: la mora calculada nunca baja de `late_fee_paid + late_fee_waived` y una condonación no se «recupera» al recalcular (la mora que siga generándose después sí se cobra).
- Auditoría: evento por condonación y por anulación (mismo patrón que el reverso de pago; aparece en `auditAPI.getLogs({object_id: loan.id})`).
**Tests (TDD):** condonar total y parcial; monto mayor → 400; código malo → 400 con intentos; 3 fallos → 429; sin 2FA en ningún autorizador → mensaje del reverso; cuota con mora condonada y capital+interés pagados → `paid`; último pago + condonación cierran el préstamo; anular la condonación reabre la cuota; `calculate_late_fees` después de condonar no reaparece la mora condonada; vista previa y alta de pago ya no cobran la mora condonada; matriz de permisos.

## Task 2: Cláusula de mora del contrato
**Files:** `backend/apps/loans/utils_contracts.py`, `backend/apps/loans/contract_templates/contrato_prestamo.txt` y `pagare_notarial_codeudor.txt`, migración de datos si las plantillas viven también en `ContractTemplate` de cada financiera (revisar `models_contracts.py`, `services/contracts.py`, migraciones 0010/0021), `backend/apps/loans/tests/test_contract_variables.py`.
- Variable nueva `{{mora_clausula}}` según la política de la financiera (`late_fee_type`, `late_fee_percentage`, `late_fee_fixed_amount`, `late_fee_frequency`, `grace_period_days`):
  - porcentaje: «una suma adicional equivalente al DOS PUNTO CINCO POR CIENTO (2.5 %) del valor de dicha cuota por cada día de retraso» (número en letras + cifra; frecuencia de `LATE_FEE_FREQUENCY_ES`).
  - fijo: «una suma adicional de QUINIENTOS PESOS DOMINICANOS CON 00/100 (RD$ 500.00) por única vez al vencer la cuota».
  - con días de gracia > 0: añade «, después de N (n) días de gracia».
  - sin mora (`none`): la cláusula dice que no se cobra recargo por mora, conservando costas y gastos.
- Las dos plantillas del repo usan `{{mora_clausula}}`; `{{mora_porcentaje}}` sigue existiendo (plantillas propias de financieras) pero con monto fijo da el monto, no «0%».
- Plantillas ya copiadas a la BD de cada financiera: si el texto guardado es idéntico al de fábrica anterior, se actualiza; si fue editado, no se toca (reportar cuántas).
**Tests:** texto para porcentaje diario (igual al modelo de Juan: 2.5 % por día), fijo único, con gracia, sin mora; las dos plantillas renderizan sin `{{`; plantilla editada no se pisa.

## Task 3: Condonar mora en las pantallas
**Files:** `frontend/app/loans/[id]/page.tsx` (+ pestaña Cronograma en `tabs.tsx`), `frontend/components/payments/ReversePaymentDialog.tsx` (extraer el bloque de autorización — select «Autoriza» + 6 cajas + mensajes 400/429/sin autorizadores — a un componente compartido `components/payments/AutorizacionTotp.tsx`), nuevo `components/loans/WaiveLateFeeDialog.tsx`, `frontend/app/payments/new/page.tsx`, `frontend/lib/api/loans.ts`, `frontend/types/index.ts`.
- Préstamo: acción «Condonar mora» (sólo con `can('late_fees.waive')` y mora pendiente > 0). Modal: tabla de cuotas con mora pendiente (casilla + monto editable, por defecto toda), total a condonar, motivo obligatorio, autorización TOTP compartida. Tras condonar: refresca préstamo y cronograma; el cronograma muestra «Mora condonada» por cuota; la bitácora/actividad muestra el evento. Lista de condonaciones del préstamo con «Anular» (misma autorización).
- Registrar pago: en «Qué está pagando», si hay mora pendiente y permiso, enlace «Condonar mora» que abre el mismo modal y luego recalcula la vista previa.
- Reverso de pago sigue igual por fuera (sus tests verdes) usando el componente compartido.
**Tests:** permiso y visibilidad; monto mayor que la pendiente desactiva «Condonar»; 400 de código bajo las cajas; 429 como bloqueo; tras éxito se refresca; en registrar pago la vista previa se recalcula.

## Task 4: Demo y e2e
- `seed_demo_data`: nada obligatorio; e2e `frontend/tests/e2e/flujo-pago.spec.ts` o nuevo `condonar-mora.spec.ts` sólo si el demo tiene un autorizador con 2FA que el e2e pueda usar sin secretos en el repo; si no, se omite con nota.
- Verificación final: `docker exec cf-f3-nucleo pytest -q`, `npx vitest run`, `npm run typecheck`, `npm run build`.

**Fuera:** condonar interés o capital (sólo mora); condonación masiva de varios préstamos; reglas de tope por rol.
