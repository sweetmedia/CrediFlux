/**
 * Estado del asistente «Nueva venta» y lo que se arma con él: la vista previa del plan, el cuerpo
 * de `POST sales/` y el borrador (el estado entero va en `SaleDraft.data` y lo restaura igual).
 * Los montos son texto decimal y se comparan en centavos (`money.ts`), nunca como número.
 */
import { toCents } from './money';
import type { PlanPreviewBody, Project, SaleCreateBody, SaleDraftBody, Unit } from '@/types/constructora';

export type WizardStep = 1 | 2 | 3 | 4;

export interface PickedCustomer {
  id: string;
  name: string;
}

export interface ExtraPayment {
  due_date: string;
  amount: string;
}

/** Línea del plan editada a mano; la posición (`order`) se asigna al enviar. */
export interface EditableLine {
  kind: string;
  due_date: string;
  amount: string;
}

/** Lo que se teclea en el paso 3; lo vacío toma el valor de la unidad o del proyecto en el servidor. */
export interface PlanInputs {
  price: string;
  pct: string;
  reservation: string;
  signing: string;
  installments: string;
  reservationDate: string;
  signingDate: string;
  firstDue: string;
  extras: ExtraPayment[];
}

export interface WizardState {
  step: WizardStep;
  customer: PickedCustomer | null;
  coBuyer: PickedCustomer | null;
  /** Id del vendedor; null = quien registra la venta. */
  seller: string | null;
  project: string;
  unit: string | null;
  /** «Ed. 1 · 201»: para el resumen y la etiqueta del borrador sin volver a pedir la unidad. */
  unitLabel: string;
  plan: PlanInputs;
  /** null = plan automático; con valor, el plan línea por línea (sin la entrega). */
  lines: EditableLine[] | null;
  /** Línea de entrega (saldo) del plan automático al pasar a línea por línea. */
  entrega: ExtraPayment | null;
  lead: string | null;
}

export const EMPTY_PLAN: PlanInputs = {
  price: '', pct: '', reservation: '', signing: '', installments: '',
  reservationDate: '', signingDate: '', firstDue: '', extras: [],
};

export function initialState(over: Partial<WizardState> = {}): WizardState {
  return {
    step: 1, customer: null, coBuyer: null, seller: null, project: '', unit: null, unitLabel: '',
    plan: { ...EMPTY_PLAN }, lines: null, entrega: null, lead: null, ...over,
  };
}

