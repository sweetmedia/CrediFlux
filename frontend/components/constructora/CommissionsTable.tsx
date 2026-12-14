import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { CommissionReceiptButton } from '@/components/constructora/CommissionReceiptButton';
import { MoneyText } from '@/components/constructora/MoneyText';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { UnitCell } from '@/components/constructora/UnitCell';
import { DataTable } from '@/components/ui/data-table';
import Link from '@/lib/navigation/link';
import { ruleLabel } from '@/lib/constructora/commissions';
import { formatShortDate, localIsoDate } from '@/lib/constructora/dates';
import { SELLER_KIND_LABELS } from '@/lib/constructora/labels';
import type { Commission } from '@/types/constructora';

export interface CommissionActions {
  onAmount: (c: Commission) => void;
  onEarn: (c: Commission) => void;
  onPay: (c: Commission) => void;
  onCancel: (c: Commission) => void;
}

interface CommissionsTableProps {
  commissions: Commission[];
  /** Con `commissions.manage`: aparecen la columna de selección y la de acciones. */
  canManage: boolean;
  canViewSale: boolean;
  /** Sin las reglas del tenant no se sabe si el pago pide código: «Pagar» y la selección esperan. */
  payReady: boolean;
  busy: boolean;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[], on: boolean) => void;
  /** Estable entre renderizados (el memo de columnas depende de él). */
  actions: CommissionActions;
  /** Ficha del vendedor: sin las columnas del vendedor (ya se sabe quién es) y la regla bajo el monto, para que quepa. */
  compact?: boolean;
}

const WHEN: Record<Commission['earned_on'], string> = {
  al_firmar: 'se gana al firmar',
  al_saldar_inicial: 'se gana al saldar el inicial',
  manual: 'se marca ganada a mano',
};

/** Fecha local de un instante del servidor. */
const dayOf = (iso: string | null) => (iso ? formatShortDate(localIsoDate(Date.parse(iso))) : '');

function statusNote(c: Commission): string {
  if (c.status === 'ganada') return `ganada ${dayOf(c.earned_at)}`.trim();
  if (c.status === 'pagada') return [formatShortDate(c.paid_at), c.paid_reference].filter(Boolean).join(' · ');
  if (c.status === 'cancelada') return c.cancel_reason;
  return WHEN[c.earned_on];
}

/**
 * Tabla de comisiones. Sólo las `ganada` se pueden marcar para pagar en lote; las acciones
 * (cambiar monto, marcar ganada, pagar, cancelar) existen sólo con `commissions.manage`.
 */
