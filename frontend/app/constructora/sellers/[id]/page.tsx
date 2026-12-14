import { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DataTable } from '@/components/ui/data-table';
import { CommissionsTable, type CommissionActions } from '@/components/constructora/CommissionsTable';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { KpiStrip, type KpiItem } from '@/components/constructora/KpiStrip';
import { SalesTable } from '@/components/constructora/SalesTable';
import { SellerAvatar } from '@/components/constructora/SellerAvatar';
import { ID_LABELS, SellerDialog } from '@/components/constructora/SellerDialog';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { UnitCell } from '@/components/constructora/UnitCell';
import { useCommissions, useCommissionsSummary, useLeads, useSales, useSellers } from '@/hooks/useConstructora';
import { formatShortDate, localIsoDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import { SELLER_KIND_LABELS } from '@/lib/constructora/labels';
import { useModulesState } from '@/lib/modules';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import type { Lead, Seller } from '@/types/constructora';

const PAGE = { page_size: 100 };
const NO_ACTIONS: CommissionActions = { onAmount: () => {}, onEarn: () => {}, onPay: () => {}, onCancel: () => {} };
const NONE: ReadonlySet<string> = new Set();
const ACCOUNT_TYPES: Record<string, string> = { ahorros: 'Ahorros', corriente: 'Corriente' };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 py-2.5">
      <dt className="font-mono text-[10px] uppercase tracking-widest text-sage-600">{label}</dt>
      <dd className="mt-1 min-w-0 break-words text-forest-900">{children}</dd>
    </div>
  );
}

const dash = <span className="text-sage-600">—</span>;

function Ficha({ seller, canEdit, onEdit }: { seller: Seller; canEdit: boolean; onEdit: () => void }) {
  return (
    <section className="cf-card" style={{ padding: 22 }} aria-labelledby="sf-t">
      <div className="flex items-center justify-between gap-3">
        <h2 id="sf-t" className="font-mono text-[10px] uppercase tracking-widest text-forest-900">Ficha</h2>
        {canEdit && <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={onEdit}>Editar ficha</button>}
      </div>
      <dl className="mt-3 grid gap-x-8 border-t border-forest-900/[0.06] pt-1 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
        <Row label="Tipo">{SELLER_KIND_LABELS[seller.kind]}</Row>
        <Row label="Acceso">{seller.has_access ? 'Entra al sistema' : seller.user === null ? 'No entra al sistema' : 'Usuario inactivo'}</Row>
        <Row label="Correo">{seller.email || dash}</Row>
        {canEdit ? (
          <>
            <Row label="Documento">{seller.id_number ? <><span className="text-sage-600">{ID_LABELS[seller.id_type] ?? ''} </span><span className="cf-mono">{seller.id_number}</span></> : dash}</Row>
            <Row label="Teléfono">{seller.phone ? <span className="cf-mono">{seller.phone}</span> : dash}</Row>
            <Row label="Dirección">{seller.address || dash}</Row>
            <Row label="Cuenta">
              {seller.bank_account_number
                ? <>{seller.bank_name}{seller.bank_account_type ? ` · ${ACCOUNT_TYPES[seller.bank_account_type]}` : ''}<span className="cf-mono block">{seller.bank_account_number}</span></>
                : dash}
            </Row>
          </>
        ) : null}
        <Row label="Notas">{seller.notes || dash}</Row>
      </dl>
      {!canEdit && <p className="mt-3 text-[12px] text-sage-600">El documento, el contacto y la cuenta sólo los ve quien administra el módulo.</p>}
    </section>
  );
}

function LeadsOf({ leads }: { leads: Lead[] }) {
  const columns = useMemo<ColumnDef<Lead, unknown>[]>(() => [
    { id: 'name', header: 'Prospecto', accessorFn: (l) => l.name, cell: ({ row: { original: l } }) => <div><span className="block font-medium text-forest-900">{l.name}</span><span className="cf-table__sub cf-mono">{l.phone}</span></div>, meta: { type: 'text' } },
    { id: 'project', header: 'Proyecto / unidad', accessorFn: (l) => `${l.project_name} ${l.unit_label ?? ''}`, cell: ({ row: { original: l } }) => <UnitCell project={l.project} projectName={l.project_name} unit={l.unit} unitLabel={l.unit_label} />, meta: { type: 'text' } },
    { id: 'created', header: 'Llegó', accessorFn: (l) => l.created_at, cell: ({ row: { original: l } }) => <span className="cf-mono whitespace-nowrap">{formatShortDate(localIsoDate(Date.parse(l.created_at)))}</span>, meta: { type: 'date' } },
    { id: 'status', header: 'Estado', accessorFn: (l) => l.status, cell: ({ row: { original: l } }) => <StatusBadge kind="lead" value={l.status} />, meta: { type: 'text' } },
  ], []);
  return (
    <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
      <DataTable columns={columns} data={leads} initialSort={{ id: 'created', desc: true }} empty={<p className="py-4 text-center text-[13px] text-sage-600">No tiene prospectos asignados.</p>} />
    </div>
  );
}

function Section({ id, title, count, link, children }: { id: string; title: string; count?: number; link?: { href: string; label: string }; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <h2 id={id} className="cf-sec__title" style={{ fontSize: 18 }}>
          {title}{count !== undefined && <span className="cf-mono ml-2 text-[13px] font-normal text-sage-600">{count}</span>}
        </h2>
        {link && <Link href={link.href} className="text-[13px] text-forest-900 underline decoration-forest-900/25 underline-offset-4">{link.label}</Link>}
      </div>
      {children}
    </section>
  );
}

