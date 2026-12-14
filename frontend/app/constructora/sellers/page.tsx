import { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DataTable } from '@/components/ui/data-table';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { KpiStrip } from '@/components/constructora/KpiStrip';
import { MoneyText } from '@/components/constructora/MoneyText';
import { SellerAvatar } from '@/components/constructora/SellerAvatar';
import { ID_LABELS, SellerDialog } from '@/components/constructora/SellerDialog';
import { useCommissionsSummary, useSellers } from '@/hooks/useConstructora';
import { constructoraError } from '@/lib/constructora/errors';
import { SELLER_KIND_LABELS } from '@/lib/constructora/labels';
import { useRouter } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import type { CommissionSummaryRow, Seller } from '@/types/constructora';

function SellersBody({ adding, onAdded }: { adding: boolean; onAdded: () => void }) {
  const router = useRouter();
  const can = useCan();
  const canEdit = can('constructora.settings');
  const canCommissions = can('constructora.commissions.view');
  const sellersQ = useSellers();
  const summaryQ = useCommissionsSummary(undefined, { enabled: canCommissions });
  const [editing, setEditing] = useState<Seller | null>(null);
  const sellers = useMemo(() => sellersQ.data ?? [], [sellersQ.data]);
  const owed = useMemo(() => {
    const map = new Map<string, CommissionSummaryRow[]>();
    for (const row of summaryQ.data ?? []) map.set(row.seller, [...(map.get(row.seller) ?? []), row]);
    return map;
  }, [summaryQ.data]);

  const columns = useMemo<ColumnDef<Seller, unknown>[]>(() => {
    const cols: ColumnDef<Seller, unknown>[] = [
      {
        id: 'name', header: 'Vendedor', accessorFn: (s) => s.name,
        cell: ({ row: { original: s } }) => (
          <div className="flex items-center gap-3">
            <SellerAvatar name={s.name} photo={s.photo} size={36} />
            <div className="min-w-0">
              <Link href={`/constructora/sellers/${s.id}`} className="block font-medium text-forest-900 hover:underline">{s.name}</Link>
              <span className="cf-table__sub">{!s.is_active ? 'ya no vende' : s.email || 'sin correo'}</span>
            </div>
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'kind', header: 'Tipo', accessorFn: (s) => SELLER_KIND_LABELS[s.kind],
        cell: ({ row: { original: s } }) => (
          <div>
            <span className="cf-badge cf-badge--inactivo">{SELLER_KIND_LABELS[s.kind]}</span>
            {!s.has_access && <span className="cf-table__sub whitespace-nowrap">no entra al sistema</span>}
          </div>
        ),
        meta: { type: 'text' },
      },
    ];
    if (canEdit) {
      cols.push(
        {
          id: 'doc', header: 'Documento', accessorFn: (s) => s.id_number,
          cell: ({ row: { original: s } }) => (
            s.id_number
              ? <div><span className="cf-mono">{s.id_number}</span><span className="cf-table__sub">{ID_LABELS[s.id_type] ?? ''}</span></div>
              : <span className="text-sage-600">sin documento</span>
          ),
          meta: { type: 'text' },
        },
        {
          id: 'phone', header: 'Teléfono', accessorFn: (s) => s.phone,
          cell: ({ row: { original: s } }) => (s.phone ? <span className="cf-mono whitespace-nowrap">{s.phone}</span> : <span className="text-sage-600">—</span>),
          meta: { type: 'text' },
        },
      );
    }
    cols.push({
      id: 'active_sales', header: 'Ventas vigentes', accessorFn: (s) => s.active_sales,
      cell: ({ row }) => <span className="cf-mono">{row.original.active_sales}</span>, meta: { type: 'num' },
    });
    if (canCommissions) {
      cols.push({
        id: 'owed', header: 'Comisión por pagar',
        accessorFn: (s) => (owed.get(s.id) ?? []).reduce((sum, r) => sum + Number(r.ganada.amount), 0),
        cell: ({ row: { original: s } }) => {
          const rows = (owed.get(s.id) ?? []).filter((r) => Number(r.ganada.amount) > 0);
          if (rows.length === 0) return <span className="text-sage-600">—</span>;
          return <div>{rows.map((r) => <MoneyText key={r.currency} amount={r.ganada.amount} currency={r.currency} className="block" />)}</div>;
        },
        meta: { type: 'num' },
      });
    }
    cols.push({
      id: 'actions', header: () => <span className="sr-only">Acciones</span>, meta: { sortable: false },
      cell: ({ row: { original: s } }) => (
        <div className="flex justify-end gap-1 whitespace-nowrap">
          <Link href={`/constructora/sellers/${s.id}`} className="cf-btn cf-btn--secondary cf-btn--sm" aria-label={`Ver ${s.name}`}>Ver</Link>
          {canEdit && <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" aria-label={`Editar ${s.name}`} onClick={() => setEditing(s)}>Editar ficha</button>}
        </div>
      ),
    });
    return cols;
  }, [canEdit, canCommissions, owed]);

  if (sellersQ.error) {
    return <Alert variant="destructive"><AlertDescription>{constructoraError(sellersQ.error, 'No se pudo cargar la lista de vendedores.')}</AlertDescription></Alert>;
  }

  const externos = sellers.filter((s) => s.kind === 'externo').length;
  return (
    <>
      <div className="mt-8">
        <KpiStrip items={[
          { label: 'Vendedores', value: sellers.length, hint: `${sellers.filter((s) => !s.is_active).length} inactivos` },
          { label: 'De la oficina', value: sellers.length - externos },
          { label: 'Externos', value: externos },
          { label: 'Ventas vigentes', value: sellers.reduce((sum, s) => sum + s.active_sales, 0) },
        ]} />
      </div>
      <div className="relative mt-10 cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
        <DataTable
          columns={columns}
          data={sellers}
          initialSort={{ id: 'name', desc: false }}
          empty={<p className="py-4 text-center text-[13px] text-sage-600">{sellersQ.isLoading ? 'Cargando…' : 'No hay vendedores.'}</p>}
        />
      </div>
      <p className="mt-3 text-[12px] text-sage-600">
        Un vendedor puede ser alguien del equipo o alguien de fuera que no entra al sistema. Quien registra una venta sin elegir vendedor queda como vendedor de esa venta.
      </p>
      {editing && <SellerDialog key={editing.id} seller={editing} onClose={() => setEditing(null)} />}
      {adding && <SellerDialog onClose={onAdded} onCreated={(s) => router.push(`/constructora/sellers/${s.id}`)} />}
    </>
  );
}

export default function SellersPage() {
  const can = useCan();
  const [adding, setAdding] = useState(false);
  return (
    <ConstructoraPage
      permission="constructora.sales.view"
      eyebrow="Constructora"
      title="Vendedores"
      description="Quién vende: su ficha, sus ventas, sus prospectos y lo que se le debe de comisión."
      actions={can('constructora.settings') ? <button type="button" className="cf-btn cf-btn--primary" onClick={() => setAdding(true)}>Agregar vendedor</button> : undefined}
    >
      <SellersBody adding={adding} onAdded={() => setAdding(false)} />
    </ConstructoraPage>
  );
}
