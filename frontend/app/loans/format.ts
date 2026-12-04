/** Etiquetas y formatos de la lista y el expediente del préstamo. */
import { LOAN_TYPES, METHODS } from './new/schema';

export { amount, diaMes, diasHasta, fecha, fechaCelda, iniciales, money, telRD } from '../customers/format';

export const LOAN_TYPE_LABEL: Record<string, string> = Object.fromEntries(LOAN_TYPES.map((t) => [t.value, t.label]));

/** Método de amortización; los valores heredados (fixed, variable) con su equivalente. */
export const METHOD_LABEL: Record<string, string> = {
  ...Object.fromEntries(METHODS.map((m) => [m.value, m.short])),
  fixed: 'Flat',
  variable: 'Saldo insoluto',
  variable_rd: 'Tasa por cuota',
};

export const METHOD_DESC: Record<string, string> = {
  flat: 'Flat · interés sobre el monto original',
  fixed: 'Flat · interés sobre el monto original',
  saldo_insoluto: 'Saldo insoluto · interés sobre lo que se debe',
  variable: 'Saldo insoluto · interés sobre lo que se debe',
  french: 'Francés · cuota fija',
  german: 'Alemán · capital fijo',
  variable_rd: 'Tasa directa por cuota',
};

export const FREQUENCY_LABEL: Record<string, string> = {
  daily: 'Diaria',
  weekly: 'Semanal',
  biweekly: 'Quincenal',
  monthly: 'Mensual',
  quarterly: 'Trimestral',
};

export const SCHEDULE_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Programada', cls: 'cf-badge cf-badge--pendiente' },
  partial: { label: 'Parcial', cls: 'cf-badge cf-badge--pendiente' },
  overdue: { label: 'Vencida', cls: 'cf-badge cf-badge--mora' },
  paid: { label: 'Pagada', cls: 'cf-badge cf-badge--activo' },
  written_off: { label: 'Castigada', cls: 'cf-badge cf-badge--vencido' },
};

interface ConEstado {
  status: string;
  in_arrears?: boolean;
  days_overdue?: number;
}

/** Badge de estado de un préstamo; la mora es la regla única del servidor (`in_arrears`). */
export function loanBadge(l: ConEstado, largo = false): { label: string; cls: string } {
  if (l.in_arrears) {
    const dias = l.days_overdue && l.days_overdue > 0 ? `Mora ${l.days_overdue}d` : 'En mora';
    return { label: largo && l.status === 'active' ? `Activo · ${dias.toLowerCase()}` : dias, cls: 'cf-badge--mora' };
  }
  switch (l.status) {
    case 'pending':
      return { label: 'Por aprobar', cls: 'cf-badge--pendiente' };
    case 'approved':
      return { label: largo ? 'Aprobado · por desembolsar' : 'Por desembolsar', cls: 'cf-badge--pendiente' };
    case 'active':
      return { label: largo ? 'Activo · al día' : 'Al día', cls: 'cf-badge--activo' };
    case 'paid':
      return { label: 'Liquidado', cls: 'cf-badge--liquidado' };
    case 'defaulted':
      return { label: 'En mora', cls: 'cf-badge--mora' };
    case 'written_off':
      return { label: 'Castigado', cls: 'cf-badge--vencido' };
    case 'rejected':
      return { label: 'Rechazado', cls: 'cf-badge--inactivo' };
    default:
      return { label: l.status, cls: 'cf-badge--inactivo' };
  }
}

/** «2.5%» (tasa mensual, sin ceros de más). */
export function tasa(rate: number | string | null | undefined): string {
  const n = Number(rate);
  if (rate === null || rate === undefined || Number.isNaN(n)) return '—';
  return `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

/** «en 5 días», «hoy», «vencida hace 3 días». */
export function cuandoVence(dias: number): string {
  if (dias === 0) return 'hoy';
  if (dias > 0) return `en ${dias} ${dias === 1 ? 'día' : 'días'}`;
  return `vencida hace ${-dias} ${dias === -1 ? 'día' : 'días'}`;
}
