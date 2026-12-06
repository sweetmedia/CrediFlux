/** Cálculos de cartera de la ficha del cliente, compartidos por escritorio y móvil. */
import { diasHasta } from '../format';
import type { CustomerLoan } from './tabs';

export const OPEN = ['active', 'defaulted'];

export interface ResumenCartera {
  abiertos: CustomerLoan[];
  exposicion: number;
  pagado: number;
  /** Préstamo abierto con la fecha de cuota más cercana. */
  proxima: CustomerLoan | undefined;
  /** Días hasta esa cuota (negativo si venció); 0 si no hay. */
  dias: number;
}

export function resumenCartera(loans: CustomerLoan[]): ResumenCartera {
  const abiertos = loans.filter((l) => OPEN.includes(l.status));
  const exposicion = abiertos.reduce((s, l) => s + Number(l.outstanding_balance || 0), 0);
  const pagado = loans.reduce((s, l) => s + Number(l.total_paid || 0), 0);
  const proxima = abiertos
    .filter((l) => l.next_payment_date)
    .sort((a, b) => String(a.next_payment_date).localeCompare(String(b.next_payment_date)))[0];
  const dias = proxima?.next_payment_date ? diasHasta(proxima.next_payment_date) : 0;
  return { abiertos, exposicion, pagado, proxima, dias };
}
