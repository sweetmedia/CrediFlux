/**
 * Vista previa del reparto desde POST /api/loans/payments/preview/ (la misma regla que
 * aplicará el alta). Espera ~300 ms a que se deje de escribir y descarta respuestas viejas,
 * igual que `app/loans/new/useCalculations.ts`.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { paymentsAPI, type PaymentPreview } from '@/lib/api/loans';
import { parseMoney } from '@/app/customers/new/schema';

export const DEBOUNCE_MS = 300;

export interface PreviewState {
  /** Última vista previa del préstamo elegido (se conserva mientras llega la siguiente). */
  data: PaymentPreview | null;
  loading: boolean;
  /** Fallo al pedir la vista previa (red o servidor); el `error` del reparto va en `data.error`. */
  error: string | null;
  retry: () => void;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export function usePreview(loanId: string | null, amount: string, paymentDate?: string): PreviewState {
  const [state, setState] = useState<{ loan: string | null; data: PaymentPreview | null; loading: boolean; error: string | null }>({
    loan: null,
    data: null,
    loading: false,
    error: null,
  });
  const [intento, setIntento] = useState(0);
  const seq = useRef(0);

  const n = parseMoney(amount);
  const monto = n !== undefined && n > 0 ? n.toFixed(2) : null;
  const fecha = paymentDate && FECHA.test(paymentDate) ? paymentDate : null;

  useEffect(() => {
    const mine = ++seq.current;
    if (!loanId) {
      setState({ loan: null, data: null, loading: false, error: null });
      return;
    }
    // Otro préstamo: nada de la vista previa del anterior.
    setState((s) => ({ loan: loanId, data: s.loan === loanId ? s.data : null, loading: true, error: null }));
    const timer = window.setTimeout(() => {
      paymentsAPI.preview({ loan: loanId, amount: monto, payment_date: fecha }).then(
        (data) => {
          if (mine !== seq.current) return; // ya cambió algo: respuesta vieja
          setState({ loan: loanId, data, loading: false, error: null });
        },
        (err: unknown) => {
          if (mine !== seq.current) return;
          // Una fecha rechazada (p. ej. futura) dice por qué; lo demás, el texto genérico.
          const fechaError = (err as { response?: { data?: { payment_date?: unknown } } })?.response?.data?.payment_date;
          const motivo = Array.isArray(fechaError) && typeof fechaError[0] === 'string' ? fechaError[0] : null;
          setState((s) => ({ ...s, loading: false, error: motivo ?? 'No se pudo calcular cómo se aplica el pago.' }));
        },
      );
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [loanId, monto, fecha, intento]);

  const retry = useCallback(() => setIntento((x) => x + 1), []);
  return { data: state.loan === loanId ? state.data : null, loading: state.loading, error: state.error, retry };
}
