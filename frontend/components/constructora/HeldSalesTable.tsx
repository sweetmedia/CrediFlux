import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/ui/data-table';
import Link from '@/lib/navigation/link';
import { formatDayMonth, formatShortDate, holdCountdown } from '@/lib/constructora/dates';
import { toCents } from '@/lib/constructora/money';
import type { Sale } from '@/types/constructora';

interface HeldSalesTableProps {
  sales: Sale[];
  today: string;
  /** Hay bloqueo con vencimiento (`hold_days` > 0): sin él no se dibuja «Vence». */
  showHold: boolean;
  /** `constructora.sales.cancel`: «Liberar» cancela la venta y libera la unidad. */
  onRelease?: (sale: Sale) => void;
  /** `constructora.payments.confirm_deposit`. */
  onConfirmDeposit?: (sale: Sale) => void;
}

/**
 * Ventas `separada`: la unidad queda bloqueada hasta que se salde la separación. Un bloqueo vencido se
 * marca pero nunca se libera solo desde aquí: «Liberar» lo decide una persona (la tarea diaria del
 * servidor sólo libera los que no tienen ningún pago).
 */
export function HeldSalesTable({ sales, today, showHold, onRelease, onConfirmDeposit }: HeldSalesTableProps) {
  const columns = useMemo<ColumnDef<Sale, any>[]>(
    () => [
      {
        id: 'unit',
        header: 'Unidad',
        accessorFn: (s) => `${s.project_code} · ${s.building_name} · ${s.unit_number}`,
        cell: ({ row }) => (
          <div>
            <span className="block whitespace-nowrap font-medium text-forest-900">
              {row.original.project_code} · {row.original.building_name} · {row.original.unit_number}
            </span>
            <span className="cf-table__sub">{row.original.number}</span>
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'customer',
        header: 'Interesado',
        accessorFn: (s) => s.customer_name,
        cell: ({ row }) => (
          <div>
            <span className="block text-forest-900">{row.original.customer_name}</span>
            <span className="cf-table__sub">vendedor {row.original.seller_name}</span>
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'reservation_date',
        header: 'Separación',
        accessorFn: (s) => s.reservation_date,
        cell: ({ row }) => <span className="cf-mono whitespace-nowrap">{formatShortDate(row.original.reservation_date)}</span>,
        meta: { type: 'date' },
      },
      ...(showHold
        ? [{
            id: 'hold_expires_on',
            header: 'Vence',
            accessorFn: (s: Sale) => s.hold_expires_on ?? '',
            cell: ({ row }: { row: { original: Sale } }) => {
              const sale = row.original;
              if (!sale.hold_expires_on) return <span className="text-sage-600">—</span>;
              return (
                <div>
                  <span className="cf-mono whitespace-nowrap">{formatDayMonth(sale.hold_expires_on)}</span>
                  {sale.hold_expired && <span className="cf-badge cf-badge--vencido ml-2">Vencida</span>}
                  <span className="cf-table__sub">{holdCountdown(sale.hold_expires_on, today)}</span>
                </div>
              );
            },
            meta: { type: 'date' },
          } as ColumnDef<Sale, any>]
        : []),
      {
        id: 'actions',
        header: () => <span className="sr-only">Acciones</span>,
        cell: ({ row }) => {
          const sale = row.original;
          const label = `${sale.unit_number} · ${sale.customer_name}`;
          return (
            <div className="flex flex-wrap justify-end gap-2">
              {onConfirmDeposit && toCents(sale.paid_total) > 0 && (
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" aria-label={`Confirmar depósito de ${label}`} onClick={() => onConfirmDeposit(sale)}>
                  Confirmar depósito
                </button>
              )}
              {onRelease && (
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Liberar ${label}`} onClick={() => onRelease(sale)}>
                  Liberar
                </button>
              )}
              <Link href={`/constructora/sales/${sale.id}`} className="cf-btn cf-btn--secondary cf-btn--sm">Ver venta</Link>
            </div>
          );
        },
        meta: { sortable: false },
      },
    ],
    [showHold, today, onRelease, onConfirmDeposit],
  );

  return (
    <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
      <DataTable
        columns={columns}
        data={sales}
        initialSort={{ id: 'reservation_date', desc: false }}
        empty={<p className="py-4 text-center text-[13px] text-sage-600">No hay separaciones por confirmar.</p>}
      />
    </div>
  );
}
