import { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { MoneyText } from '@/components/constructora/MoneyText';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { DataTable } from '@/components/ui/data-table';
import { formatMonthYear, formatShortDate } from '@/lib/constructora/dates';
import { sumAmounts, toCents, fromCents } from '@/lib/constructora/money';
import { daysOverdue, itemLabel, nextDue } from '@/lib/constructora/plan';
import type { Currency, PlanItem } from '@/types/constructora';

type Tab = 'todos' | 'pendientes' | 'pagados';
const TABS: { key: Tab; label: string }[] = [
  { key: 'todos', label: 'Todos' },
  { key: 'pendientes', label: 'Pendientes' },
  { key: 'pagados', label: 'Pagados' },
];

interface PlanTableProps {
  items: PlanItem[];
  currency: Currency;
  /** «AAAA-MM-DD» de hoy en la hora local: de ahí salen los días de atraso. */
  today: string;
}

/**
 * Plan de pagos de la venta con pestañas Todos / Pendientes / Pagados. La entrega (saldo que financia
 * el banco) no es parte del plan: va aparte, al pie, y no se mueve al ordenar.
 */
export function PlanTable({ items, currency, today }: PlanTableProps) {
  const [tab, setTab] = useState<Tab>('todos');
  const plan = useMemo(() => items.filter((i) => i.kind !== 'entrega'), [items]);
  const delivery = items.find((i) => i.kind === 'entrega') ?? null;
  const totalCuotas = useMemo(() => items.filter((i) => i.kind === 'cuota').length, [items]);
  const upcoming = useMemo(() => nextDue(items), [items]);

  const counts: Record<Tab, number> = {
    todos: plan.length,
    pendientes: plan.filter((i) => i.status !== 'pagado').length,
    pagados: plan.filter((i) => i.status === 'pagado').length,
  };
  const rows = plan.filter((i) => tab === 'todos' || (tab === 'pagados' ? i.status === 'pagado' : i.status !== 'pagado'));

  const columns = useMemo<ColumnDef<PlanItem, any>[]>(
    () => [
      { id: 'concept', header: 'Concepto', accessorFn: (i) => itemLabel(i, totalCuotas, items), meta: { type: 'text' } },
      {
        id: 'due',
        header: 'Vence',
        accessorFn: (i) => i.due_date,
        cell: ({ row: { original: i } }) => (
          <span className={`cf-mono whitespace-nowrap ${daysOverdue(i, today) > 0 ? 'text-flame-700' : ''}`}>{formatShortDate(i.due_date)}</span>
        ),
        meta: { type: 'date' },
      },
      {
        id: 'amount',
        header: 'Monto',
        accessorFn: (i) => i.amount,
        cell: ({ row: { original: i } }) => <MoneyText amount={i.amount} currency={currency} />,
        meta: { type: 'num' },
      },
      {
        id: 'paid',
        header: 'Pagado',
        accessorFn: (i) => i.paid_amount,
        cell: ({ row: { original: i } }) => (
          <MoneyText amount={i.paid_amount} currency={currency} className={toCents(i.paid_amount) === 0 ? 'text-sage-600' : undefined} />
        ),
        meta: { type: 'num' },
      },
      {
        id: 'status',
        header: 'Estado',
        accessorFn: (i) => i.status,
        cell: ({ row: { original: i } }) => {
          const late = daysOverdue(i, today);
          if (late > 0) return <span className="cf-badge cf-badge--vencido">{late} {late === 1 ? 'día' : 'días'}</span>;
          if (upcoming?.id === i.id && i.status !== 'pagado') return <span className="cf-badge cf-badge--pendiente">Próxima</span>;
          return <StatusBadge kind="item" value={i.status} />;
        },
        meta: { type: 'text' },
      },
    ],
    [items, totalCuotas, currency, today, upcoming],
  );

  const initialTotal = sumAmounts(plan.map((i) => i.amount));
  const paidTotal = sumAmounts(plan.map((i) => i.paid_amount));
  const missing = fromCents(Math.max(0, toCents(initialTotal) - toCents(paidTotal)));

  // Las celdas del pie no heredan el relleno de `.cf-table td` (el pie es de DataTable): se les da aquí.
  const footer = (
    <>
      {delivery && (
        <tr>
          <td className="px-3 py-2 font-medium text-forest-900">Saldo a la entrega</td>
          <td className="cf-mono px-3 py-2">{formatMonthYear(delivery.due_date)}</td>
          <td className="cf-num px-3 py-2"><MoneyText amount={delivery.amount} currency={currency} /></td>
          <td className="cf-num px-3 py-2"><MoneyText amount={delivery.paid_amount} currency={currency} className="text-sage-600" /></td>
          <td className="px-3 py-2 text-[12px] text-sage-600">Banco · fuera del plan</td>
        </tr>
      )}
      <tr data-fixed>
        <td colSpan={2} className="px-3 py-2 text-[12px] text-sage-600">Total del inicial</td>
        <td className="cf-num px-3 py-2"><MoneyText amount={initialTotal} currency={currency} /></td>
        <td className="cf-num px-3 py-2"><MoneyText amount={paidTotal} currency={currency} /></td>
        <td className="whitespace-nowrap px-3 py-2 text-[12px] text-sage-600">falta <MoneyText amount={missing} currency={currency} /></td>
      </tr>
    </>
  );

  return (
    <div>
      <div className="mb-4 flex justify-end">
        <div className="cf-tabs cf-tabs--line" role="tablist" aria-label="Vencimientos">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={`cf-tab${tab === t.key ? ' active' : ''}`} onClick={() => setTab(t.key)}>
              {t.label} <span className="cf-tab__count">{counts[t.key]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white" role="tabpanel">
        <DataTable
          columns={columns}
          data={rows}
          footer={footer}
          initialSort={{ id: 'due', desc: false }}
          className="cf-table--dense"
          empty={<p className="py-4 text-center text-[13px] text-sage-600">No hay vencimientos en esta vista.</p>}
        />
      </div>
    </div>
  );
}
