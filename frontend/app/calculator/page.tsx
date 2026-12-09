import { useEffect, useMemo, useState } from 'react';
import { Download, FilePlus, MessageCircle } from 'lucide-react';
import { toast } from 'sonner';
import type { ColumnDef } from '@tanstack/react-table';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { tenantsAPI } from '@/lib/api/tenants';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { BarChart } from '@/components/cf/charts/BarChart';
import { DataTable } from '@/components/ui/data-table';
import Link from '@/lib/navigation/link';
import { loansAPI } from '@/lib/api/loans';
import { fechaTabla, parseMoney } from '@/app/customers/new/schema';
import { FREQUENCIES, MAX_PAYMENTS, monedasAdmitidas, todayISO, type Frequency, type LoanPolicy } from '@/app/loans/new/schema';
import type { CalcRow } from '@/app/loans/calc';
import {
  CALC_METHODS,
  calcBody,
  useCalculator,
  type CalculatorInput,
  type CalcMethod,
  type FeesCondition,
  type MethodResult,
} from './useCalculator';

const dinero = (v: number) => formatMoney(v, '');
/** Monto con el símbolo de la moneda de la simulación («RD$ 1,234.00»). */
const conSimbolo = (simbolo: string) => (v: number) => formatMoney(v, `${simbolo} `);
const etiqueta = (m: CalcMethod) => CALC_METHODS.find((x) => x.value === m)?.label ?? m;

const CUOTAS_POR_FRECUENCIA: Record<Frequency, string> = {
  daily: 'diarias',
  weekly: 'semanales',
  biweekly: 'quincenales',
  monthly: 'mensuales',
};

/** Texto de la simulación para WhatsApp. */
function textoWhatsApp(input: CalculatorInput, metodo: CalcMethod, r: MethodResult, rd: (v: number) => string): string {
  const info = CALC_METHODS.find((m) => m.value === metodo)!;
  const n = r.schedule.length;
  const primera = r.schedule[0]?.payment ?? 0;
  const ultima = r.schedule[n - 1]?.payment ?? 0;
  return [
    'Simulación de préstamo',
    `Monto: ${rd(input.principal as number)}`,
    `Tasa: ${input.rate} % mensual`,
    `Cuotas: ${n} ${CUOTAS_POR_FRECUENCIA[input.frequency]}`,
    `Método: ${info.label}`,
    info.fixed ? `Cuota: ${rd(primera)}` : `Primera cuota: ${rd(primera)} (baja hasta ${rd(ultima)})`,
    `Total a pagar: ${rd(r.total_loan)}`,
    '',
    'Simulación: no es una oferta ni un contrato.',
  ].join('\n');
}

/** `/loans/new` con los parámetros que lee `prefillFromParams`. Los gastos legales no van:
 *  el borrador del préstamo no tiene esos campos. La moneda sólo si no es la por defecto. */
function enlaceCrearPrestamo(input: CalculatorInput, metodo: CalcMethod): string {
  const q = new URLSearchParams({
    principal: (input.principal as number).toFixed(2),
    rate: String(input.rate),
    term: String(input.payments),
    frequency: input.frequency,
    method: metodo,
    start_date: input.startDate,
  });
  if (input.currency) q.set('currency', input.currency);
  return `/loans/new?${q.toString()}`;
}

interface Comparacion {
  method: CalcMethod;
  first: number;
  last: number;
  interest: number;
}

