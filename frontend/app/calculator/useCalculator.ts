/**
 * Calculadora: un POST /api/loans/calculate/ por método, en paralelo. Espera ~300 ms a que
 * se deje de escribir y descarta respuestas viejas (como el wizard de préstamo nuevo).
 *
 * Saldo insoluto y alemán son el mismo cálculo en el servidor (capital fijo, interés sobre
 * el balance), así que se comparan sólo los tres métodos que dan resultados distintos.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { loansAPI, type SimulationBody } from '@/lib/api/loans';
import { num, toResult, type CalcResult } from '@/app/loans/calc';
import { MAX_PAYMENTS, type Frequency } from '@/app/loans/new/schema';

export type CalcMethod = 'flat' | 'saldo_insoluto' | 'french';
export type FeesCondition = 'deducted' | 'financed';
export type CalculatorStatus = 'idle' | 'loading' | 'ok' | 'error';
export type MethodResult = CalcResult & { total_disbursed: number };

export const CALC_METHODS: { value: CalcMethod; label: string; title: string; hint: string; fixed: boolean }[] = [
  { value: 'flat', label: 'Flat', title: 'Flat · interés fijo', hint: 'Interés sobre el monto original; cuota igual siempre.', fixed: true },
  {
    value: 'saldo_insoluto',
    label: 'Saldo insoluto',
    title: 'Saldo insoluto',
    hint: 'Capital fijo, interés sobre el balance; la cuota baja. Es lo mismo que el método alemán. Estándar en financieras RD.',
    fixed: false,
  },
  { value: 'french', label: 'Francés', title: 'Francés · cuota fija', hint: 'Cuota total fija; al inicio más interés.', fixed: true },
];

export interface CalculatorInput {
  /** `undefined` o ≤ 0 = inválido. */
  principal: number | undefined;
  /** Tasa mensual en %. */
  rate: number | undefined;
  /** Número de cuotas (`term` en la API). */
  payments: number | undefined;
  frequency: Frequency;
  legalFees: number | undefined;
  feesCondition: FeesCondition;
  /** ISO `aaaa-mm-dd`; la primera cuota vence un periodo después. */
  startDate: string;
  /** Moneda de la simulación; sin ella el servidor usa la por defecto. */
  currency?: string;
}

export interface CalculatorState {
  status: CalculatorStatus;
  byMethod: Partial<Record<CalcMethod, MethodResult>>;
  retry: () => void;
}

export const DEBOUNCE_MS = 300;

export function isValidInput(i: CalculatorInput): boolean {
  return (
    i.principal !== undefined && i.principal > 0 &&
    i.rate !== undefined && Number.isFinite(i.rate) && i.rate >= 0 &&
    i.payments !== undefined && Number.isInteger(i.payments) && i.payments >= 1 && i.payments <= MAX_PAYMENTS &&
    i.legalFees !== undefined && i.legalFees >= 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(i.startDate)
  );
}

/** Cuerpo de POST /calculate/ (y de /calculate/pdf/) para un método. La entrada debe ser válida. */
export function calcBody(input: CalculatorInput, method: CalcMethod): SimulationBody {
  return {
    principal_amount: (input.principal as number).toFixed(2),
    interest_rate: String(input.rate),
    term: input.payments as number,
    payment_frequency: input.frequency,
    amortization_method: method,
    legal_fees: (input.legalFees as number).toFixed(2),
    legal_fees_condition: input.feesCondition,
    start_date: input.startDate,
    ...(input.currency ? { currency: input.currency } : {}),
  };
}

export function useCalculator(input: CalculatorInput): CalculatorState {
  const [state, setState] = useState<Omit<CalculatorState, 'retry'>>({ status: 'idle', byMethod: {} });
  const [intento, setIntento] = useState(0);
  const seq = useRef(0);

  const valid = isValidInput(input);
  const key = valid
    ? [input.principal, input.rate, input.payments, input.frequency, input.legalFees, input.feesCondition, input.startDate, input.currency].join('|')
    : '';

  useEffect(() => {
    const mine = ++seq.current;
    if (!key) {
      setState({ status: 'idle', byMethod: {} });
      return;
    }
    // Se conservan los montos anteriores mientras llega el cálculo nuevo; `status` avisa.
    setState((s) => ({ status: 'loading', byMethod: s.byMethod }));
    const timer = window.setTimeout(() => {
      Promise.all(
        CALC_METHODS.map((m) =>
          loansAPI.calculateLoan(calcBody(input, m.value)),
        ),
      ).then(
        (results) => {
          if (mine !== seq.current) return; // ya cambió algo: respuesta vieja
          const byMethod: Partial<Record<CalcMethod, MethodResult>> = {};
          CALC_METHODS.forEach((m, i) => {
            const raw = results[i] as Record<string, unknown>;
            byMethod[m.value] = { ...toResult(raw), total_disbursed: num(raw.total_disbursed) };
          });
          setState({ status: 'ok', byMethod });
        },
        () => {
          if (mine !== seq.current) return;
          setState({ status: 'error', byMethod: {} });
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
