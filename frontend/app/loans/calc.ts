/**
 * Resultado de POST /api/loans/calculate/ en números, compartido por el wizard
 * (`loans/new/useCalculations.ts`) y la calculadora (`calculator/useCalculator.ts`).
 */

export interface CalcRow {
  installment_number: number;
  /** Vencimiento ISO (`2026-01-05`) tal como lo calcula el servidor. */
  due_date: string;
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

/** La API manda los montos como string («12345.00»); lo que no es número cuenta como 0. */
export const num = (v: unknown): number => {
  const x = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};

export function toResult(raw: Record<string, unknown>): CalcResult {
  const schedule = Array.isArray(raw.schedule) ? (raw.schedule as Record<string, unknown>[]) : [];
  return {
    payment_amount: num(raw.payment_amount),
    total_interest: num(raw.total_interest),
    total_loan: num(raw.total_loan),
    schedule: schedule.map((r) => ({
      installment_number: num(r.installment_number),
      due_date: typeof r.due_date === 'string' ? r.due_date : '',
      payment: num(r.payment),
      principal: num(r.principal),
      interest: num(r.interest),
      balance: num(r.balance),
    })),
  };
}
