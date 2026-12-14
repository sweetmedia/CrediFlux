import { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { CommissionAmountDialog, CommissionCancelDialog } from '@/components/constructora/CommissionAmountDialog';
import { CommissionsTable, type CommissionActions } from '@/components/constructora/CommissionsTable';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { KpiStrip } from '@/components/constructora/KpiStrip';
import { PayCommissionDialog, type CommissionPayResult } from '@/components/constructora/PayCommissionDialog';
import { ProjectSelect } from '@/components/constructora/ProjectSelect';
import { SellerSelect } from '@/components/constructora/SellerSelect';
import { useCommissions, useCommissionsSummary, useConstructoraMutation, useRules } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { downloadFile } from '@/lib/api/download';
import { currenciesOf, kpiSets } from '@/lib/constructora/commissions';
import { constructoraError } from '@/lib/constructora/errors';
import { COMMISSION_STATUS_LABELS } from '@/lib/constructora/labels';
import { currencySymbol, formatMoneyIn, fromCents, toCents } from '@/lib/constructora/money';
import { useSearchParams } from '@/lib/navigation';
import { useCan } from '@/lib/permissions';
import type {
  Commission, CommissionStatus, CommissionsParams, SellerKind,
} from '@/types/constructora';

type Tab = '' | CommissionStatus;
const TABS: Tab[] = ['', 'ganada', 'pendiente', 'pagada', 'cancelada'];

interface Filters {
  project: string;
  seller: number | null;
  kind: '' | SellerKind;
  from: string;
  to: string;
  status: Tab;
}
const NO_FILTERS: Filters = { project: '', seller: null, kind: '', from: '', to: '', status: '' };

/** El servidor paga de 1 a 100 comisiones por lote. */
const MAX_BATCH = 100;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function CommissionsContent({ canManage, canViewSale }: { canManage: boolean; canViewSale: boolean }) {
  // `?seller=<id>` (desde la ficha del vendedor) abre la lista ya filtrada.
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => {
    const seller = Number(params.get('seller'));
    return Number.isInteger(seller) && seller > 0 ? { ...NO_FILTERS, seller } : NO_FILTERS;
  });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [paying, setPaying] = useState<Commission[] | null>(null);
  const [amountOf, setAmountOf] = useState<Commission | null>(null);
  const [cancelOf, setCancelOf] = useState<Commission | null>(null);
  const [stale, setStale] = useState<number | null | undefined>(undefined);
  const [paid, setPaid] = useState<CommissionPayResult | null>(null);
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);

  // Cambiar un filtro vacía la selección: lo marcado ya no tiene por qué seguir a la vista.
  const update = useCallback((patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setSelected(new Set());
    setStale(undefined);
  }, []);

  const rulesQ = useRules({ enabled: canManage });
  // Sin las reglas no se sabe si el pago pide código, y nunca se ofrece pagar sin él cuando lo pide.
  const payReady = canManage && rulesQ.isSuccess;

  // Con el rango al revés no se manda ninguna de las dos fechas: el servidor devolvería una lista vacía.
  const badRange = !!filters.from && !!filters.to && filters.from > filters.to;
  const narrowing: CommissionsParams = {
    ...(filters.project ? { project: filters.project } : {}),
    ...(filters.seller !== null ? { seller: filters.seller } : {}),
    ...(filters.kind ? { seller_kind: filters.kind } : {}),
    ...(filters.from && !badRange ? { from: filters.from } : {}),
    ...(filters.to && !badRange ? { to: filters.to } : {}),
  };
  const base: CommissionsParams = { page_size: 500, ...narrowing };
  const summaryQ = useCommissionsSummary(narrowing);
  const allQ = useCommissions(base);
  const narrowed = filters.status !== '';
  const statusQ = useCommissions({ ...base, ...(narrowed ? { status: filters.status as CommissionStatus } : {}) }, { enabled: narrowed });
  const tableQ = narrowed ? statusQ : allQ;

  const all: Commission[] = allQ.data?.results ?? [];
  const rows = useMemo<Commission[]>(() => tableQ.data?.results ?? [], [tableQ.data]);
  const total = tableQ.data?.count ?? 0;
  const partial = !!allQ.data && allQ.data.count > all.length;
  const plus = partial ? '+' : '';

  const kpiRows = summaryQ.data;
  const sets = useMemo(() => (kpiRows ? kpiSets(kpiRows) : []), [kpiRows]);

  // Lo marcado que sigue a la vista y puede pagarse: nunca sobrevive a un filtro que lo esconde.
  const chosen = useMemo(() => rows.filter((c) => c.status === 'ganada' && selected.has(c.id)), [rows, selected]);
  const chosenCurrencies = currenciesOf(chosen);
  const mixed = chosenCurrencies.length > 1;
  const tooMany = chosen.length > MAX_BATCH;
  const chosenTotal = !mixed && chosen.length > 0 ? formatMoneyIn(fromCents(chosen.reduce((t, c) => t + toCents(c.amount), 0)), chosenCurrencies[0]) : null;

  const earn = useConstructoraMutation((id: string) => constructoraAPI.earnCommission(id));
  const { mutate: earnNow } = earn;
  const toggle = useCallback((id: string) => setSelected((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const toggleAll = useCallback((ids: string[], on: boolean) => setSelected(on ? new Set(ids) : new Set()), []);
  const actions = useMemo<CommissionActions>(
    () => ({
      onAmount: setAmountOf,
      onCancel: setCancelOf,
      onPay: (c) => setPaying([c]),
      onEarn: (c) =>
        earnNow(c.id, {
          onSuccess: () => toast.success('Comisión marcada como ganada'),
          onError: (err) => toast.error(constructoraError(err, 'No se pudo marcar la comisión como ganada.')),
        }),
    }),
    [earnNow],
  );

  async function exportCsv() {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      await downloadFile(
        constructoraAPI.commissionsExportUrl(),
        { ...(narrowing as Record<string, string | number>), ...(narrowed ? { status: filters.status } : {}) },
        'comisiones.csv',
      );
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo exportar las comisiones.'));
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }

  const error = allQ.error ?? (narrowed ? statusQ.error : null);

  return (
    <>
      {summaryQ.error ? (
        <Alert variant="destructive"><AlertDescription>{constructoraError(summaryQ.error, 'No se pudo cargar el resumen de comisiones.')}</AlertDescription></Alert>
      ) : (
        <div data-testid="kpis" className="space-y-4">
          {sets.map((items) => <KpiStrip key={items[0].label} items={items} />)}
        </div>
      )}

      {paid && (
        <Alert role="status" className="mt-6">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {paid.paid === 1 ? 'Se pagó 1 comisión' : `Se pagaron ${paid.paid} comisiones`} por <span className="font-mono tabular-nums">{formatMoneyIn(paid.total, paid.currency)}</span>.
            </span>
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setPaid(null)}>Cerrar</button>
          </AlertDescription>
        </Alert>
      )}
      {stale !== undefined && (
        <Alert variant="destructive" role="status" className="mt-6">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {stale === null ? 'Algunas de las comisiones marcadas' : `${stale} de las comisiones marcadas`} ya no se podían pagar. La lista se actualizó; revisa la selección y vuelve a pagar.
            </span>
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setStale(undefined)}>Cerrar</button>
          </AlertDescription>
        </Alert>
      )}
      {canManage && rulesQ.isError && (
        <Alert variant="destructive" className="mt-6"><AlertDescription>{constructoraError(rulesQ.error, 'No se pudieron cargar las reglas de la empresa.')} Pagar comisiones queda deshabilitado hasta que carguen.</AlertDescription></Alert>
      )}

      <section className="mt-10" aria-labelledby="cm-t">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <h2 id="cm-t" className="cf-sec__title" style={{ fontSize: 18 }}>Por venta</h2>
          <div className="cf-tabs cf-tabs--line" role="tablist" aria-label="Estado de la comisión">
            {TABS.map((t) => (
              <button key={t || 'todas'} type="button" role="tab" aria-selected={filters.status === t} className={`cf-tab${filters.status === t ? ' active' : ''}`} onClick={() => update({ status: t })}>
                {t ? `${COMMISSION_STATUS_LABELS[t]}s` : 'Todas'}{' '}
                <span className="cf-tab__count">{t ? all.filter((c) => c.status === t).length : all.length}{plus}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <ProjectSelect id="cm-project" label="Proyecto" allLabel="Todos los proyectos" value={filters.project} onChange={(project) => update({ project })} />
          <SellerSelect id="cm-seller" filter={{ label: 'Vendedor', emptyLabel: 'Todos los vendedores' }} value={filters.seller} onChange={(seller) => update({ seller })} />
          <div className="cf-field">
            <label className="cf-label" htmlFor="cm-kind">Tipo de vendedor</label>
            <select id="cm-kind" className="cf-select-line" value={filters.kind} onChange={(e) => update({ kind: e.target.value as '' | SellerKind })}>
              <option value="">Externos y de oficina</option>
              <option value="externo">Externos</option>
              <option value="oficina">De oficina</option>
            </select>
          </div>
          <fieldset className="cf-field">
            <legend className="cf-label">Ventas separadas entre</legend>
            <div className="flex items-center gap-2">
              <input type="date" aria-label="Desde" className="cf-input" value={filters.from} max={filters.to || undefined} onChange={(e) => update({ from: e.target.value })} />
              <span className="text-[13px] text-sage-600">y</span>
              <input type="date" aria-label="Hasta" className="cf-input" value={filters.to} min={filters.from || undefined} onChange={(e) => update({ to: e.target.value })} />
            </div>
            <div className="cf-hint">Por la fecha en que se separó la venta, no por cuándo se ganó o se pagó la comisión.</div>
            {badRange && <p className="cf-error" role="alert">La fecha inicial es posterior a la final.</p>}
          </fieldset>
        </div>

        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-[13px] text-sage-600" aria-live="polite">
            {canManage && chosen.length > 0 && !mixed && !tooMany && <>Marcadas: {plural(chosen.length, 'comisión ganada', 'comisiones ganadas')} · <span className="font-mono tabular-nums text-forest-900">{chosenTotal}</span></>}
            {canManage && tooMany && <span role="alert">Se pagan como máximo {MAX_BATCH} comisiones por lote; hay {chosen.length} marcadas.</span>}
            {canManage && mixed && <span role="alert">La selección mezcla {chosenCurrencies.map(currencySymbol).join(' y ')}: paga cada moneda por separado.</span>}
          </div>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void exportCsv()} disabled={exporting || badRange}>
              {exporting ? 'Exportando…' : 'Exportar'}
            </button>
            {canManage && (
              <button type="button" className="cf-btn cf-btn--primary" disabled={!payReady || chosen.length === 0 || mixed || tooMany} onClick={() => { setStale(undefined); setPaying(chosen); }}>
                Pagar las ganadas{chosen.length > 0 ? ` (${chosen.length})` : ''}
              </button>
            )}
          </div>
        </div>

        {error ? (
          <Alert variant="destructive"><AlertDescription>{constructoraError(error, 'No se pudieron cargar las comisiones.')}</AlertDescription></Alert>
        ) : tableQ.isLoading ? (
          <p role="status" aria-busy="true">Cargando…</p>
        ) : (
          <>
            {total > rows.length && <p className="mb-3 text-[12px] text-sage-600">Mostrando {rows.length} de {total} — filtra para ver el resto</p>}
            <div className="rounded border border-forest-900/10 bg-white" role="tabpanel">
              <CommissionsTable
                commissions={rows}
                canManage={canManage}
                canViewSale={canViewSale}
                payReady={payReady}
                busy={earn.isPending}
                selected={selected}
                onToggle={toggle}
                onToggleAll={toggleAll}
                actions={actions}
              />
            </div>
          </>
        )}
        <p className="mt-3 text-[12px] text-sage-600">
          Pagar una comisión registra la salida en la caja o en la cuenta de banco que elijas. Si la venta se cancela antes de ganarse, la comisión se cancela sola. Las canceladas no cuentan en las cifras de arriba.
        </p>
      </section>

      {paying && (
        <PayCommissionDialog
          commissions={paying}
          requiresTotp={rulesQ.data?.commission_pay_requires_totp === true}
          rulesReady={payReady}
          onStale={setStale}
          onPaid={(result) => { setPaid(result); setSelected(new Set()); }}
          onClose={() => setPaying(null)}
        />
      )}
      {amountOf && <CommissionAmountDialog commission={amountOf} onClose={() => setAmountOf(null)} />}
      {cancelOf && <CommissionCancelDialog commission={cancelOf} onClose={() => setCancelOf(null)} />}
    </>
  );
}

export default function CommissionsPage() {
  const can = useCan();
  return (
    <ConstructoraPage
      permission="constructora.commissions.view"
      eyebrow="Constructora — todos los proyectos"
      title="Comisiones"
      description="Lo que gana cada vendedor por venta, según la regla de su proyecto. Una comisión está pendiente hasta que se cumple la condición; ahí pasa a ganada y se puede pagar."
    >
      <CommissionsContent canManage={can('constructora.commissions.manage')} canViewSale={can('constructora.sales.view')} />
    </ConstructoraPage>
  );
}