const DECIMAL = /^\d+(\.\d{1,2})?$/;
const PCT = /^\d{1,3}(\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isDecimal = (v: string) => DECIMAL.test(v.trim());
export const isPct = (v: string) => PCT.test(v.trim());
export const isDate = (v: string) => DATE.test(v.trim());

/** Cuerpo de `plan-preview/`; null si la unidad falta o algún campo no se puede leer todavía. */
export function previewBody(state: WizardState): PlanPreviewBody | null {
  const { unit, plan } = state;
  if (!unit) return null;
  const body: PlanPreviewBody = { unit };
  const money: [keyof PlanInputs, 'agreed_price' | 'reservation' | 'signing'][] = [
    ['price', 'agreed_price'], ['reservation', 'reservation'], ['signing', 'signing'],
  ];
  for (const [from, to] of money) {
    const v = (plan[from] as string).trim();
    if (!v) continue;
    if (!isDecimal(v)) return null;
    body[to] = v;
  }
  if (plan.pct.trim()) {
    if (!isPct(plan.pct)) return null;
    body.initial_pct = plan.pct.trim();
  }
  if (plan.installments.trim()) {
    if (!/^\d{1,3}$/.test(plan.installments.trim())) return null;
    body.installments = Number(plan.installments);
  }
  const dates: [string, 'reservation_date' | 'signing_date' | 'first_due'][] = [
    [plan.reservationDate, 'reservation_date'], [plan.signingDate, 'signing_date'], [plan.firstDue, 'first_due'],
  ];
  for (const [value, key] of dates) {
    if (!value.trim()) continue;
    if (!isDate(value)) return null;
    body[key] = value.trim();
  }
  const extras = plan.extras.filter((e) => e.due_date.trim() || e.amount.trim());
  if (extras.some((e) => !isDate(e.due_date) || !isDecimal(e.amount))) return null;
  if (extras.length) body.extras = extras.map((e) => ({ due_date: e.due_date.trim(), amount: e.amount.trim() }));
  return body;
}

/** Líneas listas para enviar: por fecha (estable), la entrega siempre al final y `order` 1…n. */
export function linesForSale(state: WizardState): { kind: string; order: number; due_date: string; amount: string }[] {
  const byDate = (state.lines ?? [])
    .map((row, index) => ({ row, index }))
    .sort((a, b) => a.row.due_date.localeCompare(b.row.due_date) || a.index - b.index)
    .map(({ row }) => row);
  const rows = [...byDate, ...(state.entrega ? [{ kind: 'entrega', ...state.entrega }] : [])];
  return rows.map((row, i) => ({ kind: row.kind, order: i + 1, due_date: row.due_date.trim(), amount: row.amount.trim() }));
}

/** Cuerpo de `POST sales/`. `draftId` es el borrador que esta venta reemplaza. */
export function saleBody(state: WizardState, draftId: string | null): SaleCreateBody | null {
  const preview = previewBody(state);
  if (!preview || !state.customer) return null;
  const body: SaleCreateBody = { ...preview, customer: state.customer.id };
  if (state.seller !== null) body.seller = state.seller;
  if (state.coBuyer) body.co_buyer = state.coBuyer.id;
  if (state.lead) body.lead = state.lead;
  if (draftId) body.draft = draftId;
  if (state.lines) {
    delete body.reservation;
    delete body.signing;
    delete body.installments;
    delete body.extras;
    delete body.first_due;
    delete body.signing_date;
    body.lines = linesForSale(state);
    const separacion = state.lines.find((l) => l.kind === 'separacion');
    if (separacion && isDate(separacion.due_date)) body.reservation_date = separacion.due_date.trim();
  }
  return body;
}

/** Suma de lo cobrable (todo menos la entrega) frente al inicial, para el modo línea por línea. */
export function planBalance(lines: EditableLine[], initial: string) {
  const sum = lines.reduce((total, l) => total + (isDecimal(l.amount) ? toCents(l.amount) : 0), 0);
  const diff = toCents(initial) - sum;
  const complete = lines.length > 0 && lines.every((l) => isDate(l.due_date) && isDecimal(l.amount) && toCents(l.amount) > 0);
  return { sumCents: sum, diffCents: diff, isBalanced: diff === 0 && complete, isComplete: complete };
}

export function draftLabel(state: WizardState): string {
  if (!state.customer) return 'Venta sin cliente';
  return state.unitLabel ? `${state.customer.name} · ${state.unitLabel}` : state.customer.name;
}

export function draftBody(state: WizardState): SaleDraftBody {
  return { label: draftLabel(state), data: { ...state }, ...(state.lead ? { lead: state.lead } : {}) };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const picked = (v: unknown): PickedCustomer | null => {
  const o = v as { id?: unknown; name?: unknown } | null;
  return o && typeof o.id === 'string' && o.id ? { id: o.id, name: str(o.name) } : null;
};
const pair = (v: unknown): ExtraPayment[] =>
  Array.isArray(v) ? v.map((e) => ({ due_date: str((e as ExtraPayment)?.due_date), amount: str((e as ExtraPayment)?.amount) })) : [];

/** Lo que guardó `draftBody`; todo campo que falte o no sea del tipo esperado toma su valor inicial. */
export function restoreState(data: Record<string, unknown>): WizardState {
  const plan = (data.plan ?? {}) as Partial<Record<keyof PlanInputs, unknown>>;
  const step = Number(data.step);
  const lines = Array.isArray(data.lines)
    ? data.lines.map((l) => ({ kind: str((l as EditableLine)?.kind), due_date: str((l as EditableLine)?.due_date), amount: str((l as EditableLine)?.amount) }))
    : null;
  const entrega = data.entrega ? pair([data.entrega])[0] : null;
  return initialState({
    step: step >= 1 && step <= 4 ? (step as WizardStep) : 1,
    customer: picked(data.customer),
    coBuyer: picked(data.coBuyer),
    seller: typeof data.seller === 'string' && data.seller ? data.seller : null,
    project: str(data.project),
    unit: str(data.unit) || null,
    unitLabel: str(data.unitLabel),
    plan: {
      price: str(plan.price), pct: str(plan.pct), reservation: str(plan.reservation), signing: str(plan.signing),
      installments: str(plan.installments), reservationDate: str(plan.reservationDate),
      signingDate: str(plan.signingDate), firstDue: str(plan.firstDue), extras: pair(plan.extras),
    },
    lines,
    entrega,
    lead: str(data.lead) || null,
  });
}

/** Mensaje de un 400 del plan o de un campo (`{plan: ['…']}`, `{agreed_price: ['…']}`, `{detail: …}`); null si no hay. */
export function planErrorMessage(err: unknown): string | null {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const rec = data as Record<string, unknown>;
  for (const key of ['plan', 'detail', ...Object.keys(rec)]) {
    const raw = rec[key];
    const text = Array.isArray(raw) ? raw[0] : raw;
    if (typeof text === 'string' && text) return text;
  }
  return null;
}

/** Inicial = precio × % / 100 a centavos, medio hacia arriba (la misma cuenta que el servidor). */
export function initialAmount(price: string, pct: string): string {
  if (!isDecimal(price) || !isPct(pct)) return '0.00';
  const hundredths = BigInt(toCents(pct));
  const num = BigInt(toCents(price)) * hundredths;
  const cents = (num * 2n + 10000n) / 20000n;
  const whole = cents / 100n;
  return `${whole}.${String(cents % 100n).padStart(2, '0')}`;
}

export interface PlanTotals {
  price: string;
  pct: string;
  initial: string;
  delivery: string;
  lines: { kind: string; due_date: string; amount: string }[];
}

/** Cifras del plan para el resumen: del servidor (plan automático) o de las líneas editadas. */
export function planTotals(
  state: WizardState,
  preview: { agreed_price: string; initial_pct: string; initial_amount: string; delivery_balance: string; lines: { kind: string; due_date: string; amount: string }[] } | undefined,
): PlanTotals | null {
  if (state.lines) {
    const initial = initialAmount(state.plan.price, state.plan.pct);
    const delivery = state.entrega?.amount ?? '0.00';
    return {
      price: state.plan.price, pct: state.plan.pct, initial, delivery,
      lines: [...state.lines, ...(state.entrega ? [{ kind: 'entrega', ...state.entrega }] : [])],
    };
  }
  if (!preview) return null;
  return {
    price: preview.agreed_price, pct: preview.initial_pct, initial: preview.initial_amount,
    delivery: preview.delivery_balance, lines: preview.lines,
  };
}

/** «Cuota 3 / 40», «Separación»…: las cuotas se numeran entre sí. */
export function lineLabel(line: { kind: string }, lines: { kind: string }[]): string {
  switch (line.kind) {
    case 'separacion': return 'Separación';
    case 'firma': return 'Firma';
    case 'adicional': return 'Pago extra';
    case 'entrega': return 'Saldo a la entrega';
    default: {
      const cuotas = lines.filter((l) => l.kind === 'cuota');
      return `Cuota ${cuotas.indexOf(line) + 1} / ${cuotas.length}`;
    }
  }
}

/** Plan inicial de una unidad: su precio de lista y las condiciones por defecto del proyecto. */
export function planDefaults(unit: Unit, project: Project | undefined): PlanInputs {
  return {
    ...EMPTY_PLAN,
    price: unit.list_price,
    ...(project
      ? {
          pct: project.default_initial_pct,
          reservation: project.default_reservation,
          signing: project.default_signing,
          installments: String(project.default_installments),
        }
      : {}),
  };
}
