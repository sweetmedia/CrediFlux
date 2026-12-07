import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { MoneyText } from '@/components/constructora/MoneyText';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { DataTable } from '@/components/ui/data-table';
import { formatDayMonth, formatShortDate } from '@/lib/constructora/dates';
import { toCents } from '@/lib/constructora/money';
import Link from '@/lib/navigation/link';
import type { Sale } from '@/types/constructora';

/** Cuánto pasó desde el vencimiento no se calcula aquí: la fecha pasada se pinta como atraso. */
function HoldNote({ sale }: { sale: Sale }) {
  if (sale.status !== 'separada' || !sale.hold_expires_on) return null;
  return sale.hold_expired ? (
    <span className="cf-badge cf-badge--vencido mt-1">vencida</span>
  ) : (
    <span className="cf-table__sub">vence el {formatDayMonth(sale.hold_expires_on)}</span>
  );
}

/** Lista de ventas: se ordena por cualquier columna; montos y fechas con su tipo. */
export function SalesTable({ sales, today }: { sales: Sale[]; today: string }) {
  const columns = useMemo<ColumnDef<Sale, any>[]>(
    () => [
      {
        id: 'number',
        header: 'Venta',
        accessorFn: (s) => s.number,
        cell: ({ row: { original: s } }) => (
          <Link href={`/constructora/sales/${encodeURIComponent(s.id)}`} className="cf-mono font-medium text-forest-900 hover:underline">{s.number}</Link>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'customer',
        header: 'Comprador',
        accessorFn: (s) => s.customer_name,
        cell: ({ row: { original: s } }) => (
          <div>
            <span className="block font-medium text-forest-900">{s.customer_name}</span>
            {s.co_buyer_detail && <span className="cf-table__sub">y {s.co_buyer_detail.name}</span>}
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'unit',
        header: 'Unidad',
        accessorFn: (s) => `${s.building_name} ${s.unit_number}`,
        cell: ({ row: { original: s } }) => <span className="whitespace-nowrap">{s.building_name} · {s.unit_number}</span>,
        meta: { type: 'text' },
      },
      { id: 'project', header: 'Proyecto', accessorFn: (s) => s.project_code, meta: { type: 'text' } },
      {
        id: 'price',
        header: 'Precio',
        accessorFn: (s) => s.agreed_price,
        cell: ({ row: { original: s } }) => <MoneyText amount={s.agreed_price} currency={s.currency} />,
        meta: { type: 'num' },
      },
      {
        id: 'paid',
        header: 'Pagado',
        accessorFn: (s) => s.paid_total,
        cell: ({ row: { original: s } }) => <MoneyText amount={s.paid_total} currency={s.currency} />,
        meta: { type: 'num' },
      },
      {
        id: 'pending',
        header: 'Pendiente',
        accessorFn: (s) => s.pending_total,
        cell: ({ row: { original: s } }) => <MoneyText amount={s.pending_total} currency={s.currency} />,
        meta: { type: 'num' },
      },
      {
        id: 'overdue',
        header: 'Atrasado',
        accessorFn: (s) => s.overdue_amount,
        cell: ({ row: { original: s } }) =>
          toCents(s.overdue_amount) > 0 ? (
            <div className="text-flame-700">
              <MoneyText amount={s.overdue_amount} currency={s.currency} />
              <span className="cf-table__sub">{s.overdue_count} {s.overdue_count === 1 ? 'cuota' : 'cuotas'}</span>
            </div>
          ) : (
            <span className="text-sage-600">—</span>
          ),
        meta: { type: 'num' },
      },
      {
        id: 'next_due',
        header: 'Próxima fecha',
        accessorFn: (s) => s.next_due_date ?? '',
        cell: ({ row: { original: s } }) =>
          s.next_due_date ? (
            <span className={`cf-mono whitespace-nowrap ${s.next_due_date < today ? 'text-flame-700' : ''}`}>{formatShortDate(s.next_due_date)}</span>
          ) : (
            <span className="text-sage-600">—</span>
          ),
        meta: { type: 'date' },
      },
      {
        id: 'status',
        header: 'Estado',
        accessorFn: (s) => s.status,
        cell: ({ row: { original: s } }) => (
          <div>
            <StatusBadge kind="sale" value={s.status} />
            <HoldNote sale={s} />
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'seller',
        header: 'Vendedor',
        accessorFn: (s) => s.seller_name,
        cell: ({ row: { original: s } }) => (
          <div>
            {s.seller_name}
            <span className="cf-table__sub">{s.seller_kind}</span>
          </div>
        ),
        meta: { type: 'text' },
      },
    ],
    [today],
  );

  return (
    <div className="relative overflow-x-auto">
      <DataTable
        columns={columns}
        data={sales}
        initialSort={{ id: 'number', desc: true }}
        empty={<p className="py-4 text-center text-[13px] text-sage-600">No hay ventas en esta vista.</p>}
      />
    </div>
  );
}
