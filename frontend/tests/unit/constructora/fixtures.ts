/**
 * La venta canónica VT-2025-0042 (precio 133,894.00 en US$; inicial 25 % = 33,473.50:
 * separación 1,000.00, firma 2,000.00, un pago extra de 10,000.00 en nov 2025 y 40 cuotas,
 * 39 de 511.84 y la última de 511.74; entrega 100,420.50). Las cuotas 1–5 están pagadas y la 6
 * (vence 2026-03-30) no, así que «hoy» 2026-04-10 lleva una cuota atrasada de 511.84.
 * Orden como `build_plan`: separación, firma, adicionales y luego las cuotas.
 */
import type { PlanItem, PlanItemKind, PlanPreview, SaleDetail } from '@/types/constructora';

export const CANON_TODAY = '2026-04-10';
export const CANON_RATE = '62.85';

/** Suma de meses al día de mes, sin pasarse del fin de mes (2025-10-30 + 4 = 2026-02-28). */
function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(Math.min(d, last))}`;
}

function item(order: number, kind: PlanItemKind, due: string, amount: string, paid: boolean): PlanItem {
  return {
    id: `item-${order}`,
    kind,
    order,
    due_date: due,
    amount,
    paid_amount: paid ? amount : '0.00',
    pending: paid ? '0.00' : amount,
    status: paid ? 'pagado' : 'pendiente',
  };
}

export function canonItems(): PlanItem[] {
  const items: PlanItem[] = [
    item(1, 'separacion', '2025-09-15', '1000.00', true),
    item(2, 'firma', '2025-09-15', '2000.00', true),
    item(3, 'adicional', '2025-11-15', '10000.00', true),
  ];
  for (let n = 1; n <= 40; n += 1) {
    items.push(
      item(3 + n, 'cuota', addMonths('2025-10-30', n - 1), n === 40 ? '511.74' : '511.84', n <= 5),
    );
  }
  items.push(item(44, 'entrega', '2027-10-30', '100420.50', false));
  return items;
}

export function canonSale(over: Partial<SaleDetail> = {}): SaleDetail {
  return {
    id: 'sale-42',
    number: 'VT-2025-0042',
    customer: 'cust-1',
    customer_name: 'María Fernández',
    unit: 'unit-1',
    unit_number: '301',
    building_name: 'Torre A',
    project: 'proj-1',
    project_code: 'ALB',
    project_name: 'Residencial Alba',
    seller: 's3',
    seller_name: 'Luis Vendedor',
    seller_kind: 'oficina',
    co_buyer: null,
    co_buyer_detail: null,
    promise_signed_on: null,
    hold_expires_on: null,
    hold_expired: false,
    reservation_date: '2025-09-15',
    agreed_price: '133894.00',
    initial_pct: '25.00',
    initial_amount: '33473.50',
    delivery_balance: '100420.50',
    currency: 'USD',
    status: 'activa',
    paid_total: '15559.20',
    pending_total: '17914.30',
    overdue_amount: '511.84',
    overdue_count: 1,
    next_due_date: '2026-03-30',
    cancel_reason: '',
    cancelled_at: null,
    cancelled_by: null,
    created_at: '2025-09-15T12:00:00Z',
    updated_at: '2026-03-01T12:00:00Z',
    notify_buyer: true,
    next_reminder: null,
    items: canonItems(),
    payments: [],
    commission: null,
    ...over,
  };
}

/** `plan-preview/` de la venta canónica (la entrega va al final, como en el servidor). */
export function canonPreview(): PlanPreview {
  return {
    unit: 'u201',
    currency: 'USD',
    agreed_price: '133894.00',
    initial_pct: '25.00',
    initial_amount: '33473.50',
    delivery_balance: '100420.50',
    lines: canonItems().map(({ kind, order, due_date, amount }) => ({ kind, order, due_date, amount })),
  };
}
