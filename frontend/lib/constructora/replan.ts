/**
 * Reacomodo del plan (`sales/{id}/plan/` y `plan/preview/`). Lo pendiente de la venta (todo menos la
 * entrega) se reparte de nuevo: lo pagado no se toca y un ítem parcial cuenta por lo que le falta.
 * Dos modos: por tramos (sólo las cuotas pendientes, en sus mismas fechas) o cuota por cuota (todo lo
 * pendiente). Todo en centavos enteros; el servidor es quien manda, esto sólo arma el cuerpo y avisa antes.
 */
import { formatAmount, fromCents, toCents } from './money';
import { formatMonthYear } from './dates';
import { isDecimal, planBalance, type EditableLine } from './sale-wizard';
import type { PlanItem, PlanLine, ReplanBody, SaleDetail } from '@/types/constructora';

/** Estados que admiten reacomodo (los mismos que el servidor: `REPLANNABLE`). */
export const REPLANNABLE_STATUSES = ['separada', 'activa'];

const BLOCKED: Record<string, string> = {
  entregada: 'La venta ya fue entregada: su plan no se puede reacomodar.',
  cancelada: 'La venta está cancelada: no hay plan que reacomodar.',
  borrador: 'La venta todavía es un borrador: primero se registra y después se reacomoda su plan.',
  inicial_saldado: 'El inicial ya está saldado: no queda nada pendiente que repartir.',
};

/** Por qué la venta no se puede reacomodar; null si sí se puede. */
export function replanBlockReason(sale: Pick<SaleDetail, 'status' | 'items'>): string | null {
  if (!REPLANNABLE_STATUSES.includes(sale.status)) return BLOCKED[sale.status] ?? 'La venta no admite reacomodo en su estado actual.';
  if (pendingTotalCents(sale.items) <= 0) return BLOCKED.inicial_saldado;
  return null;
}

/** Avisos del servidor (`warnings`) con su texto. Un código desconocido se muestra tal cual. */
export const WARNING_MESSAGES: Record<string, string> = {
  termina_despues_de_la_entrega: 'La última cuota vence después de la fecha de entrega del proyecto.',
  cuota_bajo_el_minimo: 'Hay cuotas por debajo de la cuota mínima del proyecto.',
};
export const warningText = (code: string) => WARNING_MESSAGES[code] ?? code;

/** Ítems cobrables con algo pendiente (la entrega no cuenta). */
export const pendingItems = (items: PlanItem[]) => items.filter((i) => i.kind !== 'entrega' && toCents(i.pending) > 0);

export const pendingTotalCents = (items: PlanItem[]) => pendingItems(items).reduce((t, i) => t + toCents(i.pending), 0);

/** Cuotas con algo pendiente, en el orden en que las reparte el servidor (fecha y luego posición). */
export const pendingCuotas = (items: PlanItem[]) =>
  pendingItems(items).filter((i) => i.kind === 'cuota').sort((a, b) => a.due_date.localeCompare(b.due_date) || a.order - b.order);

// --- Por tramos -----------------------------------------------------------------------------------

/** Fila del editor: la última es «el resto en partes iguales» y no lleva monto ni número propios. */
export interface TramoRow {
  count: string;
  amount: string;
}

export interface TramosCheck {
  /** Cuerpo de `plan/` y `plan/preview/`; null mientras los tramos no se puedan enviar. */
  body: ReplanBody | null;
  /** Qué falta o está mal (texto para el usuario); null si el cuerpo está listo. */
  error: string | null;
  /** Cuotas de cada tramo (incluido el último, que toma las que sobran). */
  counts: number[];
}

/**
 * Valida los tramos contra las `cuotas` pendientes y su `scopeCents` (lo pendiente de ellas). El último
 * tramo reparte el resto: sus cuotas son las que sobran y su monto sale del servidor.
 */
export function checkTramos(rows: TramoRow[], cuotas: number, scopeCents: number): TramosCheck {
  const fixed = rows.slice(0, -1);
  const fail = (error: string, counts: number[] = []): TramosCheck => ({ body: null, error, counts });
  const counts: number[] = [];
  const tramos: { count: number; amount: string | null }[] = [];
  let fixedCents = 0;
  for (const row of fixed) {
    const count = /^\d+$/.test(row.count.trim()) ? Number(row.count.trim()) : 0;
    if (count < 1) return fail('Cada tramo necesita su número de cuotas (uno o más).');
    if (!isDecimal(row.amount) || toCents(row.amount) <= 0) return fail('Cada tramo necesita su cuota: un monto mayor que cero, con dos decimales como máximo.');
    counts.push(count);
    fixedCents += count * toCents(row.amount);
    tramos.push({ count, amount: fromCents(toCents(row.amount)) });
  }
  const rest = cuotas - counts.reduce((t, c) => t + c, 0);
  if (rest < 1) return fail(`Los tramos pasan de las ${cuotas} cuotas pendientes: el último necesita al menos una.`, counts);
  if (fixedCents >= scopeCents) return fail('Los tramos fijos cubren todo lo pendiente de las cuotas: no queda saldo para el último tramo.', [...counts, rest]);
  if (scopeCents - fixedCents < rest) return fail('El saldo que queda no alcanza para una cuota de 0.01 en el último tramo.', [...counts, rest]);
  tramos.push({ count: rest, amount: null });
  return { body: { tramos }, error: null, counts: [...counts, rest] };
}