const COLUMNAS_METODOS = (elegir: (m: CalcMethod) => void): ColumnDef<Comparacion, any>[] => [
  {
    id: 'metodo',
    header: 'Método',
    accessorFn: (r) => etiqueta(r.method),
    cell: ({ row }) => (
      <button type="button" className="calc-pick" onClick={() => elegir(row.original.method)}>
        {etiqueta(row.original.method)}
      </button>
    ),
  },
  { id: 'primera', header: '1ra cuota', accessorKey: 'first', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{dinero(getValue())}</span> },
  { id: 'ultima', header: 'Última', accessorKey: 'last', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{dinero(getValue())}</span> },
  { id: 'interes', header: 'Interés', accessorKey: 'interest', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-amount">{dinero(getValue())}</span> },
];

const columnasAmortizacion = (simbolo: string): ColumnDef<CalcRow, any>[] => [
  { id: 'n', header: '#', accessorKey: 'installment_number', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{getValue()}</span> },
  { id: 'fecha', header: 'Fecha', accessorKey: 'due_date', meta: { type: 'date' }, cell: ({ getValue }) => <span className="cf-mono">{getValue() ? fechaTabla(getValue()) : '—'}</span> },
  { id: 'cuota', header: `Cuota ${simbolo}`, accessorKey: 'payment', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-amount">{dinero(getValue())}</span> },
  { id: 'capital', header: 'Capital', accessorKey: 'principal', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{dinero(getValue())}</span> },
  { id: 'interes', header: 'Interés', accessorKey: 'interest', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{dinero(getValue())}</span> },
  { id: 'balance', header: `Balance ${simbolo}`, accessorKey: 'balance', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{dinero(getValue())}</span> },
];

/** Paso «redondo» del eje: 1, 2, 5 × 10^k (2 → 2, 7 → 10, 100 → 100). */
function redondo(x: number): number {
  const pot = 10 ** Math.floor(Math.log10(x));
  return [1, 2, 5, 10].map((m) => m * pot).find((p) => p >= x) ?? 10 * pot;
}

/** «100000» → «100,000.00» al salir del campo. */
const formatear = (raw: string) => {
  const v = parseMoney(raw);
  return v === undefined ? raw : dinero(v);
};

function kpis(r: MethodResult | undefined, fixed: boolean, fees: number, financed: boolean, simbolo: string): KpiItem[] {
  const rd = conSimbolo(simbolo);
  const vacio = '—';
  const n = r?.schedule.length ?? 0;
  const first = r?.schedule[0]?.payment ?? 0;
  const last = r?.schedule[n - 1]?.payment ?? 0;
  const capital = r ? r.total_loan - r.total_interest : 0;
  const gastos = fees > 0 ? rd(fees) : null;
  return [
    {
      label: fixed ? 'Cuota' : 'Primera cuota',
      currency: simbolo,
      value: r ? dinero(first) : vacio,
      hint: r ? (fixed ? `${n} cuotas iguales` : <>baja hasta <span className="cf-mono">{rd(last)}</span></>) : undefined,
    },
    {
      label: 'Total a pagar',
      currency: simbolo,
      value: r ? dinero(r.total_loan) : vacio,
      hint: r ? (financed && gastos ? `incluye ${gastos} de gastos` : `${n} cuotas`) : undefined,
    },
    {
      label: 'Total interés',
      currency: simbolo,
      value: r ? dinero(r.total_interest) : vacio,
      hint: r && capital > 0 ? `${((r.total_interest / capital) * 100).toFixed(1)} % del capital` : undefined,
    },
    {
      label: 'Desembolso neto',
      currency: simbolo,
      value: r ? dinero(r.total_disbursed) : vacio,
      hint: r ? (!gastos ? 'sin gastos legales' : financed ? 'gastos financiados' : `menos ${gastos} de gastos`) : undefined,
    },
  ];
}

export default function CalculatorPage() {
  const { user } = useAuth();
  const can = useCan();
  const { config } = useConfig();
  const permitido = !!user && can('loans.calculator');

  // Monedas en que presta la financiera (la misma política que lee el préstamo nuevo).
  const [politica, setPolitica] = useState<LoanPolicy | null>(null);
  useEffect(() => {
    if (!permitido) return;
    let vivo = true;
    tenantsAPI.getSettings().then(
      (t) => { if (vivo) setPolitica(t as LoanPolicy); },
      () => {},
    );
    return () => { vivo = false; };
  }, [permitido]);
  const porDefecto = politica?.default_currency || config.currency || 'DOP';
  const monedas = monedasAdmitidas(politica ? { ...politica, default_currency: porDefecto } : { default_currency: porDefecto });
  const [monedaElegida, setMonedaElegida] = useState<string | null>(null);
  const moneda = monedaElegida && monedas.includes(monedaElegida) ? monedaElegida : porDefecto;
  const simbolo = simboloMoneda(moneda);
  const rd = conSimbolo(simbolo);
  const columnasAmort = useMemo(() => columnasAmortizacion(simbolo), [simbolo]);

  const [monto, setMonto] = useState('100,000.00');
  const [tasa, setTasa] = useState('3.5');
  const [cuotas, setCuotas] = useState('12');
  const [frecuencia, setFrecuencia] = useState<Frequency>('monthly');
  const [metodo, setMetodo] = useState<CalcMethod>('saldo_insoluto');
  const [gastos, setGastos] = useState('3,000.00');
  const [condicion, setCondicion] = useState<FeesCondition>('deducted');
  const [inicio, setInicio] = useState(() => todayISO());

  const principal = parseMoney(monto);
  const rate = tasa.trim() === '' || !/^\d+(\.\d+)?$/.test(tasa.trim()) ? undefined : Number(tasa);
  const payments = /^\d+$/.test(cuotas.trim()) ? Number(cuotas) : undefined;
  // «-500»: número válido con signo menos (parseMoney no acepta el signo).
  const gastosNegativos = /^-/.test(gastos.trim()) && (parseMoney(gastos.trim().slice(1)) ?? 0) > 0;
  const legalFees = gastos.trim() === '' ? 0 : parseMoney(gastos);
  // El servidor guarda la tasa con 7 dígitos y 4 decimales: menor que 1000.
  const tasaFuera = rate !== undefined && (rate >= 1000 || (tasa.trim().split('.')[1] ?? '').length > 4);

  const errores = {
    monto: principal === undefined || principal <= 0 ? 'Escribe un monto mayor que cero.' : null,
    tasa:
      rate === undefined
        ? 'Escribe la tasa mensual.'
        : tasaFuera
          ? 'Usa una tasa menor que 1000 con hasta 4 decimales.'
          : null,
    cuotas: payments === undefined || payments < 1 || payments > MAX_PAYMENTS ? `Entre 1 y ${MAX_PAYMENTS} cuotas.` : null,
    gastos: gastosNegativos
      ? 'Los gastos no pueden ser negativos.'
      : legalFees === undefined
        ? 'Escribe los gastos en números, o déjalos vacíos.'
        : condicion === 'deducted' && principal !== undefined && principal > 0 && legalFees >= principal
          ? 'Los gastos deducidos no pueden ser iguales o mayores que el monto.'
          : null,
    inicio: /^\d{4}-\d{2}-\d{2}$/.test(inicio) ? null : 'Elige la fecha de inicio.',
  };
  const hayError = Object.values(errores).some(Boolean);

  const entrada: CalculatorInput = {
    principal,
    rate,
    payments,
    frequency: frecuencia,
    legalFees,
    feesCondition: condicion,
    startDate: inicio,
    // Sólo viaja si se eligió otra distinta de la por defecto: el servidor ya la usa sin ella.
    currency: moneda !== porDefecto ? moneda : undefined,
  };
  // Sin permiso o con algún error no se llama al servidor: el cálculo queda inválido.
  const calc = useCalculator({ ...entrada, principal: permitido && !hayError ? principal : undefined });
  const [descargando, setDescargando] = useState(false);

  const info = CALC_METHODS.find((m) => m.value === metodo)!;
  const elegido = calc.byMethod[metodo];
  const financiado = condicion === 'financed';

  const comparacion = useMemo<Comparacion[]>(
    () =>
      CALC_METHODS.flatMap((m) => {
        const r = calc.byMethod[m.value];
        if (!r || r.schedule.length === 0) return [];
        return [{ method: m.value, first: r.schedule[0].payment, last: r.schedule[r.schedule.length - 1].payment, interest: r.total_interest }];
      }),
    [calc.byMethod],
  );
  const columnasMetodos = useMemo(() => COLUMNAS_METODOS(setMetodo), []);

  const datosGrafico = useMemo(
    () => (elegido?.schedule ?? []).map((f) => ({ n: String(f.installment_number), capital: f.principal, interes: f.interest })),
    [elegido],
  );
  const n = elegido?.schedule.length ?? 0;
  // Con muchas cuotas el eje rotula ~6 marcas redondas (la tabla de datos tiene todas).
  const paso = n <= 12 ? 1 : redondo(Math.ceil(n / 6));
  const ejeX = (v: string) => {
    const k = Number(v);
    return k === 1 || k % paso === 0 ? v : '';
  };

  if (!user) {
    return (
      <main className="cf-root cf-screen calc-page min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <p className="cf-hint" role="status">Cargando…</p>
      </main>
    );
  }

  if (!permitido) {
    return (
      <main className="cf-root cf-screen calc-page min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          <PageHeader eyebrow="Herramienta — simulación, no crea nada" title="Calculadora" />
          <p className="calc-note">No tienes permiso para usar la calculadora. Pídele el permiso «Calculadora» a un administrador.</p>
        </div>
      </main>
    );
  }

  const ocupado = calc.status === 'loading';
  // PDF y crear préstamo sólo usan los datos (el servidor calcula); WhatsApp usa el cálculo
  // mostrado, así que espera a que termine de recalcular.
  const listo = !hayError && !ocupado && calc.status === 'ok' && !!elegido;

  const descargarPdf = async () => {
    setDescargando(true);
    try {
      await loansAPI.downloadSimulationPdf(
        calcBody(entrada, metodo),
        `simulacion-${(principal as number).toFixed(2)}-${inicio}.pdf`,
      );
    } catch {
      toast.error('No se pudo descargar el PDF. Inténtalo de nuevo.');
    } finally {
      setDescargando(false);
    }
  };

  const enviarWhatsApp = () => {
    if (!elegido) return;
    window.open(`https://wa.me/?text=${encodeURIComponent(textoWhatsApp(entrada, metodo, elegido, rd))}`, '_blank', 'noopener,noreferrer');
  };

  return (
    <main className="cf-root cf-screen calc-page min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow="Herramienta — simulación, no crea nada"
          title="Calculadora"
          subtitle="Simula un préstamo y compara métodos antes de ofrecerlo. Se calcula igual que al crear el préstamo."
          actions={
            <>
              <button
                type="button"
                className="cf-btn cf-btn--secondary"
                onClick={() => void descargarPdf()}
                disabled={hayError || descargando}
              >
                <Download aria-hidden="true" />
                {descargando ? 'Descargando…' : 'Descargar PDF'}
              </button>
              <button type="button" className="cf-btn cf-btn--secondary" onClick={enviarWhatsApp} disabled={!listo}>
                <MessageCircle aria-hidden="true" />
                Enviar por WhatsApp
              </button>
              {can('loans.create') && !hayError ? (
                <Link href={enlaceCrearPrestamo(entrada, metodo)} className="cf-btn cf-btn--primary">
                  <FilePlus aria-hidden="true" />
                  Crear préstamo con estos términos
                </Link>
              ) : null}
            </>
          }
        />

        <div className="calc-layout">
          <form className="calc-inputs" aria-label="Datos del préstamo" onSubmit={(e) => e.preventDefault()} noValidate>
            {monedas.length > 1 ? (
              <div className="cf-field">
                <label className="cf-label" htmlFor="calc-moneda">Moneda</label>
                <select
                  id="calc-moneda"
                  className="cf-select-line"
                  value={moneda}
                  onChange={(e) => setMonedaElegida(e.target.value)}
                >
                  {monedas.map((c) => (
                    <option key={c} value={c}>{`${simboloMoneda(c)} · ${c}`}</option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="cf-field">
              <label className="cf-label" htmlFor="calc-monto">Monto del préstamo</label>
              <div className="cf-input-group">
                <span className="cf-prefix" aria-hidden="true">{simbolo}</span>
                <input
                  id="calc-monto"
                  className="cf-input cf-input--large"
                  inputMode="decimal"
                  autoComplete="off"
                  value={monto}
                  onChange={(e) => setMonto(e.target.value)}
                  onBlur={() => setMonto(formatear(monto))}
                  aria-invalid={errores.monto ? true : undefined}
                  aria-describedby={errores.monto ? 'calc-monto-error' : undefined}
                />
              </div>
              {errores.monto ? <p className="cf-error" id="calc-monto-error">{errores.monto}</p> : null}
            </div>

            <div className="calc-pair">
              <div className="cf-field">
                <label className="cf-label" htmlFor="calc-tasa">Tasa mensual</label>
                <div className="cf-input-group">
                  <input
                    id="calc-tasa"
                    className="cf-input cf-input--mono"
                    inputMode="decimal"
                    autoComplete="off"
                    value={tasa}
                    onChange={(e) => setTasa(e.target.value)}
                    aria-invalid={errores.tasa ? true : undefined}
                    aria-describedby={errores.tasa ? 'calc-tasa-error' : undefined}
                  />
                  <span className="cf-prefix" aria-hidden="true">%</span>
                </div>
                {errores.tasa ? <p className="cf-error" id="calc-tasa-error">{errores.tasa}</p> : null}
              </div>
              <div className="cf-field">
                <label className="cf-label" htmlFor="calc-cuotas">Cuotas</label>
                <input
                  id="calc-cuotas"
                  className="cf-input cf-input--mono"
                  inputMode="numeric"
                  autoComplete="off"
                  value={cuotas}
                  onChange={(e) => setCuotas(e.target.value)}
                  aria-invalid={errores.cuotas ? true : undefined}
                  aria-describedby={errores.cuotas ? 'calc-cuotas-error' : undefined}
                />
                {errores.cuotas ? <p className="cf-error" id="calc-cuotas-error">{errores.cuotas}</p> : null}
              </div>
            </div>

            <fieldset className="cf-field calc-fieldset">
              <legend className="cf-label">Frecuencia</legend>
              <div className="cf-tabs calc-freq">
                {FREQUENCIES.map((f) => (
                  <label key={f.value} className={`cf-tab${frecuencia === f.value ? ' active' : ''}`}>
                    <input
                      type="radio"
                      name="calc-frecuencia"
                      value={f.value}
                      checked={frecuencia === f.value}
                      onChange={() => setFrecuencia(f.value)}
                    />
                    {f.label}
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="cf-field">
              <label className="cf-label" htmlFor="calc-metodo">Método</label>
              <select
                id="calc-metodo"
                className="cf-select-line"
                value={metodo}
                onChange={(e) => setMetodo(e.target.value as CalcMethod)}
                aria-describedby="calc-metodo-hint"
              >
                {CALC_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>{m.title}</option>
                ))}
              </select>
              <p className="cf-hint" id="calc-metodo-hint">{info.hint}</p>
            </div>

            <div className="calc-pair">
              <div className="cf-field">
                <label className="cf-label" htmlFor="calc-gastos">Gastos legales</label>
                <div className="cf-input-group">
                  <span className="cf-prefix" aria-hidden="true">{simbolo}</span>
                  <input
                    id="calc-gastos"
                    className="cf-input cf-input--mono"
                    inputMode="decimal"
                    autoComplete="off"
                    value={gastos}
                    onChange={(e) => setGastos(e.target.value)}
                    onBlur={() => setGastos(formatear(gastos))}
                    aria-invalid={errores.gastos ? true : undefined}
                    aria-describedby={errores.gastos ? 'calc-gastos-error' : undefined}
                  />
                </div>
                {errores.gastos ? <p className="cf-error" id="calc-gastos-error">{errores.gastos}</p> : null}
              </div>
              <div className="cf-field">
                <label className="cf-label" htmlFor="calc-condicion">Gastos</label>
                <select
                  id="calc-condicion"
                  className="cf-select-line"
                  value={condicion}
                  onChange={(e) => setCondicion(e.target.value as FeesCondition)}
                >
                  <option value="deducted">Deducidos</option>
                  <option value="financed">Financiados</option>
                </select>
              </div>
            </div>

            <div className="cf-field">
              <label className="cf-label" htmlFor="calc-inicio">Fecha de inicio</label>
              <input
                id="calc-inicio"
                type="date"
                className="cf-input cf-input--mono"
                value={inicio}
                onChange={(e) => setInicio(e.target.value)}
                aria-invalid={errores.inicio ? true : undefined}
                aria-describedby={errores.inicio ? 'calc-inicio-error' : 'calc-inicio-hint'}
              />
              {errores.inicio ? (
                <p className="cf-error" id="calc-inicio-error">{errores.inicio}</p>
              ) : (
                <p className="cf-hint" id="calc-inicio-hint">La primera cuota vence un periodo después.</p>
              )}
            </div>
          </form>

          <section className="calc-results" aria-label="Resultado" aria-busy={ocupado || undefined}>
            <div className="calc-status" role="status">
              {hayError
                ? 'Corrige los datos marcados para ver el cálculo.'
                : ocupado
                  ? 'Calculando…'
                  : ''}
            </div>
            {calc.status === 'error' ? (
              <div className="calc-error" role="alert">
                <span>No se pudo calcular. Revisa tu conexión e inténtalo de nuevo.</span>
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={calc.retry}>
                  Reintentar
                </button>
              </div>
            ) : null}

            <div className={ocupado ? 'calc-stale' : undefined}>
              <KpiStrip className="db-kpis calc-kpis" items={kpis(hayError ? undefined : elegido, info.fixed, legalFees ?? 0, financiado, simbolo)} />

              {!hayError && elegido ? (
                <>
                  <div className="calc-grid">
                    <div className="min-w-0">
                      <h2 className="cf-eyebrow calc-title" id="calc-metodos">Mismo préstamo, tres métodos</h2>
                      <div className="cf-table-scroll">
                        <DataTable
                          columns={columnasMetodos}
                          data={comparacion}
                          className="cf-table--dense calc-cmp"
                          initialSort={{ id: 'interes', desc: false }}
                          labelledBy="calc-metodos"
                          rowProps={(r) => ({
                            'aria-selected': r.method === metodo,
                            onClick: () => setMetodo(r.method),
                          })}
                        />
                      </div>
                      <p className="calc-note">
                        Toca una fila para usar ese método. El alemán no aparece aparte: da lo mismo que saldo insoluto.
                      </p>
                    </div>
                    <div className={n > 60 ? 'min-w-0 calc-dense' : 'min-w-0'}>
                      <h2 className="cf-eyebrow calc-title">Composición de cada cuota</h2>
                      <BarChart
                        stacked
                        series={[
                          { key: 'capital', label: 'Capital', tone: 'forest' },
                          { key: 'interes', label: 'Interés', tone: 'sage' },
                        ]}
                        data={datosGrafico}
                        xKey="n"
                        xHeader="Cuota"
                        xFormat={ejeX}
                        xTitle={(v) => `Cuota ${v}`}
                        format={rd}
                        ariaLabel={`Capital e interés de cada una de las ${n} cuotas con el método ${info.label}`}
                      />
                    </div>
                  </div>

                  <div className="calc-amort">
                    <div className="calc-amort__head">
                      <h2 className="cf-eyebrow calc-title" id="calc-amortizacion">Tabla de amortización</h2>
                      <span className="calc-meta">
                        {n} cuotas · {info.label} · {rate} % mensual
                      </span>
                    </div>
                    <div className="cf-table-scroll">
                      <DataTable
                        columns={columnasAmort}
                        data={elegido.schedule}
                        className="cf-table--dense"
                        initialSort={{ id: 'n', desc: false }}
                        labelledBy="calc-amortizacion"
                        footer={
                          <tr className="cf-table__totals">
                            <td colSpan={2} className="font-medium">Totales</td>
                            <td className="cf-num"><span className="cf-amount">{dinero(elegido.total_loan)}</span></td>
                            <td className="cf-num"><span className="cf-amount">{dinero(elegido.total_loan - elegido.total_interest)}</span></td>
                            <td className="cf-num"><span className="cf-amount">{dinero(elegido.total_interest)}</span></td>
                            <td />
                          </tr>
                        }
                      />
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </section>
        </div>

        <div className="calc-foot">
          <span>Simulación · no se guarda</span>
        </div>
      </div>
    </main>
  );
}
