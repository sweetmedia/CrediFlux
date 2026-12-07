/**
 * Lectura del plan de pagos de una venta: etiquetas y atrasos. Las fechas son «AAAA-MM-DD»
 * y se comparan como texto; los días se cuentan en UTC para que la zona horaria no mueva el resultado.
 */
import type { PlanItem } from '@/types/constructora';
import { fromCents, toCents } from './money';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** «nov 2025» de «2025-11-15». */
function monthYear(iso: string): string {
  const [year, month] = iso.split('-');
  return `${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/**
 * Nombre de un ítem del plan: «Cuota 6 / 40», «Separación», «Firma», «Pago extra · nov 2025»,
 * «Saldo a la entrega». `items` (todo el plan) es obligatorio: el número de la cuota sale de
 * contar las cuotas por `order`, porque el `order` del servidor cuenta también separación,
 * firma y pagos extra (en la venta canónica la cuota 6 tiene `order` 9).
 */
export function itemLabel(item: PlanItem, totalCuotas: number, items: PlanItem[]): string {
  switch (item.kind) {
    case 'separacion':
      return 'Separación';
    case 'firma':
      return 'Firma';
    case 'adicional':
      return `Pago extra · ${monthYear(item.due_date)}`;
    case 'entrega':
      return 'Saldo a la entrega';
    default: {
      const cuotas = items.filter((i) => i.kind === 'cuota').sort((a, b) => a.order - b.order);
      const byId = cuotas.findIndex((i) => i.id === item.id);
      const position = byId >= 0 ? byId : cuotas.findIndex((i) => i.order === item.order);
      return `Cuota ${position + 1} / ${totalCuotas}`;
    }
  }
}

/** Centavos que faltan por cobrar del ítem. */
export function pendingCents(item: PlanItem): number {
  return Math.max(0, toCents(item.amount) - toCents(item.paid_amount));
}

/** Cobrable = todo menos la entrega (misma definición que el servidor). */
function isCollectable(item: PlanItem): boolean {
  return item.kind !== 'entrega';
}

/** Atrasado: cobrable, con pendiente y vencido antes de `today` (el día del vencimiento aún no). */
export function isOverdue(item: PlanItem, today: string): boolean {
  return isCollectable(item) && pendingCents(item) > 0 && item.due_date < today;
}

function dayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Días de atraso (0 si no está atrasado). */
export function daysOverdue(item: PlanItem, today: string): number {
  return isOverdue(item, today) ? dayNumber(today) - dayNumber(item.due_date) : 0;
}

/** Cuántos ítems están atrasados y cuánto suman. */
export function overdueOf(items: PlanItem[], today: string): { count: number; amount: string } {
  const late = items.filter((i) => isOverdue(i, today));
  return { count: late.length, amount: fromCents(late.reduce((t, i) => t + pendingCents(i), 0)) };
}

/**
 * Ítem cobrable pendiente más antiguo (el que da `next_due_date` en la lista de ventas);
 * puede estar vencido. `null` si no queda nada por cobrar. `_today` no cambia el resultado y
 * se acepta para que las pantallas llamen a todos estos ayudantes igual.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function nextDue(items: PlanItem[], _today?: string): PlanItem | null {
  const open = items.filter((i) => isCollectable(i) && pendingCents(i) > 0);
  return open.reduce<PlanItem | null>(
    (best, i) => (best === null || i.due_date < best.due_date || (i.due_date === best.due_date && i.order < best.order) ? i : best),
    null,
  );
}
