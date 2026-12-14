# Inventario de moneda hard-coded (RD$ / 'DOP') — branch fix/moneda-resto
Worktree: /Users/JuanPerez/Documents/Django Projects/CrediFlux-v2-f3-nucleo
Rutas abajo relativas al worktree. FE = frontend/app salvo que diga otra cosa. BE = backend/apps.
Buckets: L=LEGIT, O=OBJECT, A=AGGREGATE, I=INPUT, T=TEXT.

## 0. Hechos transversales (leer primero)

### Columnas djmoney `<campo>_currency`
- Loan: principal_amount, payment_amount, outstanding_balance, total_paid, total_interest_paid, late_fees (+ `_currency` cada uno). BE loans/models.py:309-417.
- LoanSchedule: total_amount, principal_amount, interest_amount, paid_amount, late_fee_amount, late_fee_paid, interest_waived, late_fee_waived. models.py:579-643.
- LoanPayment: amount, principal_paid, interest_paid, late_fee_paid. models.py:691-713.
- PaymentAllocation (lineas por cuota): late_fee_paid, interest_paid, principal_paid, interest_waived. models.py:810-831.
- LateFeeWaiver.amount (865). Collateral.estimated_value / appraisal_value (926-931). Customer.monthly_income (101). Guarantor.monthly_income (models_guarantors.py:53). CollectionContact.promise_amount (models_collections.py:148).
- cashbox: CashSession.opening_balance/closing_balance/expected_balance/difference (models.py:60-78), CashMovement.amount (166). CashRegister NO tiene moneda. DenominationCount: enteros por billete/moneda DOP.
- billing: Invoice.subtotal/total_itbis/total_discount/total, InvoiceItem.unit_price/discount_amount/itbis_amount/total (models.py:250-423).
- users.User.daily_collection_target (users/models.py:60; solo admin, no se usa en FE ni serializers). Tenant: late_fee_fixed_amount, min/max_loan_amount, collateral_required_above, auto_approval_max_amount, enhanced_verification_amount, guarantor_required_above + `currency_limits` JSON.
- TODOS los MoneyField tienen `default_currency='DOP'` (49 lineas): si una escritura no trae `<campo>_currency`, se guarda DOP.

### Que serializers exponen moneda hoy
- SI: LoanSerializer.currency y LoanListSerializer.currency (loans/serializers.py:698,879; get_currency -> principal_amount.currency.code, _moneda_del_prestamo en :681). CustomerSerializer / CustomerListSerializer / GuarantorSerializer: monthly_income_currency (:133,243,1384). Billing serializers: *_currency. Tenants: *_currency de la politica. `/api/config/` (core/views.py:get_tenant_config): {currency, currency_symbol, decimal_places, company_name} = tenant.default_currency/currency_symbol.
- NO (hay que agregar `currency`):
  - LoanScheduleSerializer (loans/serializers.py:392) — usado por /api/loans/schedules/, /api/loans/schedules/overdue/ (LoanScheduleViewSet.overdue views.py:1947), /api/loans/{id}/schedule/. Campos aplanados a `.amount`.
  - LoanPaymentSerializer (:423) y LoanPaymentDetailSerializer (:497) — /api/loans/payments/, /{id}/, /{id}/payments/. Solo `amount` plano.
  - CollateralSerializer (:306) — to_representation convierte a float, descarta moneda. OJO: Collateral se crea en la moneda POR DEFECTO DEL TENANT (serializers.py:335-380), no en la del prestamo.
  - LateFeeWaiverSerializer (:1538). (Pero el `extra_data` de auditoria de views.py:970/1044/1790 YA lleva `currency`.)
  - CollectionContactSerializer (:1157): promise_amount plano.
  - cashbox: CashSessionSerializer, CashMovementSerializer (todo `.amount`, sin moneda).
  - Dashboards / stats / overdue-board / payments-stats: JSON de strings sin moneda (ver seccion Aggregates).

### Helpers de dinero del FE y como toman moneda hoy
- frontend/lib/utils/currency.ts: `formatMoney(amount, currencySymbol: string, decimals=2)` (el simbolo se pasa como string con espacio: 'RD$ '), `simboloMoneda(code)` (tabla SIMBOLOS_MONEDA DOP/USD/EUR/GBP, fallback = el codigo), `formatCurrency` (@deprecated).
- frontend/app/customers/format.ts: `money(n, decimals)` = formatMoney(n,'RD$ ') **HARD-CODED** (:31) y `amount(n, decimals)` = sin simbolo (:36). Re-exportados por app/loans/format.ts:4 y app/payments/format.ts:5. `money` lo usan: customers/[id] (tabs 6x, page 2x), loans/[id] (page 6x, tabs 3x, PrestamoMovil 5x), loans/new/steps/Terminos.tsx:20 (OJO: ese define su propio `money` sin simbolo), payments (page 2, new 10, [id] 7, format.ts 1), dashboard Gerencia 7x y Cobranza 7x. Es la causa raiz: cambiarle la firma a `money(n, moneda, decimals)` arrastra ~60 llamadas.
- frontend/lib/utils.ts:9 `formatCurrency(amount, currency='DOP')` con Intl (es-DO/en-US): sin usos detectados en app/ (solo definicion).
- frontend/lib/contexts/ConfigContext.tsx: default {currency:'DOP', currency_symbol:'RD$'}; `useConfig()` -> tenant default. Lo usan: components/ui/money.tsx (`<Money>`, usado por components/ui/confirm-dialog.tsx:98 -> loans/[id] y billing/[id]), collections/page.tsx:121, cashbox/page.tsx:93, collector/page.tsx:94, billing/page.tsx, billing/dgii-reports/page.tsx:99, AuthShell.
- frontend/components/ui/money-input.tsx: prop `currencySymbol?` (prefijo opcional).
- frontend/components/cf/KpiStrip.tsx: `KpiItem.currency?: string` = **prefijo ya formateado** ('RD$'), UNA sola moneda por KPI; `value` es ReactNode ya formateado. Nada para 1 KPI = N monedas.
- frontend/components/cf/charts/BarChart.tsx: prop `format?: (v:number)=>string` (una sola funcion para todas las series/tooltip/tabla). HBars.tsx: `value: ReactNode` por fila, ya formateado; por-fila posible.
- Local `formatCurrency` duplicados (Intl DOP o config.currency_symbol) en ~17 paginas de collections/, schedules/overdue, collector, billing, dgii-reports.
- Gerencia/Cobranza usan `amount()` (sin simbolo) + cabecera "RD$" hard-coded.

