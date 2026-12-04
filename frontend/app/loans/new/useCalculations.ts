/**
 * Cuotas de los 4 métodos desde POST /api/loans/calculate/ (la única fuente de cálculo).
 * Espera ~300 ms a que se deje de escribir y descarta respuestas viejas.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { loansAPI } from '@/lib/api/loans';
import { parseMoney } from '@/app/customers/new/schema';
import { MAX_PAYMENTS, METHODS, numberOfPayments, todayISO, type Frequency, type Method } from './schema';

export interface CalcRow {
  installment_number: number;
  payment: number;
  principal: number;
  interest: number;
  balance: number;
}

export interface CalcResult {
  payment_amount: number;
  total_interest: number;
  total_loan: number;
  schedule: CalcRow[];
}

export type CalcStatus = 'idle' | 'loading' | 'ok' | 'error';

export interface Calculations {
  status: CalcStatus;
  byMethod: Partial<Record<Method, CalcResult>>;
  /** Número de cuotas usado en el cálculo. */
  payments: number;
}

export type CalculationsState = Calculations & { retry: () => void };

interface Inputs {
  principal_amount: string;
  interest_rate: string;
  term_months: string;
  payment_frequency: Frequency;
  disbursement_date: string;
}

const n = (v: unknown) => {
  const x = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

function toResult(raw: Record<string, unknown>): CalcResult {
  const schedule = Array.isArray(raw.schedule) ? (raw.schedule as Record<string, unknown>[]) : [];
  return {
    payment_amount: n(raw.payment_amount),
    total_interest: n(raw.total_interest),
    total_loan: n(raw.total_loan),
    schedule: schedule.map((r) => ({
      installment_number: n(r.installment_number),
      payment: n(r.payment),
      principal: n(r.principal),
      interest: n(r.interest),
      balance: n(r.balance),
    })),
  };
}

export const DEBOUNCE_MS = 300;

export function useCalculations(input: Inputs): CalculationsState {
  const [state, setState] = useState<Calculations>({ status: 'idle', byMethod: {}, payments: 0 });
  const [intento, setIntento] = useState(0);
  const seq = useRef(0);

  const principal = parseMoney(input.principal_amount);
  const rate = input.interest_rate.trim() === '' ? NaN : Number(input.interest_rate);
  const term = Number(input.term_months);
  const payments = Number.isInteger(term) && term >= 1 ? numberOfPayments(term, input.payment_frequency) : 0;
  const valid =
    principal !== undefined && principal > 0 && Number.isFinite(rate) && rate >= 0 && rate <= 100 &&
    payments >= 1 && payments <= MAX_PAYMENTS;
  // Las fechas de la vista previa salen del primer pago (en el cliente): el desembolso
  // no cambia los montos, así que no dispara otro cálculo.
  const key = valid ? [principal, rate, payments, input.payment_frequency].join('|') : '';
  const start = /^\d{4}-\d{2}-\d{2}$/.test(input.disbursement_date) ? input.disbursement_date : todayISO();

  useEffect(() => {
    const mine = ++seq.current;
    if (!key) {
      setState({ status: 'idle', byMethod: {}, payments: 0 });
      return;
    }
    // Nada de montos viejos mientras llega el cálculo nuevo.
    setState({ status: 'loading', byMethod: {}, payments });
    const timer = window.setTimeout(() => {
      Promise.all(
        METHODS.map((m) =>
          loansAPI.calculateLoan({
            principal_amount: String(principal),
            interest_rate: String(rate),
            term: payments,
            payment_frequency: input.payment_frequency,
            amortization_method: m.value,
            start_date: start,
          }),
        ),
      ).then(
        (results) => {
          if (mine !== seq.current) return; // ya cambió algo: respuesta vieja
          const byMethod: Partial<Record<Method, CalcResult>> = {};
          METHODS.forEach((m, i) => {
            byMethod[m.value] = toResult(results[i] as Record<string, unknown>);
          });
          setState({ status: 'ok', byMethod, payments });
        },
        () => {
          if (mine !== seq.current) return;
          setState({ status: 'error', byMethod: {}, payments });
        },
      );
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // `key` resume todas las entradas del cálculo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, intento]);

  const retry = useCallback(() => setIntento((x) => x + 1), []);
  return { ...state, retry };
}
