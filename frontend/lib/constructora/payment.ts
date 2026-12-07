/**
 * Lógica pura del formulario de pago: el lado de la tasa, el reparto en pantalla, los atajos de
 * monto, la validación del comprobante y el cuerpo multipart. Todo en centavos enteros: son
 * vistas previas; el monto que vale es el que devuelve el servidor (`payments.register_payment`).
 */
import type { Currency, PlanItem, RegisterPaymentBody, TodayRate } from '@/types/constructora';
import { constructoraError } from './errors';
import { fromCents, toCents } from './money';
import { pendingCents } from './plan';
import { parseRate } from './settings';

export type RateSide = 'auto' | 'sell' | 'buy' | 'manual';

/**
 * La tasa que se precarga para un pago en `currency`, igual que `rates.side_value` del servidor:
 * `sell`/`buy` (el ajuste del tenant, o `side` de la respuesta) fijan el lado; con `auto` y `manual`
 * un pago en RD$ usa la venta y uno en US$ la compra. `null` sin tasa del día.
 */
export function prefilledRate(rate: TodayRate['rate'], currency: Currency, ruleSide: RateSide): string | null {
  if (!rate) return null;
  const side = rate.side ?? ruleSide;
  if (side === 'sell') return rate.sell;
  if (side === 'buy') return rate.buy;
  return currency === 'DOP' ? rate.sell : rate.buy;
}

/**
 * «62.85» o «62,85» → «62.8500»; `null` si no es una tasa válida. La regla es la de Configuración
 * (`parseRate`): coma o punto decimal, 4 decimales y 8 enteros como máximo, mayor que cero.
 */
export function normalizeRate(text: string): string | null {
  const parsed = parseRate(text);
  return 'value' in parsed ? parsed.value : null;
}

/**
 * «32,169.14» → «32169.14»; `null` si no es > 0 o trae más de 2 decimales. La coma sólo vale como
 * separador de miles bien puesto (grupos de tres): «100,50» no es 10,050.00, es un error.
 */
export function parseAmount(text: string): string | null {
  const t = text.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?$/.test(t)) return null;
  const cents = toCents(t.replace(/,/g, ''));
  return cents > 0 ? fromCents(cents) : null;
}

/** Ítems cobrables con pendiente, por fecha de vencimiento y orden del plan (como `_ordered_items`). */
export function openItems(items: PlanItem[]): PlanItem[] {
  return items
    .filter((i) => i.kind !== 'entrega' && pendingCents(i) > 0)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.order - b.order);
}

export interface AllocationRow {
  item: PlanItem;
  /** Centavos que el pago le aplica. */
  applies: number;
  /** Centavos que le quedan pendientes después del pago. */
  remaining: number;
}

/**
 * Vista previa del reparto: primero lo elegido (en el orden elegido), luego el resto por vencimiento;
 * cada ítem recibe como máximo lo que tiene pendiente y lo que sobra pasa al siguiente. `excess` es lo
 * que ningún ítem alcanza a recibir (el servidor lo rechaza con `excede`).
 */
export function previewAllocation(
  items: PlanItem[],
  amountCents: number,
  chosen: string[] = [],
): { rows: AllocationRow[]; excess: number } {
  const open = openItems(items);
  const picked = chosen.map((id) => open.find((i) => i.id === id)).filter((i): i is PlanItem => !!i);
  const ordered = [...picked, ...open.filter((i) => !picked.includes(i))];
  let left = Math.max(0, amountCents);
  const rows = ordered.map((item) => {
    const pending = pendingCents(item);
    const applies = Math.min(left, pending);
    left -= applies;
    return { item, applies, remaining: pending - applies };
  });
  return { rows, excess: left };
}

export interface PaymentShortcut {
  key: 'late' | 'late-next' | 'initial';
  label: string;
  /** Centavos, en la moneda de la venta. */
  cents: number;
}

/** Los tres atajos de monto («Cuota atrasada», «Atrasada + próxima», «Todo el inicial»), en la moneda de la venta. */
export function paymentShortcuts(items: PlanItem[], pendingTotal: string, today: string): PaymentShortcut[] {
  const open = openItems(items);
  const out: PaymentShortcut[] = [];
  if (open.length && open[0].due_date < today) {
    out.push({ key: 'late', label: 'Cuota atrasada', cents: pendingCents(open[0]) });
    if (open.length > 1) {
      out.push({ key: 'late-next', label: 'Atrasada + próxima', cents: pendingCents(open[0]) + pendingCents(open[1]) });
    }
  }
  const total = toCents(pendingTotal);
  if (total > 0) out.push({ key: 'initial', label: 'Todo el inicial', cents: total });
  return out;
}

const VOUCHER_EXT = ['pdf', 'png', 'jpg', 'jpeg', 'webp'];
const VOUCHER_MAX = 10 * 1024 * 1024;

/** Mismas reglas que el servidor (`validate_upload`, `comprobante`): extensión y tamaño. `null` si sirve. */
export function validateVoucher(file: File): string | null {
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  if (!VOUCHER_EXT.includes(ext)) {
    return `El comprobante debe ser un archivo ${VOUCHER_EXT.join(', ')} (no ${ext ? `.${ext}` : 'sin extensión'}).`;
  }
  if (file.size > VOUCHER_MAX) return 'El comprobante no puede pasar de 10 MB.';
  return null;
}

/**
 * Cuerpo multipart de un pago con comprobante. Todo va como texto (el servidor lee decimales, ids y
 * fechas de un formulario); `item_ids` repite la clave en el orden elegido y lo vacío o nulo no se manda.
 */
export function paymentFormData(body: RegisterPaymentBody, voucher: File): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null || value === '') continue;
    if (key === 'item_ids') {
      for (const id of value as string[]) form.append('item_ids', id);
    } else {
      form.append(key, String(value));
    }
  }
  form.append('voucher', voucher);
  return form;
}

/** Códigos cuyo `detail` del servidor trae lo concreto (montos, cuenta, estado) y por eso va primero. */
const DETAIL_FIRST = new Set([
  'excede', 'cuenta_invalida', 'moneda_no_aceptada', 'comprobante_invalido', 'venta_cerrada', 'items_invalidos',
]);

/** Mensaje de un error del registro de pago: el texto propio del código, salvo los que traen datos del servidor. */
export function paymentError(err: unknown, fallback = 'No se pudo registrar el pago.'): string {
  const data = (err as { response?: { data?: { code?: unknown; detail?: unknown } } } | null)?.response?.data;
  const code = data?.code;
  if (typeof code === 'string' && DETAIL_FIRST.has(code) && typeof data?.detail === 'string' && data.detail) {
    return data.detail;
  }
  return constructoraError(err, fallback);
}
