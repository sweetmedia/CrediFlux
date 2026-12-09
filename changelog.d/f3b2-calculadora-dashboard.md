---
id: f3b2-calculadora-dashboard
tipo: nuevo
area: Dashboard y calculadora
---

## Changelog

- **Dashboard** — Dashboard de Gerencia con la salud de la cartera (cartera bruta, antigüedad de la mora, PAR por saldo, eficiencia de cobro, programado contra cobrado y composición), lo que requiere atención y el cobro del día. Cobranza tiene su propio dashboard con la cola de gestiones priorizada, la mora por tramo y las promesas de la semana. Cada quien ve el de su rol, y cada bloque sólo si tiene permiso para sus datos.
- **Calculadora** — Calculadora nueva que compara en vivo los métodos de cálculo, enseña de qué se compone la cuota y la tabla de amortización; la simulación se descarga en PDF, se manda por WhatsApp o se convierte en un préstamo con los mismos términos. La tasa y los gastos se validan antes de calcular.
- **Pagos** — Saldar un préstamo antes de tiempo cobra completas las primeras cuotas que fije su contrato (la cláusula de indemnización del pagaré; 6 por defecto para contratos nuevos). Cada préstamo guarda el mínimo que dice su propio contrato, así que cambiar el de la financiera no toca los préstamos existentes.
- **Pagos** — Quien pide revertir un pago o condonar mora no puede autorizarlo con su propio código, salvo el dueño. Si no hay a quién pedírselo, el aviso dice que lo pida al dueño o a otro administrador.
- **Configuración** — Se quita «Pago anticipado» y su penalidad, que ningún cálculo usaba; las cuotas mínimas al saldar pasan a «Saldo anticipado».

## Novedad

El inicio de CrediFlux cambia según quién entra. Gerencia ve la salud de la cartera (cuánto está al día y cuánto en mora por tramos, la eficiencia de cobro y lo cobrado contra lo programado) y lo que pide atención hoy. Cobranza ve su cola de gestiones ordenada por prioridad, las promesas de pago y la mora por tramo. La calculadora compara los métodos de cálculo en vivo, enseña la tabla de amortización y con un toque saca el PDF, lo manda por WhatsApp o crea el préstamo. Y si un cliente salda antes de tiempo, se cobran completas las cuotas mínimas que dice su contrato.

## Interno

- F3b-2 (54a7eec..2dc044e) y mínimo al saldar por préstamo (f20a926): servicios `portfolio.py` y `collections_desk.py`, endpoints `/api/loans/dashboard/{manager,collections}/` recortados por permiso, piezas KPI/gráficos accesibles, calculadora con alemán = saldo insoluto en el backend.
- `Tenant.early_payoff_min_installments` (tenants 0024) y `Loan.early_payoff_min_installments` fijado desde la cláusula SEXTO del contrato al generarlo, firmarlo y desembolsarlo; loans 0034 (`{{clausula_saldo_anticipado}}`) y 0035 (N del contrato de cada préstamo existente; 0 sin contrato o con el genérico, incluidos los importados de SEANE).
- e2e `dashboard-calculadora`; demo con gestiones y promesas (f65ca22).
