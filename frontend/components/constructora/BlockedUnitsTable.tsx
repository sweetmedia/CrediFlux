import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/ui/data-table';
import Link from '@/lib/navigation/link';
import { formatShortDate } from '@/lib/constructora/dates';
import type { Sale } from '@/types/constructora';

/** Ventas `separada`: la unidad queda bloqueada hasta que se salde la separación. */
export function BlockedUnitsTable({ sales }: { sales: Sale[] }) {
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
      {
        id: 'actions',
        header: () => <span className="sr-only">Acciones</span>,
        cell: ({ row }) => (
          <div className="text-right">
            <Link href={`/constructora/sales/${row.original.id}`} className="cf-btn cf-btn--secondary cf-btn--sm">Ver venta</Link>
          </div>
        ),
        meta: { sortable: false },
      },
    ],
    [],
  );

  return (
    <div className="rounded border border-forest-900/10 bg-white">
      <DataTable
        columns={columns}
        data={sales}
        initialSort={{ id: 'reservation_date', desc: false }}
        empty={<p className="py-4 text-center text-[13px] text-sage-600">No hay unidades bloqueadas.</p>}
      />
    </div>
  );
}