function SellerBody({ seller }: { seller: Seller }) {
  const can = useCan();
  const canEdit = can('constructora.settings');
  const canCommissions = can('constructora.commissions.view');
  // Los prospectos se asignan a usuarios: sólo los tiene un vendedor que entra al sistema.
  const canLeads = can('constructora.leads.view') && seller.user !== null;
  const [editing, setEditing] = useState(false);
  const salesQ = useSales({ seller: seller.id, ordering: '-reservation_date', ...PAGE });
  const commissionsQ = useCommissions({ seller: seller.id, ...PAGE }, { enabled: canCommissions });
  const summaryQ = useCommissionsSummary({ seller: seller.id }, { enabled: canCommissions });
  const leadsQ = useLeads({ assigned_to: seller.user ?? undefined, ...PAGE }, { enabled: canLeads });
  const now = useMemo(() => Date.now(), [salesQ.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/purity
  const sales = salesQ.data?.results ?? [];
  const commissions = commissionsQ.data?.results ?? [];
  const leads = leadsQ.data?.results ?? [];

  const kpis: KpiItem[] = [
    { label: 'Ventas vigentes', value: seller.active_sales, hint: `${salesQ.data?.count ?? sales.length} en total` },
  ];
  if (canCommissions) {
    const rows = (summaryQ.data ?? []).filter((r) => r.seller === seller.id);
    if (rows.length === 0) {
      kpis.push({ label: 'Comisión por pagar', value: '—' }, { label: 'Comisión pagada', value: '—' });
    }
    for (const r of rows) {
      const tag = rows.length > 1 ? ` (${r.currency === 'USD' ? 'US$' : 'RD$'})` : '';
      kpis.push(
        { label: `Comisión por pagar${tag}`, value: r.ganada.amount, currency: r.currency, hint: `${r.ganada.count} ganadas · ${r.pendiente.count} pendientes` },
        { label: `Comisión pagada${tag}`, value: r.pagada.amount, currency: r.currency, hint: `${r.pagada.count} ${r.pagada.count === 1 ? 'pago' : 'pagos'}` },
      );
    }
  }
  if (canLeads) kpis.push({ label: 'Prospectos asignados', value: leadsQ.data?.count ?? leads.length });

  return (
    <>
      <div className="mt-8"><KpiStrip items={kpis} /></div>
      {/* La ficha va arriba a todo el ancho: las tablas necesitan el ancho completo para no pedir barra horizontal. */}
      <div className="mt-10 space-y-10">
        <Ficha seller={seller} canEdit={canEdit} onEdit={() => setEditing(true)} />
        <div className="min-w-0 space-y-10">
          <Section id="sv-t" title="Ventas" count={salesQ.data?.count}>
            {salesQ.error
              ? <p className="cf-error" role="alert">{constructoraError(salesQ.error, 'No se pudieron cargar las ventas.')}</p>
              : sales.length === 0
                ? <p className="rounded border border-dashed border-forest-900/25 px-5 py-6 text-[13px] text-sage-600">{salesQ.isLoading ? 'Cargando…' : 'Todavía no tiene ventas.'}</p>
                : <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white"><SalesTable sales={sales} today={localIsoDate(now)} compact /></div>}
          </Section>
          {canCommissions && (
            <Section id="sc-t" title="Comisiones" count={commissionsQ.data?.count} link={{ href: `/constructora/commissions?seller=${seller.id}`, label: 'Gestionar en Comisiones' }}>
              {commissionsQ.error
                ? <p className="cf-error" role="alert">{constructoraError(commissionsQ.error, 'No se pudieron cargar las comisiones.')}</p>
                : (
                  <div className="rounded border border-forest-900/10 bg-white">
                    <CommissionsTable commissions={commissions} canManage={false} canViewSale payReady={false} busy={false} selected={NONE} onToggle={() => {}} onToggleAll={() => {}} actions={NO_ACTIONS} compact />
                  </div>
                )}
            </Section>
          )}
          {canLeads && (
            <Section id="sl-t" title="Prospectos asignados" count={leadsQ.data?.count} link={{ href: '/constructora/leads', label: 'Ver Prospectos' }}>
              {leadsQ.error
                ? <p className="cf-error" role="alert">{constructoraError(leadsQ.error, 'No se pudieron cargar los prospectos.')}</p>
                : <LeadsOf leads={leads} />}
            </Section>
          )}
        </div>
      </div>
      {editing && <SellerDialog seller={seller} onClose={() => setEditing(false)} />}
    </>
  );
}

export default function SellerDetailPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const { modules, pending } = useModulesState();
  const ready = !pending && modules.includes('constructora') && can('constructora.sales.view');
  const sellersQ = useSellers({ enabled: ready });
  const seller = sellersQ.data?.find((s) => s.id === id);
  return (
    <ConstructoraPage
      permission="constructora.sales.view"
      eyebrow="Constructora — Vendedores"
      title={
        seller ? (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <SellerAvatar name={seller.name} photo={seller.photo} size={56} />
            <span>{seller.name}</span>
            <span className="cf-badge cf-badge--inactivo">{SELLER_KIND_LABELS[seller.kind]}</span>
            {!seller.is_active && <span className="cf-badge cf-badge--vencido">ya no vende</span>}
          </span>
        ) : 'Vendedor'
      }
      actions={<Link href="/constructora/sellers" className="cf-btn cf-btn--secondary">Todos los vendedores</Link>}
    >
      {sellersQ.error ? (
        <Alert variant="destructive"><AlertDescription>{constructoraError(sellersQ.error, 'No se pudo cargar el vendedor.')}</AlertDescription></Alert>
      ) : !sellersQ.data ? (
        <p role="status" aria-busy="true">Cargando…</p>
      ) : !seller ? (
        <Alert variant="destructive"><AlertDescription>El vendedor no existe.</AlertDescription></Alert>
      ) : (
        <SellerBody seller={seller} />
      )}
    </ConstructoraPage>
  );
}