export function CommissionsTable({ commissions, canManage, canViewSale, payReady, busy, selected, onToggle, onToggleAll, actions, compact = false }: CommissionsTableProps) {
  const earnedIds = useMemo(() => commissions.filter((c) => c.status === 'ganada').map((c) => c.id), [commissions]);
  const allOn = earnedIds.length > 0 && earnedIds.every((id) => selected.has(id));

  const columns = useMemo<ColumnDef<Commission, unknown>[]>(() => {
    const cols: ColumnDef<Commission, unknown>[] = [];
    if (canManage) {
      cols.push({
        id: 'select',
        header: () => (
          <input
            type="checkbox"
            aria-label="Marcar todas las ganadas"
            checked={allOn}
            disabled={!payReady || earnedIds.length === 0}
            onChange={(e) => onToggleAll(earnedIds, e.target.checked)}
          />
        ),
        cell: ({ row: { original: c } }) =>
          c.status === 'ganada' ? (
            <input
              type="checkbox"
              aria-label={`Marcar la comisión de la venta ${c.sale_number}`}
              checked={selected.has(c.id)}
              disabled={!payReady}
              onChange={() => onToggle(c.id)}
            />
          ) : null,
        meta: { sortable: false },
      });
    }
    cols.push(
      {
        id: 'seller',
        header: 'Vendedor',
        accessorFn: (c) => c.seller_name,
        cell: ({ row: { original: c } }) => <span className="block font-medium text-forest-900">{c.seller_name}</span>,
        meta: { type: 'text' },
      },
      {
        id: 'seller_kind',
        header: 'Tipo',
        accessorFn: (c) => c.seller_kind,
        cell: ({ row: { original: c } }) => <span className="cf-badge cf-badge--inactivo">{SELLER_KIND_LABELS[c.seller_kind] ?? c.seller_kind}</span>,
        meta: { type: 'text' },
      },
      {
        id: 'buyer',
        header: 'Comprador',
        accessorFn: (c) => c.customer_name,
        cell: ({ row: { original: c } }) => (
          <div>
            {canViewSale ? (
              <Link href={`/constructora/sales/${encodeURIComponent(c.sale)}`} className="block font-medium text-forest-900 hover:underline">{c.customer_name}</Link>
            ) : (
              <span className="block font-medium text-forest-900">{c.customer_name}</span>
            )}
            <span className="cf-table__sub cf-mono">{c.sale_number}</span>
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'unit',
        header: 'Proyecto / unidad',
        accessorFn: (c) => `${c.project_name} ${c.unit_label}`,
        cell: ({ row: { original: c } }) => <UnitCell project={c.project} projectName={c.project_name} unit={c.unit} unitLabel={c.unit_label} />,
        meta: { type: 'text' },
      },
      {
        id: 'base',
        header: 'Precio',
        accessorFn: (c) => Number(c.base),
        cell: ({ row: { original: c } }) => <MoneyText amount={c.base} currency={c.currency} />,
        meta: { type: 'num' },
      },
      {
        id: 'rule',
        header: 'Regla',
        accessorFn: (c) => ruleLabel(c),
        cell: ({ row: { original: c } }) => <span className="cf-mono">{ruleLabel(c)}</span>,
        meta: { type: 'text' },
      },
      {
        id: 'amount',
        header: 'Comisión',
        accessorFn: (c) => Number(c.amount),
        cell: ({ row: { original: c } }) => (
          <div>
            <MoneyText amount={c.amount} currency={c.currency} className="font-medium" />
            {compact && <span className="cf-table__sub cf-mono">{ruleLabel(c)}</span>}
            {c.amount_edited && <span className="cf-table__sub">monto cambiado</span>}
          </div>
        ),
        meta: { type: 'num' },
      },
      {
        id: 'status',
        header: 'Estado',
        accessorFn: (c) => c.status,
        cell: ({ row: { original: c } }) => (
          <div>
            <StatusBadge kind="commission" value={c.status} />
            <span className="cf-table__sub">{statusNote(c)}</span>
          </div>
        ),
        meta: { type: 'text' },
      },
    );
    {
      cols.push({
        id: 'actions',
        header: () => <span className="sr-only">Acciones</span>,
        cell: ({ row: { original: c } }) => {
          const open = canManage && (c.status === 'pendiente' || c.status === 'ganada');
          return (
            <div className="flex flex-wrap justify-end gap-1 whitespace-nowrap">
              {c.status === 'pagada' && <CommissionReceiptButton commissionId={c.id} label={`Comprobante de la comisión de la venta ${c.sale_number}`} />}
              {open && <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={busy} onClick={() => actions.onAmount(c)}>Cambiar monto</button>}
              {open && c.status === 'pendiente' && c.earned_on === 'manual' && (
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={busy} onClick={() => actions.onEarn(c)}>Marcar ganada</button>
              )}
              {open && c.status === 'ganada' && (
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={busy || !payReady} onClick={() => actions.onPay(c)}>Pagar</button>
              )}
              {open && <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={busy} onClick={() => actions.onCancel(c)}>Cancelar</button>}
            </div>
          );
        },
        meta: { sortable: false },
      });
    }
    return compact ? cols.filter((c) => !['seller', 'seller_kind', 'rule'].includes(c.id as string)) : cols;
  }, [compact, canManage, canViewSale, payReady, busy, selected, allOn, earnedIds, onToggle, onToggleAll, actions]);

  return (
    <div className="relative overflow-x-auto">
      <DataTable
        columns={columns}
        data={commissions}
        initialSort={{ id: 'status', desc: false }}
        empty={<p className="py-4 text-center text-[13px] text-sage-600">No hay comisiones en esta vista.</p>}
      />
    </div>
  );
}
