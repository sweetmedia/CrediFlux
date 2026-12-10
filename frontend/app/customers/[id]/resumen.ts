/** Cálculos de cartera de la ficha del cliente, compartidos por escritorio y móvil. */
import { diasHasta } from '../format';
import { totalPorMoneda, formatMontos, type Montos } from '@/lib/utils/montos';
import { simboloMoneda } from '@/lib/utils/currency';
import { amount } from '../format';
import type { CustomerLoan } from './tabs';

export const OPEN = ['active', 'defaulted'];

export interface ResumenCartera {
  abiertos: CustomerLoan[];
  /** Por moneda: nunca se suman monedas distintas. */
  exposicion: Montos;
  pagado: Montos;
  /** Préstamo abierto con la fecha de cuota más cercana. */
  proxima: CustomerLoan | undefined;
  /** Días hasta esa cuota (negativo si venció); 0 si no hay. */
  dias: number;
}

/** Para un KPI: con una sola moneda, símbolo aparte y cifra; con varias, «RD$ 1,000 · US$ 50». */
export function kpiMontos(m: Montos, defecto: string): { currency?: string; value: string } {
  const con = Object.keys(m).filter((c) => Number(m[c]) !== 0);
  if (con.length <= 1) {
    const c = con[0] ?? defecto;
    return { currency: simboloMoneda(c), value: amount(m[c] ?? 0) };
  }
  return { value: formatMontos(m, defecto) };
}

export function resumenCartera(loans: CustomerLoan[]): ResumenCartera {
  const abiertos = loans.filter((l) => OPEN.includes(l.status));
  const exposicion = totalPorMoneda(abiertos, (l) => l.currency, (l) => l.outstanding_balance);
  const pagado = totalPorMoneda(loans, (l) => l.currency, (l) => l.total_paid);
  const proxima = abiertos
    .filter((l) => l.next_payment_date)
    .sort((a, b) => String(a.next_payment_date).localeCompare(String(b.next_payment_date)))[0];
  const dias = proxima?.next_payment_date ? diasHasta(proxima.next_payment_date) : 0;
  return { abiertos, exposicion, pagado, proxima, dias };
}
