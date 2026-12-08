import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { loansAPI, type PolicyImpactParams } from '@/lib/api/loans';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { MAX_PAYMENTS, numberOfPayments, type Frequency } from '@/app/loans/new/schema';
import type { Politica } from './useBorradorPolitica';

const DEBOUNCE_MS = 400;
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** Monto del ejemplo: 5,000 en monedas fuertes, 75,000 en pesos. */
const MONTO_EJEMPLO: Record<string, number> = { USD: 5000, EUR: 5000, GBP: 5000 };

function useDebounced<T>(valor: T, ms: number): T {
  const [v, setV] = useState(valor);
  useEffect(() => {
    const t = setTimeout(() => setV(valor), ms);
    return () => clearTimeout(t);
  }, [valor, ms]);
  return v;
}

const numero = (v: string): number | null => {
  if (v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** `{d} {mes}` de una fecha. */
const diaMes = (f: Date) => `${f.getDate()} ${MESES[f.getMonth()]}`;

/** Primer día de mora de una cuota que vence el 15 del mes próximo con esa gracia. */
function moraDesde(hoy: Date, gracia: number): { vence: string; desde: string } {
  const vence = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 15);
  return { vence: diaMes(vence), desde: diaMes(new Date(vence.getFullYear(), vence.getMonth(), 15 + gracia + 1)) };
}

/** `tope` bajó respecto de lo guardado (de «sin tope» a un número también cuenta). */
function bajo(nuevo: string, anterior: string): boolean {
  const n = numero(nuevo);
  if (n === null) return false;
  const a = numero(anterior);
  return a === null || n < a;
}

const plural = (n: number, uno: string, varios: string) => (n === 1 ? uno : varios);

interface Props {
  borrador: Politica;
  original: Politica;
  moneda: string;
}

export function RailTipico({ borrador, original, moneda }: Props) {
  const simbolo = `${simboloMoneda(moneda)} `;
  const dinero = (n: number, dec = 0) => formatMoney(n, simbolo, dec);

  const minimo = numero(borrador.min_loan_amount) ?? 0;
  const maximo = numero(borrador.max_loan_amount);
  let monto = MONTO_EJEMPLO[moneda] ?? 75000;
  if (monto < minimo) monto = minimo;
  if (maximo !== null && monto > maximo) monto = maximo;

  const plazo = numero(borrador.default_loan_term_months);
  const frecuencia = borrador.default_payment_frequency;
  const tasaTexto = borrador.default_interest_rate;
  const tasa = numero(tasaTexto);
  const cuotas = plazo === null ? null : Math.max(1, numberOfPayments(plazo, frecuencia as Frequency));
  const demasiadas = cuotas !== null && cuotas > MAX_PAYMENTS;
  const calculable = tasa !== null && cuotas !== null && !demasiadas && plazo !== null && plazo > 0 && monto > 0;

  const cuerpo = useMemo(() => ({ monto: String(monto), tasa: tasaTexto, cuotas, frecuencia }), [monto, tasaTexto, cuotas, frecuencia]);
  const pedido = useDebounced(cuerpo, DEBOUNCE_MS);
  const pedidoOk = calculable && pedido.cuotas !== null && numero(pedido.tasa) !== null;

  const cuota = useQuery({
    queryKey: ['policy-rail-cuota', pedido],
    queryFn: () =>
      loansAPI.calculateLoan({
        principal_amount: pedido.monto,
        interest_rate: pedido.tasa,
        term: pedido.cuotas as number,
        payment_frequency: pedido.frecuencia,
        amortization_method: 'french',
        start_date: new Date().toISOString().slice(0, 10),
      }),
    enabled: pedidoOk,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });

  // Impacto: sólo de los topes máximos que se bajaron; se pide sólo ese tope para que cada cuenta tenga un dueño.
  const topes = useMemo(() => {
    const p: PolicyImpactParams = { currency: moneda };
    let hay = false;
    if (bajo(borrador.max_interest_rate, original.max_interest_rate)) (p.max_interest_rate = borrador.max_interest_rate), (hay = true);
    if (bajo(borrador.max_loan_amount, original.max_loan_amount)) (p.max_loan_amount = borrador.max_loan_amount), (hay = true);
    if (bajo(borrador.max_loan_term_months, original.max_loan_term_months)) (p.max_loan_term_months = borrador.max_loan_term_months), (hay = true);
    return hay ? p : null;
  }, [moneda, borrador.max_interest_rate, borrador.max_loan_amount, borrador.max_loan_term_months, original.max_interest_rate, original.max_loan_amount, original.max_loan_term_months]);
  const topesPedidos = useDebounced(topes, DEBOUNCE_MS);

  const impacto = useQuery({
    queryKey: ['policy-rail-impacto', topesPedidos],
    queryFn: () => loansAPI.policyImpact(topesPedidos as PolicyImpactParams),
    enabled: topesPedidos !== null,
    staleTime: 60_000,
    retry: false,
  });

  const frases: string[] = [];
  if (topes && topesPedidos && impacto.data) {
    const { tasa: nTasa, monto: nMonto, plazo: nPlazo } = impacto.data;
    if (topes.max_interest_rate && topesPedidos.max_interest_rate && nTasa > 0) {
      frases.push(`Bajar la tasa máxima a ${topesPedidos.max_interest_rate}% no toca ${plural(nTasa, `el préstamo vivo que tiene más`, `los ${nTasa} préstamos vivos que tienen más`)}.`);
    }
    if (topes.max_loan_amount && topesPedidos.max_loan_amount && nMonto > 0) {
      const x = dinero(Number(topesPedidos.max_loan_amount));
      frases.push(`Bajar el monto máximo a ${x} no toca ${plural(nMonto, `el préstamo vivo que pasa`, `los ${nMonto} préstamos vivos que pasan`)} de ${x}.`);
    }
    if (topes.max_loan_term_months && topesPedidos.max_loan_term_months && nPlazo > 0) {
      const x = topesPedidos.max_loan_term_months;
      frases.push(`Bajar el plazo máximo a ${x} meses no toca ${plural(nPlazo, `el préstamo vivo que tiene`, `los ${nPlazo} préstamos vivos que tienen`)} más de ${x} meses.`);
    }
  }

  const umbral = numero(borrador.guarantor_required_above);
  const hayGarante = borrador.require_guarantor && (umbral === null || monto >= umbral);

  const gracia = numero(borrador.grace_period_days) ?? 0;
  const graciaAntes = numero(original.grace_period_days) ?? 0;
  const hoy = new Date();
  const ahora = moraDesde(hoy, gracia);
  const antes = moraDesde(hoy, graciaAntes);

  const pagoRaw = (cuota.data as { payment_amount?: string | number } | undefined)?.payment_amount;
  const pago = pagoRaw === undefined || pagoRaw === null ? null : Number(pagoRaw);

  const fila = 'flex justify-between gap-3 border-b border-forest-900/[0.06] py-2.5 text-[13px]';
  return (
    <div className="cf-card sticky top-20" style={{ padding: 22 }}>
      <div className="mb-4 font-mono text-[10px] uppercase tracking-widest text-sage-600">Así queda un préstamo típico</div>
      <div className="text-[13px] text-forest-900">
        {`${dinero(monto)} · ${plazo ?? '—'} meses · ${tasaTexto || '—'}% mensual`}
      </div>
      <div className="mt-4 border-t border-forest-900/[0.06]">
        <div className={fila}>
          <span className="text-sage-600">Cuota</span>
          <span className="font-mono text-forest-900" aria-live="polite">
            {pago !== null && Number.isFinite(pago) ? dinero(pago, 2) : '—'}
          </span>
        </div>
        {demasiadas ? <p className="py-2 text-[12px] text-sage-600">Más de {MAX_PAYMENTS} cuotas: la calculadora no lo admite.</p> : null}
        {cuota.isError && pedidoOk && !demasiadas ? <p role="alert" className="py-2 text-[12px] text-flame-600">No se pudo calcular la cuota.</p> : null}
        <div className={fila}>
          <span className="text-sage-600">Garante</span>
          <span className="text-forest-900">{hayGarante ? 'Hace falta' : 'No hace falta'}</span>
        </div>
        <div className={`${fila} ${gracia !== graciaAntes ? '' : 'border-b-0'}`}>
          <span className="text-sage-600">{`Si la cuota vence el ${ahora.vence}`}</span>
          <span className="font-mono text-forest-900">{`mora desde ${ahora.desde}`}</span>
        </div>
        {gracia !== graciaAntes ? (
          <div className="flex justify-between gap-3 py-2.5 text-[13px]">
            <span className="text-sage-600">Antes del cambio</span>
            <span className="font-mono text-sage-500">{`desde ${antes.desde}`}</span>
          </div>
        ) : null}
      </div>
      {impacto.isError && topesPedidos !== null ? (
        <p role="alert" className="mt-4 text-[12px] leading-relaxed text-flame-600">No se pudo calcular el impacto.</p>
      ) : null}
      {frases.map((f) => (
        <p key={f} className="mt-4 text-[12px] leading-relaxed text-sage-600">
          {f}
        </p>
      ))}
    </div>
  );
}