### Hallazgos sorprendentes
1. **Pago nuevo en moneda equivocada**: LoanPaymentCreateSerializer (loans/serializers.py:547) NO incluye ni deriva `amount_currency`; FE payments/new (page.tsx:398-400) manda `amount` plano => djmoney guarda DOP aunque el prestamo sea USD. Luego `signals.reconcile_loan_from_payments` usa `Money(total, loan.principal_amount.currency)` y `cashbox.services.record_payment_inflow` usa `payment.amount.currency` => moneda inconsistente. Los tests pasan `amount_currency:'DOP'` explicitamente. Debe fijarse `amount_currency = loan.principal_amount.currency` en LoanPaymentCreateSerializer.create/to_internal_value (patron ya usado en LoanCreateSerializer:1032 con la moneda del tenant).
2. **Prestamo nuevo siempre en moneda por defecto**: el wizard (FE loans/new) no manda `principal_amount_currency` (ni hay selector de moneda); LoanCreateSerializer.to_internal_value (:1032-1047) inyecta tenant.default_currency. Un tenant no puede prestar en 2da moneda desde la UI todavia.
3. **Cliente: ingreso siempre DOP**: CustomerSerializer (:128-133) comenta "Ingreso en DOP", MoneyAmountField decimal plano => se guarda DOP aunque el tenant tenga default USD (Guarantor si usa tenant default, :1438). Los prefijos RD$ de Laboral/edit son coherentes con lo guardado pero no con la regla.
4. **Caja**: CashSessionOpenSerializer/CashMovementCreate guardan en DOP (default); FE cashbox/page.tsx:195 manda 'DOP' fijo. Los movimientos que genera un pago heredan la moneda del pago (cashbox/services.py:50-61, 87, 104) pero `session.expected_balance` (views.py:138-145, 174-177) suma `Sum('amount')` de todas las monedas.
5. FE collector/page.tsx:128 lee `schedule.total_amount_currency || 'DOP'` pero LoanScheduleSerializer no emite ese campo => siempre 'DOP' (campo fantasma).
6. FE collections/* y schedules/overdue: sumas con `reduce` en JS sobre filas de /schedules/overdue/ y /payments/ sin moneda (mezclan monedas en un numero).
7. Sum de MoneyField en el ORM (`Sum('principal_amount')`, `Sum('outstanding_balance')`, `Sum('amount')`) suma la columna numerica IGNORANDO `*_currency`; ninguna agregacion hace `.values('<campo>_currency')`. Los servicios de dashboard (portfolio.py, collections_desk.py, overdue_board.py) usan expresiones `ExpressionWrapper(... DecimalField)` anotadas `_saldo/_p/_debido/_vencido`: son Decimal puro, sin Money, asi que para agrupar por moneda hay que agrupar por la columna del padre (`principal_amount_currency` en Loan; `loan__principal_amount_currency` o `total_amount_currency` en LoanSchedule; `payment__amount_currency` / `loan__principal_amount_currency` en PaymentAllocation).
8. `dashboard_statistics` (LoanViewSet, /api/loans/dashboard_statistics/) y `/customers/{id}/statistics/` no tienen consumidor FE (solo lib/api/customers.ts:71 sin uso en pantallas): bajo riesgo pero siguen mezclando monedas.
9. Contratos: `amount_to_words_es(..., 'PESOS DOMINICANOS')` (utils_contracts.py:178) y default 'PESOS' (:84) hard-coded en letras.
10. Politica de mora y `policy_for(tenant, currency)` ya son por moneda; `/api/loans/policy-impact/` ya acepta `currency`. `mora_regla_json(tenant, moneda)` ya recibe la del prestamo.

---
## 1. FRONTEND (grep: 131 lineas; ya excluidos tests y lib/novedades.ts)

### Dashboard (FE app/dashboard) — fuente: GET /api/loans/dashboard/manager/ (ManagerDashboardView) y /dashboard/collections/ (CollectionsDashboardView), loans/views_dashboard.py. NINGUN bloque lleva moneda.
| Archivo:linea | Que es | B | Moneda / endpoint |
|---|---|---|---|
| Gerencia.tsx:391 `db-hero__cur` "RD$" + :307 `bruta` | Cartera bruta (hero) | A | portfolio.cartera() portfolio.py:208 -> `Sum('_saldo')` sobre _cartera_qs (capital pendiente por cuota, Subquery); no agrupa moneda |
| Gerencia.tsx:163 header "Saldo RD$" + :631,:680,:693 | Antiguedad por tramo | A | portfolio.antiguedad() :233, Sum('_saldo', filter=tramo) |
| Gerencia.tsx:639 "saldo RD$" + :648 | Cartera por tipo | A | portfolio.por_tipo() :361 (Count + Sum('_saldo') group by loan_type) |
| Gerencia.tsx:325,329 (par30), HBars :669-690 | PAR 30/60/90 | A | portfolio.par() :253 |
| Gerencia.tsx:346,350, :582,:586 (money) | Eficiencia + Programado vs cobrado (BarChart :563, format=money) | A | portfolio.eficiencia() :274 / programado_vs_cobrado() :316 (Sum de lineas PaymentAllocation y cuotas) |
| Gerencia.tsx:708-722 | Recaudado vs desembolsado | A | portfolio.recaudado_vs_desembolsado() :299 (Sum lineas + Sum('principal_amount')) |
| Gerencia.tsx:452,:121 (header "Monto RD$"), :124 | Solicitudes por aprobar (total + filas) | A (total) / O (filas) | views_dashboard._solicitudes() :107 `Sum('principal_amount')`; filas por loan -> agregar `moneda` a cada fila (loan.principal_amount.currency.code) |
| Gerencia.tsx:482 | "peor" mora sin gestion | O | collections_desk.sin_gestion filas `{loan_id,numero,cliente,vencido}`: agregar `moneda` en `_fila()` collections_desk.py:135 |
| Cobranza.tsx:369-370 (KpiStrip currency 'RD$') + :378 | Saldo vencido | A | collections_desk.vencido() :153 Sum('_p') |
| Cobranza.tsx:215 header "Vencido RD$", :218, :444, :460,:480,:494,:506 | Colas/alertas por prestamo (vencido) | O (filas) / A (totales `alerta.vencido` views_dashboard._alerta :99 suma en Python `sum(f['vencido'])` mezclando monedas) | _fila() collections_desk.py:135 |
| Cobranza.tsx:414,:418, :560 (en_juego), :620,:632 | Eficiencia, cola.en_juego (`Sum('_debe')` :366), mora_por_tramo (:187 Sum('_p')) | A | collections_desk.cola/mora_por_tramo; eficiencia() portfolio |
| dashboard/comun.tsx:161,:183 | Cuotas de hoy (total/cobrado + filas) | A / O | collections_desk.cuotas_hoy() :386 (Sum('_monto'), Sum('_cobrado'); fila `monto`) |
| InicioMovil.tsx:19 (`Rd` helper), :48, :91,:96,:101,:111,:125 + lib/format/montoCorto.ts | Version movil de todo lo anterior | A | mismos endpoints (manager) |

### Prestamos
| Archivo:linea | Que es | B | Moneda / endpoint |
|---|---|---|---|
| loans/page.tsx:100 "Monto RD$", :134 "Balance RD$" (+ amount() filas) | Columnas lista | O | LoanListSerializer.currency YA existe (`loan.currency`) |
| loans/PrestamosMovil.tsx:84 | Saldo fila | O | idem `l.currency` |
| loans/page.tsx:292,298,304,311 (KpiStrip currency) | Cartera activa / Desembolsado mes / Vencido +30 / Por aprobar | A | GET /api/loans/stats/ -> LoanViewSet.stats views.py:1092; `qs.aggregate(Sum('outstanding_balance', filter), Sum('principal_amount', filter)...)`, devuelve strings 2 dec (active_balance, pending_amount, overdue_30_amount, disbursed_month_amount). No agrupa moneda. FE: loans/page.tsx + KpiStrip |
| loans/[id]/page.tsx:187,199,206,221 | KPI Balance, Pagado, Proxima cuota, Mora | O | `loan.currency` (LoanSerializer); proxima cuota = schedule de ese prestamo (misma moneda) |
| loans/[id]/page.tsx:564 (money total_amount) + PrestamoMovil.tsx:56 (Rd),159,160,241-245 | Detalle | O | `loan.currency` |
| loans/[id]/tabs.tsx:58 "Cuota RD$", :73 "Saldo RD$", :215 | Cronograma (rows de /loans/{id}/schedule/) | O | loan.currency de la pagina (el padre ya lo tiene; LoanScheduleSerializer no trae) |
| loans/[id]/tabs.tsx:269 "Monto RD$", :296 | Pagos del prestamo | O | loan.currency (pagos del prestamo = su moneda una vez arreglado hallazgo #1); o agregar `currency` a LoanPaymentSerializer |
| loans/[id]/tabs.tsx:328 (`money(w.amount)`) | Condonaciones | O | loan.currency, o LateFeeWaiverSerializer.currency |
| loans/[id]/tabs.tsx:396 (`money(c.appraisal_value ?? c.estimated_value)`) | Garantias | O | NO esta en API: CollateralSerializer (loans/serializers.py:306) debe agregar `estimated_value_currency`/`currency`; su moneda puede diferir del prestamo (se crea con tenant default) |
| loans/[id]/tabs.tsx:558 (comentario) + :561-572 `money(x.amount)` | Linea de auditoria de condonacion | O/T | `extra_data.currency` YA viene (views.py:970,1044) |
| loans/overdue/page.tsx:221 "Vencido RD$", :233 "Mora RD$", :271 `RD$ {amount(p.monto)}` (promesa) | Tabla tablero mora (filas) | O | GET /api/loans/overdue-board/ filas `_fila()` views_overdue.py:51: NO traen moneda -> agregar `moneda` (loan.principal_amount.currency.code; anotar `principal_amount_currency`) |
| loans/overdue/page.tsx:353,360,364,368 (KpiStrip) + MoraMovil.tsx:43,44 | KPIs mora (saldo_en_riesgo, vencido, mora, promesas.monto) | A | OverdueBoardView `resumen` <- overdue_board.resumen() overdue_board.py:174: `_base(hoy).aggregate(Sum('outstanding_balance'), Sum('_vencido'), Sum('_mora'), Sum('_promesa_monto'))` + `cartera` Sum(outstanding_balance) para pct. Devuelve `{saldo_en_riesgo, pct_cartera, vencido, cuotas_vencidas, mora, dias_promedio, promesas:{monto,prestamos,hoy}}` |
| loans/overdue/page.tsx:460 + :47-49 sumaVencido | Barra "N seleccionados · RD$ X" (suma JS de filas) | A | suma en JS de `vencido` de filas; hay que sumar por moneda |
| MoraMovil.tsx:96 | fila vencido | O | moneda por fila (a agregar) |
| loans/new/schema.ts:346 | `simboloMoneda(policy?.default_currency || 'DOP')` | L | fallback correcto |
| loans/new/steps/Cliente.tsx:208, Revision.tsx:82 | ingreso `monthly_income_currency ?? 'DOP'` | L | ya usa moneda del cliente |
| components/loans/WaiveLateFeeDialog.tsx:28,:281 | `moneda || 'DOP'` | L | recibe `currency` del prestamo |

### Pagos
| Archivo:linea | Que es | B | Moneda / endpoint |
|---|---|---|---|
| payments/page.tsx:117 "Monto RD$" | Tabla pagos | O | LoanPaymentSerializer NO trae moneda -> agregar `currency` (payment.amount.currency.code) |
| payments/page.tsx:298,304,310 (+ :316 mora cobrada, revertidos, :348 money(stats.today.amount)) | KPIs Cobrado hoy/mes, Mora cobrada, Revertidos | A | GET /api/loans/payments/stats/ -> LoanPaymentViewSet.stats views.py:1487: `Coalesce(Sum('amount'))` dia/mes/revertidos/por_metodo (`methods[].amount/pct`), late_fee Sum('late_fee_paid'). Respuesta: `{today:{amount,count,field_count}, month:{amount,count,late_fee_amount,late_fee_installments}, methods:[{method,amount,pct}], reversed_month:{amount,count}, by_status:{...}}` |
| payments/[id]/page.tsx:76 "Total RD$", :96,:98 `money()` | Lineas por cuota del detalle | O | LoanPaymentDetailSerializer.allocations (payment_summary.linea_json) sin moneda -> `currency` del pago |
| payments/[id]/page.tsx:285,289,292,300 + :348 | KPIs del pago | O | `payment.currency` (a agregar) |
| components/payments/ReversePaymentDialog.tsx:119 `formatMoney(amount,'RD$ ')` | Monto del pago a revertir | O | pasar `currency` del pago desde payments/[id]/page.tsx:309; (balances `:125-126` sin simbolo) |
| payments/new/page.tsx:158 "Cuota RD$", :163 "Mora RD$", :164 "Debe RD$", + money() :122,:431,:444,:493,:635,:769,:928 | Cuotas abiertas del preview | O | `loan.currency` (page.tsx:101 ya mapea `str(l.currency)||'DOP'` = L). POST /api/loans/payments/preview/ no devuelve moneda; la del prestamo elegido basta |
| payments/new/page.tsx:651 prefijo "RD$" del monto recibido | Input monto | I | Se guarda en moneda DEFAULT del modelo (DOP) — ver hallazgo #1; debe ser la del prestamo (`loan.currency`) y el BE debe fijarla |
| payments/new/page.tsx:101 | `currency: str(l.currency) \|\| 'DOP'` | L | |

### Clientes
| Archivo:linea | Que es | B | Moneda / endpoint |
|---|---|---|---|
| customers/format.ts:29 (doc), :31 `money()` | Helper hard-coded | O (causa raiz) | ver Helpers |
| customers/page.tsx:77 "Balance RD$", ClientesMovil.tsx:79 | Balance por cliente (suma de sus prestamos activos/defaulted) | A | CustomerListSerializer.get_total_balance (loans/serializers.py:262-276) y anotacion `_total_balance` (views.py:112-120 `Sum('outstanding_balance')` por cliente). Un cliente con 2 monedas se mezcla. Orden `?ordering=balance` usa `_total_balance` |
| customers/[id]/page.tsx:201 "Exposicion actual", :207 "Pagado acumulado" + ClienteMovil.tsx:40(Rd),:97 | KPIs ficha | A | JS: customers/[id]/resumen.ts:19 `abiertos.reduce(outstanding_balance)` y pagado = suma de payments (GET payments?loan__customer) -> sin moneda por pago |
| customers/[id]/page.tsx:214, ClienteMovil.tsx:101 | Proxima cuota | O | `proxima` = loan -> `loan.currency` (LoanListSerializer) |
| customers/[id]/page.tsx:275,:479 `money(cuotaMensual,0)`, :466 `money(ingreso,0)`, ratio cuota/ingreso | Cuotas activas vs ingreso | A (suma JS de payment_amount de varios prestamos) + O (ingreso: `customer.monthly_income_currency`) | mezcla monedas y ademas divide cuota/ingreso (comparar monedas distintas) |
| customers/[id]/tabs.tsx:183 "Total RD$" (cuotas), :369 "Monto RD$" (pagos), :294-297,:332-333 money() prestamos | Tablas ficha | O | `loan.currency` para prestamos; cuotas/pagos sin moneda -> la del prestamo |
| ClienteMovil.tsx:139 | `total × RD$ payment_amount` | O | l.currency |
| customers/[id]/edit/form.ts:179 `RD$ ${v}` | "Antes:" del ingreso | O | `customer.monthly_income_currency` |
| customers/[id]/edit/page.tsx:428, customers/new/steps/Laboral.tsx:54 (`Prefixed prefix="RD$"`) | Input ingresos | I | Se guarda DOP (CustomerSerializer :128 MoneyAmountField plano, default 'DOP'); decidir: moneda por defecto del tenant (como Guarantor :1438) |
| customers/new/steps/Confirmar.tsx:96 `formatMoney(ingreso,'RD$ ')` | Resumen del alta | I | idem |
| customers/new/steps/ui.tsx:94 | comentario del componente Prefixed | L | |
| collections/reports/clientes/page.tsx:55,:199 | monthly_income del cliente (Intl DOP) | O | `customer.monthly_income_currency` ya en API |

### Calculadora (FE app/calculator) — POST /api/loans/calculate/ (LoanCalculatorView views.py:3233) y /calculate/pdf/ (SimulationReport). Sin moneda en request ni response.
| calculator/page.tsx:313,:401 prefijos "RD$" (monto, gastos legales) | I | No se guarda nada; moneda = default del tenant (ConfigContext.config.currency / `/api/loans/policy/` default_currency) o selector si hay varias admitidas |
| calculator/page.tsx:28 `rd()`, :97 "Cuota RD$", :100 "Balance RD$", :125,:131,:137,:143 (KpiStrip), :`gastos` | Resultados | I (misma moneda que el input) | idem |
| (PDF) BE loans/reports.py:1069 SimulationReport._money | T | recibe `data` del input: agregar `currency` al CalculatorInputSerializer |

### Cobranza / reportes (FE app/collections/*, app/schedules/overdue, app/collector) — **todas las llamadas son a endpoints de lista sin moneda y suman en JS**
| Archivo:linea | Que | B | Fuente / moneda |
|---|---|---|---|
| collections/reports/page.tsx:125 (+:316,:333,:337,:431) | Cartera total, exposicion vencida, mora, total cobrado | A | `loansAPI.getStatistics()` -> LoanViewSet.statistics views.py:1058 (`{total_loans,...,total_disbursed,total_outstanding,total_collected}` Sum() sin moneda) + JS reduce de /schedules/overdue/ |
| collections/reports/cartera/page.tsx:59 (+:125-146,:169,:192) | Idem + buckets | A (+O por fila) | getStatistics() + /schedules/overdue/ (reduce :62-80) + loans list (loan.currency) |
| collections/reports/cuotas/page.tsx:46 (+:96,:103,:125,:150) | Balance proyectado/vencido | A (JS :63-65) + O filas | /schedules/ y /schedules/overdue/ (sin moneda) |
| collections/reports/vencimientos/page.tsx:41 | Grupos por antiguedad | A (JS :54) | /schedules/overdue/ |
| collections/reports/pagos/page.tsx:70 (+:138-150,:208) | Cobrado/capital/interes/mora | A (JS :87-90) + O | /payments/ (sin moneda) |
| collections/reports/caja-banco/page.tsx:56 (+:101-103,:117,:129) | Caja/Banco/Digital | A (JS :64,:76-78) + O | /payments/?payment_method= (sin moneda) |
| collections/reports/promesas/page.tsx:52 (+:172,:197,:213) | Monto prometido | A (JS :65-67) + O | CollectionContactSerializer.promise_amount (sin moneda; columna promise_amount_currency existe) |
| collections/reports/estado-cuenta/page.tsx:53 (+:125,:126) | Balance/pagado por prestamo | O | loan.currency (LoanListSerializer) |
| collections/reports/productividad/page.tsx | sin dinero | — | |
| collections/page.tsx:121 (`config.currency_symbol`, sin literal) (+:226,:239,:256,:443) | Mesa: vencido, mora | A (JS :97-98) | /schedules/overdue/ ; simbolo = tenant default para TODO (incorrecto cuando hay 2 monedas) |
| collections/contacts/page.tsx:173 (+:459), contacts/new/page.tsx:154 (+:314,:330,:508,:536), reminders/new/page.tsx:126,:147 (+:316,:332,:463) | Balance de prestamo / monto prometido | O (balance: loan.currency) / I (monto prometido: guardar con la moneda del prestamo; CollectionContactCreateSerializer :1179 no fija moneda -> default DOP) | |
| schedules/overdue/page.tsx:83 (+:215-228,:315-323,:414-420) | KPIs exposicion + filas | A (JS :141-142) + O | /schedules/overdue/ |
| collector/page.tsx:94 (`config.currency_symbol \|\| 'RD$'`), :97-100, :128 (`total_amount_currency \|\| 'DOP'`), :206,:257,:378,:414-422,:499 | Cobros del cobrador | O (filas) + A (JS :206,:499) | /schedules/overdue/; el campo `total_amount_currency` no existe en la API (hallazgo #5) |

### Caja
| cashbox/page.tsx:93-97 `config.currency_symbol \|\| 'RD$'` + :537,:569,:613 labels "(símbolo)" | Montos de sesion/movimientos y labels de inputs | O + I | CashSessionSerializer/CashMovementSerializer sin moneda (session = DOP por default; movimientos de pago heredan moneda del pago). Agregar `currency` a ambos; |
| cashbox/page.tsx:195 `amount_currency: 'DOP'` | Alta de movimiento manual | I | se guarda DOP explicito; deberia ser la moneda de la sesion |
| (A) BE cashbox/views.py:138-145 (close_session expected = opening + Sum(inflow) - Sum(outflow)), :171-195 session_summary, models.py:112-129 total_inflows/outflows | Totales de sesion | A | `Sum('amount')` de todas las monedas de la sesion; hay que agrupar por `amount_currency` |

### Facturacion (billing)
| billing/page.tsx:93, billing/[id]/page.tsx:302, billing/new/page.tsx:123 (formatCurrency `RD$`), billing/new/page.tsx:152 `unit_price_currency:'DOP'` | Facturas e-CF | L | Comprobantes fiscales DGII/e-CF son por ley en DOP (BE ecf_provider.py:241,411 `moneda:'DOP'`). Nota: billing/page.tsx importa useConfig pero formatea fijo RD$ (correcto) |
| billing/dgii-reports/page.tsx:99-104 | Reportes 606/607 | L (con cambio) | Son en DOP por ley (BE reports_dgii.py suma interes/capital/mora cobrados por pagos -> A en una sola moneda). Usa `config.currency_symbol` => si el tenant cambia default a USD mostraria "US$" sobre cifras DOP: fijar 'RD$'. Nota: BE reports_dgii.py:230-245 suma `Decimal` de pagos sin filtrar moneda; un pago USD se sumaria como DOP |

### Ajustes / tenants
| settings/organization/page.tsx:141 | `default_currency ... : 'DOP'` fallback | L |
| settings/loans/useBorradorPolitica.ts:110 (label 'Peso dominicano (RD$)'), :168 (default 'DOP' de la opcion), :283 (normaliza invalidos a 'DOP'), :608-609 (`moneda ?? 'DOP'`, `monedasAdmitidas ... ['DOP']`) | Selector de moneda de la politica | L |
| settings/loans/secciones/campos.tsx:113 (docstring), :229 (docstring `Unidad`) | comentarios | L |
| register/page.tsx:425,:443 | Precio del plan SaaS "RD$ 1,499/mes" | L (precios de CrediFlux en DOP) |
| ai/page.tsx:26, components/AIChatBubble.tsx:23 | Prompts de ejemplo "RD$50,000" | L (texto de ejemplo; opcional neutralizar) |
| v2-probe/page.tsx:317 | pagina de prueba | L |
| lib/contexts/ConfigContext.tsx:17-18, lib/utils.ts:8-9, lib/utils/currency.ts:22 (tabla), cf/KpiStrip.tsx:11, cf/charts/BarChart.tsx:21, cf/charts/HBars.tsx:8, lib/api/loans.ts:471 | defaults / tabla / comentarios | L |

---
## 2. BACKEND (grep: ~113 lineas; sin tests ni migrations)

### L — correctas (91 lineas)
- `default_currency='DOP'` de MoneyField (49): loans/models.py (26: 104,312,361,399,405,411,417,582,587,592,599,619,627,635,643,694,701,707,713,813,819,825,831,865,926,931), models_collections.py:151, models_guarantors.py:56, cashbox/models.py:61,69,74,79,167, billing/models.py:253,260,267,274,397,403,416,423, tenants/models.py:183,532,540,599,615,815,851, users/models.py:63. (Efecto lateral: escrituras sin `_currency` quedan en DOP — ver hallazgos 1,3,4.)
- tenants/models.py:748-761 (`default_currency` default 'DOP', choices 'Dominican Peso (RD$)', `currency_symbol` default 'RD$'); tenants/currency.py:9 (SIMBOLOS_MONEDA); tenants/serializers.py:766 (`_stored('default_currency','DOP')`).
- Fallbacks: loans/views_policy.py:75, loans/serializers.py:335 (collateral create base 'DOP'), :368 (`getattr(tenant,'default_currency','DOP')`), :600 (`amount.currency if hasattr else 'DOP'`), :1038 (comentario); core/views.py:391-392,404-405 (config publico sin tenant).
- cashbox/models.py:221-231 (help_text de denominaciones de billetes/monedas RD$ 2000..1) y :253 (`__str__` DenominationCount) — denominaciones de caja son DOP.
- billing: constants.py:136 (tope FC resumen RD$250,000), services/ecf_provider.py:241,411 (`'moneda':'DOP'` e-CF).
- communications/whatsapp_templates.py:58,67,75,94 (ejemplos de plantilla enviados a Meta; no son datos reales).
- Seeds/demos: loans/management/commands/seed_demo_data.py:21,188,410,531,559,564,614; seed_caproinsa_customers_loans.py:80,151.

### T — texto con moneda hard-coded o tomada del tenant (~33 lineas)
| Archivo:linea | Texto | Moneda disponible en el sitio |
|---|---|---|
| loans/utils_whatsapp.py:71-74 `_format_currency` (usa `tenant.currency_symbol or 'RD$'`; llamado en :116,136,163,177) | Recordatorio de cuota, aviso vencida, recibo, prestamo aprobado | loan.principal_amount.currency / schedule.total_amount.currency / payment.amount.currency. Hoy usa el simbolo del TENANT; agregar parametro `moneda` (tasks.py:196,311 pasan `schedule.loan`; views.py:1642 recibo) |
| loans/utils_contracts.py:133 (`_money_str` default 'RD$'), :177-179 (clausula mora fija: `currency_symbol` del tenant + `amount_to_words_es(amount,'PESOS DOMINICANOS')`), :224 (`{{mora_porcentaje}}` fija), :279 (`currency_symbol = tenant...`), :324-340 (`{{loan_amount}}`, `{{monthly_payment}}`, `{{total_amount}}`, `{{monto_cuota}}`, `{{total_con_interes}}`), :425 (garantia) ; :84 `amount_to_words_es(currency_name='PESOS')` | Contrato/pagare | `loan.principal_amount.currency` (+ collateral.estimated_value.currency); la mora fija tiene su moneda en `policy_for(tenant, currency)` |
| loans/utils_pdf.py:45 (`_money_str symbol="RD$"`), :188,:241 | PDF contrato (cabecera: monto) | contract.loan.principal_amount.currency |
| loans/reports.py:441-447 PaymentReceiptReport._fmt_money ("RD$ X") | Recibo PDF /payments/{id}/receipt-pdf/ y -preview | self.payment.amount.currency |
| loans/reports.py:729-734 CustomerStatementReport._fmt_money; :1017-1020 resumen general (cartera activa, pagado, pendiente, mora = `+=` en Python de `loan.principal_amount.amount`, `outstanding_balance.amount` sobre TODOS los prestamos del cliente) | Estado de cuenta PDF /customers/{id}/statement-pdf/ y -preview | por loan; los 4 totales son A (mezclan monedas): un total por moneda |
| loans/reports.py:1068-1069 SimulationReport._money | Simulacion PDF /loans/calculate/pdf/ | `data` del input (agregar currency) |
| loans/reports.py:180-352 (LoanBalanceReport, numeros sin simbolo) | Reporte de balance /loans/{id}/balance_report/ | no hay literal; mostrar moneda del prestamo en cabecera |
| loans/views.py:900 | Error "La mora pendiente de la cuota N es RD$ X" (waive_late_fee) | `cuota.late_fee_amount.currency` (ya usado en :957) |
| loans/services/payment_allocation.py:59 (MontoExcedido), raise :218 | "El monto supera lo que se debe para saldar: RD$ X" (preview y create; el FE lo muestra tal cual `error`) | `amount.currency` / cuotas.moneda en `allocate()` |
| core/views.py:530 | Subtitulo de busqueda global de pagos "LN-.. - RD$ X" | payment.amount.currency.code |
| ai/tools.py:124,139,143,154 (resumen_cliente), :241-242 (analizar_riesgo_cliente), :285,290,301 (dashboard_resumen), :335 (clientes_en_mora), :347 (docstring `monto: ... en RD$`), :391,396-398 (calcular_prestamo), :438,440 (proyeccion_cobros); ai/agents.py:57,81 (system prompt "Usa RD$ para montos") | Salida de herramientas del agente | resumen/riesgo: `loan.principal_amount.currency`, `customer.monthly_income_currency`; dashboard_resumen, proyeccion_cobros, resumen_cliente totales son **A** (ver abajo); calcular_prestamo: tenant default |

### AGGREGATE en backend (ademas de los de arriba)
- ai/tools.py:135 (`Sum('principal_amount')` por cliente), :153 (`Sum('amount')`), :262-263 (cartera total = `Sum('principal_amount')` de activos — OJO: usa principal, no saldo), :272-273 (`Sum('total_amount')` vencido), :299 (`Sum('amount')` hoy), :425-440 (Python loop `total += _monto(s.total_amount)`, `by_day`).
- billing/reports_dgii.py:230-245 (sumas Python `Decimal`).
- cashbox: ver Caja.

---
## 3. Endpoints AGGREGATE que necesitan desglose por moneda (respuesta actual)

Todos suman la columna numerica sin mirar `*_currency`. Propuesta de forma: agregar `por_moneda: {DOP:{...}, USD:{...}}` (o lista) agrupando por la columna `_currency` correspondiente y no mezclar.

1. **GET /api/loans/dashboard/manager/** — loans/views_dashboard.py:ManagerDashboardView.get -> services/portfolio.py:
   - `cartera(hoy)` :208 -> `{bruta, prestamos, clientes, nuevos_clientes_mes}` (Sum('_saldo'); group por `principal_amount_currency`)
   - `antiguedad(hoy)` :233 -> `[{tramo,prestamos,saldo,pct}]` ; `par(hoy)` :253 -> `{"30"|"60"|"90":{pct,saldo,prestamos,clientes}}`; `por_tipo(hoy)` :361 -> `[{tipo,etiqueta,prestamos,saldo}]` (pct y PAR son relativos: calcular dentro de cada moneda)
   - `eficiencia(inicio,fin,hoy)` :274 -> `{exigible,cobrado,pct}`; `recaudado_vs_desembolsado` :299 -> `{recaudado,desembolsado,prestamos_nuevos,neto}` (neto resta cobrado-desembolsado: invalido entre monedas); `programado_vs_cobrado(hoy,12)` :316 -> `[{mes,programado,cobrado,pct,parcial}]` (alimenta BarChart)
   - `views_dashboard._solicitudes(hoy)` :107 -> `{cantidad,monto,mas_antigua_dias,filas:[{loan_id,numero,tipo,cliente,oficial,monto,espera}]}` (Sum('principal_amount'))
   - `collections_desk.cuotas_hoy` :386 -> `{total,cobrado,cuotas,cobradas,filas:[{loan_id,numero,cliente,monto,cobrada_a}]}`
   - `collections_desk.sin_gestion`/`conteo_promesas` (filas con `vencido`, sin moneda)
   FE: Gerencia.tsx, InicioMovil.tsx, comun.tsx, charts BarChart/HBars.
2. **GET /api/loans/dashboard/collections/** — views_dashboard.CollectionsDashboardView -> services/collections_desk.py:
   - `vencido(hoy)` :153 -> `{monto,cuotas,prestamos,prestamos_30}` (Sum('_p'))
   - `mora_por_tramo` :187 -> `[{tramo,cuotas,monto,pct}]`; `cola(hoy)` :317 -> `{total,en_juego,filas:[{...,vencido}]}` (Sum('_debe'))
   - `views_dashboard._alerta` :99 -> `{cantidad,vencido,filas}` (suma en Python)
   - eficiencia / eficiencia_financiera / cuotas_hoy (de portfolio)
   FE: Cobranza.tsx, comun.tsx, InicioMovil.tsx.
3. **GET /api/loans/overdue-board/** — views_overdue.OverdueBoardView.get -> services/overdue_board.py:resumen :174 (`Sum('outstanding_balance')`, `Sum('_vencido')`, `Sum('_mora')`, `Sum('_promesa_monto')`) -> `resumen:{saldo_en_riesgo,pct_cartera,vencido,cuotas_vencidas,mora,dias_promedio,promesas:{monto,prestamos,hoy}}`; filas `_fila()` :51 `{vencido,mora,promesa:{fecha,monto}}`. FE: loans/overdue/page.tsx, MoraMovil.tsx.
4. **GET /api/loans/stats/** — loans/views.py:LoanViewSet.stats :1092 (qs.aggregate con filter Q) -> `{total_count,active_count,active_balance,pending_count,pending_amount,pending_oldest_date,approved_count,paid_count,rejected_count,overdue_count,overdue_30_count,overdue_30_amount,disbursed_month_count,disbursed_month_amount,officers:[...]}` (4 montos string). FE: loans/page.tsx (KpiStrip).
5. **GET /api/loans/payments/stats/** — views.py:LoanPaymentViewSet.stats :1487 -> `{today,month,methods,reversed_month,by_status}` (ver forma arriba). FE: payments/page.tsx.
6. **GET /api/loans/statistics/** — views.py:LoanViewSet.statistics :1058 -> `{total_loans,active_loans,pending_loans,paid_loans,defaulted_loans,overdue_loans,total_disbursed,total_outstanding,total_collected}` (Sum, `or 0`). FE: collections/reports/page.tsx y cartera/page.tsx via loansAPI.getStatistics().
7. **GET /api/loans/dashboard_statistics/** — views.py:LoanViewSet.dashboard_statistics :1161 -> `{summary,financial:{total_disbursed,total_outstanding,total_collected,total_portfolio_amount,total_overdue_amount,overdue_percentage,collections_today/week/month},charts:{monthly_disbursements,monthly_collections,...},top_overdue_customers}` (float, TruncMonth Sum). Sin consumidor FE (endpoint huerfano); mismos problemas.
8. **GET /api/loans/customers/** (lista) — CustomerViewSet._annotate_list views.py:112-120 (`_total_balance`) + CustomerListSerializer.get_total_balance serializers.py:262 -> `total_balance` float por cliente. FE: customers/page.tsx, ClientesMovil.tsx. **GET /api/loans/customers/{id}/statistics/** views.py:210 `{total_loans,...,total_borrowed,total_outstanding}` (sin consumidor FE visible).
9. **Reportes con totales mezclados**: loans/reports.py:CustomerStatementReport.generate :1017-1020 (4 totales Python); cashbox/views.py:close_session :138-145 y session_summary :171-195, cashbox/models.py CashSession.total_inflows/outflows :112-129; billing/reports_dgii.py:230-245 (DOP por ley: debe filtrar pagos DOP o convertir).
10. **Texto agregado de IA**: ai/tools.py:dashboard_resumen :249, resumen_cliente :101, proyeccion_cobros :403.
11. **Sumas en JS del FE (sin endpoint)**: customers/[id]/resumen.ts:19 (+pagado), customers/[id]/page.tsx:274, collections/page.tsx:97-98, collections/reports/{page,cartera,cuotas,vencimientos,pagos,caja-banco,promesas}, schedules/overdue/page.tsx:141-142, collector/page.tsx:206,499, loans/overdue/page.tsx:47-49 (seleccion). Hasta que los endpoints traigan `currency` por fila (ver "NO exponen moneda") no se pueden agrupar.

## 4. Conteos
- Frontend (131 lineas): L ~34, O ~47, A ~34, I ~14 (calculadora incluida), T 0 (el texto de auditoria cuenta como O).
- Backend (~113 lineas): L ~91, T ~33 (de las cuales ~12 son sumas A en PDF/IA), O/I 0 (no hay literal de monto-de-objeto en servicios, pero SI: payments/create y cashbox escriben DOP implicito).
- Causas raiz FE: `money()` en customers/format.ts:31 (≈60 usos), `amount()+cabecera 'RD$'` en KpiStrip (`currency` string fijo en ~30 KPIs), `Prefixed prefix="RD$"`/`cf-prefix` (7 inputs), `formatCurrency` locales (≈17 archivos).
