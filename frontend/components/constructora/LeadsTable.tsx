import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { DataTable } from '@/components/ui/data-table';
import Link from '@/lib/navigation/link';
import { formatArrival, timeAgo } from '@/lib/constructora/dates';
import { isStale, whatsappNumber } from '@/lib/constructora/leads';
import { LEAD_SOURCE_LABELS, labelOf } from '@/lib/constructora/labels';
import type { Lead } from '@/types/constructora';

export interface LeadActions {
  onContact: (lead: Lead) => void;
  onAssign: (lead: Lead) => void;
  onDiscard: (lead: Lead) => void;
}

const whatsappUrl = (phone: string) => {
  const number = whatsappNumber(phone);
  return number ? `https://wa.me/${number}` : null;
};

interface LeadsTableProps {
  leads: Lead[];
  now: number;
  canManage: boolean;
  canCreateSale: boolean;
  canViewSale: boolean;
  /** Estable entre renderizados (el memo de columnas depende de él). */
  actions: LeadActions;
  contactPending: boolean;
}

/**
 * Tabla de prospectos. Nombre, mensaje y origen vienen de un formulario público: se pintan sólo como
 * texto de React y ningún dato del prospecto es un enlace (el de WhatsApp se arma con los dígitos).
 */
export function LeadsTable({ leads, now, canManage, canCreateSale, canViewSale, actions, contactPending }: LeadsTableProps) {
  const columns = useMemo<ColumnDef<Lead, any>[]>(
    () => [
      {
        id: 'name',
        header: 'Prospecto',
        accessorFn: (l) => l.name,
        cell: ({ row: { original: l } }) => (
          <div>
            <span className="block font-medium text-forest-900">{l.name}</span>
            {l.phone && <span className="cf-table__sub cf-mono">{l.phone}</span>}
            {l.email && <span className="cf-table__sub">{l.email}</span>}
            {l.message && <span className="cf-table__sub line-clamp-2 max-w-[28ch] whitespace-pre-line">{l.message}</span>}
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'unit',
        header: 'Unidad que pidió',
        accessorFn: (l) => `${l.project_name} ${l.unit_label ?? ''}`,
        cell: ({ row: { original: l } }) => (
          <div className="whitespace-nowrap">
            {l.project_name}{l.unit_label ? ` · ${l.unit_label}` : ''}
            {!l.unit_label && <span className="cf-table__sub">cualquiera, sin unidad fija</span>}
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'source',
        header: 'Llegó por',
        accessorFn: (l) => labelOf(LEAD_SOURCE_LABELS, l.source),
        cell: ({ row: { original: l } }) => (
          <div>
            {labelOf(LEAD_SOURCE_LABELS, l.source)}
            {l.origin && <span className="cf-table__sub">{l.origin}</span>}
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'created_at',
        header: 'Llegó',
        accessorFn: (l) => l.created_at,
        cell: ({ row: { original: l } }) => (
          <span className="cf-mono whitespace-nowrap">
            {formatArrival(l.created_at, now)}
            <span className="cf-table__sub">{timeAgo(l.created_at, now)}</span>
          </span>
        ),
        meta: { type: 'date' },
      },
      {
        id: 'status',
        header: 'Estado',
        accessorFn: (l) => l.status,
        cell: ({ row: { original: l } }) =>
          isStale(l, now) ? (
            <span className="cf-badge cf-badge--vencido">Sin contactar</span>
          ) : (
            <div>
              <StatusBadge kind="lead" value={l.status} />
              {l.status === 'descartado' && l.discard_reason && <span className="cf-table__sub">{l.discard_reason}</span>}
            </div>
          ),
        meta: { type: 'text' },
      },
      {
        id: 'assigned',
        header: 'Lo atiende',
        accessorFn: (l) => l.assigned_to_name ?? '',
        cell: ({ row: { original: l } }) =>
          l.assigned_to_name ? <span className="text-forest-900">{l.assigned_to_name}</span> : <span className="text-sage-600">—</span>,
        meta: { type: 'text' },
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Acciones</span>,
        cell: ({ row: { original: l } }) => {
          const open = l.status === 'nuevo' || l.status === 'contactado';
          const wa = open ? whatsappUrl(l.phone) : null;
          return (
            <div className="flex flex-wrap justify-end gap-1 whitespace-nowrap">
              {wa && <a href={wa} target="_blank" rel="noopener noreferrer" className="cf-btn cf-btn--ghost cf-btn--sm">WhatsApp</a>}
              {canManage && l.status === 'nuevo' && (
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={contactPending} onClick={() => actions.onContact(l)}>Marcar contactado</button>
              )}
              {canManage && open && (
                <>
                  <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => actions.onAssign(l)}>Asignar</button>
                  <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => actions.onDiscard(l)}>Descartar</button>
                </>
              )}
              {canCreateSale && open && (
                <Link href={`/constructora/sales/new?lead=${encodeURIComponent(l.id)}`} className="cf-btn cf-btn--secondary cf-btn--sm">Iniciar venta</Link>
              )}
              {canViewSale && l.status === 'convertido' && l.sale && (
                <Link href={`/constructora/sales/${encodeURIComponent(l.sale)}`} className="cf-btn cf-btn--secondary cf-btn--sm">Ver venta</Link>
              )}
            </div>
          );
        },
        meta: { sortable: false },
      },
    ],
    [now, canManage, canCreateSale, canViewSale, actions, contactPending],
  );

  return (
    <div className="relative overflow-x-auto">
      <DataTable
        columns={columns}
        data={leads}
        initialSort={{ id: 'created_at', desc: true }}
        empty={<p className="py-4 text-center text-[13px] text-sage-600">No hay prospectos en esta vista.</p>}
      />
    </div>
  );
}