// --- Cuota por cuota ------------------------------------------------------------------------------

const KIND_ORDER = ['separacion', 'firma', 'adicional', 'cuota'];

/** Todo lo pendiente como líneas editables (un ítem parcial entra por lo que le falta). */
export function linesFromItems(items: PlanItem[]): EditableLine[] {
  return [...pendingItems(items)]
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.due_date.localeCompare(b.due_date) || a.order - b.order)
    .map((i) => ({ kind: i.kind, due_date: i.due_date, amount: fromCents(toCents(i.pending)) }));
}

/** Cuerpo `{lines}`; null mientras las líneas no cuadren con `target` o les falte fecha o monto. */
export function linesBody(lines: EditableLine[], target: string): ReplanBody | null {
  if (!planBalance(lines, target).isBalanced) return null;
  return {
    lines: lines.map((l) => ({
      kind: l.kind as 'separacion' | 'firma' | 'adicional' | 'cuota',
      due_date: l.due_date.trim(),
      amount: fromCents(toCents(l.amount)),
    })),
  };
}

/** Las cuotas de la vista previa del servidor sobre lo que no se reacomoda (modo tramos), como líneas editables. */
export function seedLines(items: PlanItem[], previewCuotas: PlanLine[] | null): EditableLine[] {
  const base = linesFromItems(items);
  if (!previewCuotas) return base;
  const fresh = previewCuotas.filter((l) => l.kind === 'cuota').map((l) => ({ kind: 'cuota', due_date: l.due_date, amount: fromCents(toCents(l.amount)) }));
  return [...base.filter((l) => l.kind !== 'cuota'), ...fresh];
}

// --- Antes y después ------------------------------------------------------------------------------

export interface CompareEntry {
  kind: string;
  due_date: string;
  cents: number;
}

export interface CompareRow {
  slot: string;
  before: string[];
  after: string[];
}

export const entriesFromItems = (items: PlanItem[]): CompareEntry[] =>
  pendingItems(items).map((i) => ({ kind: i.kind, due_date: i.due_date, cents: toCents(i.pending) }));

export const entriesFromLines = (lines: { kind: string; due_date: string; amount: string }[]): CompareEntry[] =>
  lines.map((l) => ({ kind: l.kind, due_date: l.due_date, cents: toCents(l.amount) }));

const byDate = (a: CompareEntry, b: CompareEntry) => a.due_date.localeCompare(b.due_date);

/** Tandas seguidas del mismo monto: «3 × 300.00», «Cuotas 6 a 8 · 3 × 300.00». `from` es el número de la primera cuota. */
function runs(entries: CompareEntry[], kind: string, from: number, format: (amount: string) => string): string[] {
  const list = entries.filter((e) => e.kind === kind).sort(byDate);
  const out: string[] = [];
  for (let i = 0; i < list.length; ) {
    let j = i;
    while (j + 1 < list.length && list[j + 1].cents === list[i].cents) j += 1;
    const count = j - i + 1;
    const amount = format(fromCents(list[i].cents));
    const times = count > 1 ? `${count} × ${amount}` : amount;
    if (kind === 'cuota') out.push(count > 1 ? `Cuotas ${from + i} a ${from + j} · ${times}` : `Cuota ${from + i} · ${times}`);
    else if (kind === 'adicional' && count === 1) out.push(`${formatMonthYear(list[i].due_date)} · ${amount}`);
    else out.push(times);
    i = j + 1;
  }
  return out;
}

const SLOTS: [string, string][] = [['separacion', 'Separación'], ['firma', 'Firma'], ['adicional', 'Pagos extra'], ['cuota', 'Cuotas']];

/**
 * Filas «Antes y después»: por concepto, lo que falta hoy frente al plan nuevo. `base` es cuántas cuotas
 * ya cuentan (pagadas) antes de la primera pendiente, de cada lado, para numerar las cuotas como el plan.
 */
export function compareRows(
  before: CompareEntry[], after: CompareEntry[], base: { before: number; after: number },
  /** Cómo se escribe cada monto; la pantalla pasa el formato con el símbolo de la moneda de la venta. */
  format: (amount: string) => string = formatAmount,
): CompareRow[] {
  return SLOTS.map(([kind, slot]) => ({
    slot,
    before: runs(before, kind, base.before + 1, format),
    after: runs(after, kind, base.after + 1, format),
  })).filter((r) => r.before.length > 0 || r.after.length > 0);
}

/** Cuántas cuotas ya cuentan antes de las pendientes: las saldadas (`before`) o con algo pagado (`after`, el parcial queda como pagado). */
export function cuotaBase(items: PlanItem[]) {
  const cuotas = items.filter((i) => i.kind === 'cuota');
  return {
    before: cuotas.filter((i) => toCents(i.pending) <= 0).length,
    after: cuotas.filter((i) => toCents(i.paid_amount) > 0).length,
  };
}

export const sumCents = (entries: CompareEntry[]) => entries.reduce((t, e) => t + e.cents, 0);

/** Diferencia con signo y símbolo: «0.00», «+US$ 10.00», «-US$ 10.00» (objetivo menos lo que suma el plan nuevo). */
export function formatDiff(diffCents: number, format: (amount: string) => string): string {
  if (diffCents === 0) return '0.00';
  return `${diffCents > 0 ? '+' : ''}${format(fromCents(diffCents))}`;
}
