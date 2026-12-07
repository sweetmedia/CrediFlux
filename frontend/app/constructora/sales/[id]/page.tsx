import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CancelSaleDialog } from '@/components/constructora/CancelSaleDialog';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { KpiStrip, type KpiItem } from '@/components/constructora/KpiStrip';
import { MoneyText } from '@/components/constructora/MoneyText';
import { PdfButtons } from '@/components/constructora/PdfButtons';
import { PlanRevisions } from '@/components/constructora/PlanRevisions';
import { PlanTable } from '@/components/constructora/PlanTable';
import { SendBalanceDialog } from '@/components/constructora/SendBalanceDialog';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { SaleActions, type SaleDialog } from '@/components/constructora/sale-detail/SaleActions';
import { SaleCoBuyer } from '@/components/constructora/sale-detail/SaleCoBuyer';
import { SalePaymentsBlock } from '@/components/constructora/sale-detail/SalePaymentsBlock';
import { SaleNoticesBlock } from '@/components/constructora/sale-detail/SaleNoticesBlock';
import { SalePromiseBlock } from '@/components/constructora/sale-detail/SalePromiseBlock';
import { useConstructoraMutation, usePlanRevisions, useRules, useSale } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { formatDayMonth, formatMonthYear, formatShortDate, localIsoDate } from '@/lib/constructora/dates';
import { constructoraError, forbiddenMessage, isNotFound } from '@/lib/constructora/errors';
import { SELLER_KIND_LABELS } from '@/lib/constructora/labels';
import { currencySymbol, formatMoneyIn, fromCents, toCents } from '@/lib/constructora/money';
import { daysOverdue, itemLabel, nextDue } from '@/lib/constructora/plan';
import { useModulesState } from '@/lib/modules';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import type { SaleDetail } from '@/types/constructora';

function kpisOf(sale: SaleDetail, today: string): KpiItem[] {
  const { currency } = sale;
  const initial = toCents(sale.initial_amount);
  const paidPct = initial > 0 ? ((toCents(sale.paid_total) * 1000) / initial / 10).toFixed(1) : '0.0';
  const late = sale.items.filter((i) => daysOverdue(i, today) > 0).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const oldest = late[0];
  const totalCuotas = sale.items.filter((i) => i.kind === 'cuota').length;
  const delivery = sale.items.find((i) => i.kind === 'entrega');
  const open = sale.items.filter((i) => i.kind !== 'entrega' && toCents(i.amount) > toCents(i.paid_amount));
  return [
    { label: 'Precio de venta', value: sale.agreed_price, currency, hint: `inicial ${Number(sale.initial_pct)} % = ${formatMoneyIn(fromCents(initial), currency)}` },
    { label: 'Pagado', value: sale.paid_total, currency, hint: `${paidPct} % del inicial` },
    { label: 'Falta del inicial', value: sale.pending_total, currency, hint: open.length ? `${open.length} ${open.length === 1 ? 'vencimiento' : 'vencimientos'}` : 'saldado' },
    {
      label: 'Atrasado',
      value: sale.overdue_amount,
      currency,
      tone: toCents(sale.overdue_amount) > 0 ? 'overdue' : undefined,
      hint: oldest ? `${itemLabel(oldest, totalCuotas, sale.items)} · ${daysOverdue(oldest, today)} días · sin mora` : 'al día',
    },
    { label: 'A la entrega', value: sale.delivery_balance, currency, hint: delivery ? formatMonthYear(delivery.due_date) : undefined },
  ];
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2"><dt className="text-sage-600">{label}</dt><dd className="text-forest-900">{children}</dd></div>;
}

function SaleBody({ sale, today }: { sale: SaleDetail; today: string }) {
  const can = useCan();
  const revisions = usePlanRevisions(sale.id);
  const kpis = useMemo(() => kpisOf(sale, today), [sale, today]);
  const upcoming = nextDue(sale.items);
  const cancelled = sale.status === 'cancelada';
  const canEditSale = can('constructora.sales.create');
  const coBuyerOpen = sale.status !== 'entregada' && !cancelled;

  return (
    <>
      {cancelled && (
        <Alert className="mb-6" role="status">
          <AlertDescription>
            Venta cancelada{sale.cancelled_at ? ` el ${formatShortDate(localIsoDate(Date.parse(sale.cancelled_at)))}` : ''}.
            {sale.cancel_reason ? ` Motivo: ${sale.cancel_reason}` : ''}
          </AlertDescription>
        </Alert>
      )}

      <dl className="-mt-2 mb-8 flex flex-wrap gap-x-8 gap-y-3 text-[13px]" aria-label="Datos de la venta">
        <Fact label="Estado">
          <StatusBadge kind="sale" value={sale.status} />
          {sale.status === 'separada' && sale.hold_expires_on && (
            sale.hold_expired
              ? <span className="cf-badge cf-badge--vencido ml-2">bloqueo vencido el {formatDayMonth(sale.hold_expires_on)}</span>
              : <span className="ml-2 text-sage-600">el bloqueo vence el {formatDayMonth(sale.hold_expires_on)}</span>
          )}
        </Fact>
        <Fact label="Vendedor">{sale.seller_name} · {SELLER_KIND_LABELS[sale.seller_kind] ?? sale.seller_kind}</Fact>
        <Fact label="Moneda">{currencySymbol(sale.currency)}</Fact>
        <Fact label="Separada el"><span className="cf-mono">{formatShortDate(sale.reservation_date)}</span></Fact>
        {coBuyerOpen || sale.co_buyer_detail ? <Fact label="Co-comprador"><SaleCoBuyer sale={sale} canEdit={canEditSale && coBuyerOpen} /></Fact> : null}
      </dl>

      <div data-testid="kpis"><KpiStrip items={kpis} /></div>

      <div className="mt-10 grid grid-cols-12 gap-y-10 lg:gap-x-10">
        <div className="col-span-12 min-w-0 space-y-10 lg:col-span-8">
          <section aria-labelledby="pl-t">
            <h2 id="pl-t" className="cf-sec__title mb-4" style={{ fontSize: 18 }}>Plan de pagos</h2>
            <PlanTable items={sale.items} currency={sale.currency} today={today} />
            <p className="mt-3 text-[12px] text-sage-600">
              Montos en {currencySymbol(sale.currency)}, la moneda del proyecto. Un pago en otra moneda se convierte a la tasa del día y se guarda con su monto original.
              {upcoming ? ` Próximo vencimiento: ${formatShortDate(upcoming.due_date)}.` : ''}
            </p>
          </section>

          <section aria-labelledby="pg-t">
            <h2 id="pg-t" className="cf-sec__title mb-4" style={{ fontSize: 18 }}>Pagos recibidos</h2>
            <SalePaymentsBlock sale={sale} can={can} />
          </section>
        </div>

        <aside className="col-span-12 min-w-0 space-y-6 lg:col-span-4">
          <section className="cf-card" style={{ padding: 22 }} aria-labelledby="im-t">
            <h2 id="im-t" className="font-mono text-[10px] uppercase tracking-widest text-forest-900">Imprimir</h2>
            <div className="mt-3">
              <PdfButtons items={[
                { label: 'Balance de cuotas', path: constructoraAPI.balancePdfUrl(sale.id) },
                { label: 'Estado del cliente', path: constructoraAPI.statementPdfUrl(sale.id) },
              ]} />
            </div>
          </section>

          <SalePromiseBlock sale={sale} canEdit={canEditSale} today={today} />
          <SaleNoticesBlock sale={sale} canEdit={canEditSale} canSettings={can('constructora.settings')} />

          {sale.commission && (
            <section className="cf-card" style={{ padding: 22 }} aria-labelledby="cm-t">
              <h2 id="cm-t" className="font-mono text-[10px] uppercase tracking-widest text-forest-900">Comisión</h2>
              <dl className="mt-3 border-t border-forest-900/[0.06] text-[13px]">
                <div className="flex justify-between gap-4 border-b border-forest-900/[0.06] py-2.5"><dt className="text-sage-600">Vendedor</dt><dd className="text-forest-900">{sale.seller_name} · {SELLER_KIND_LABELS[sale.seller_kind] ?? sale.seller_kind}</dd></div>
                <div className="flex justify-between gap-4 border-b border-forest-900/[0.06] py-2.5"><dt className="text-sage-600">Monto</dt><dd><MoneyText amount={sale.commission.amount} currency={sale.commission.currency} /></dd></div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-sage-600">Estado</dt>
                  <dd className="text-right">
                    <StatusBadge kind="commission" value={sale.commission.status} />
                    {sale.commission.paid_at && <span className="cf-table__sub">pagada el {formatShortDate(localIsoDate(Date.parse(sale.commission.paid_at)))}</span>}
                    {can('constructora.commissions.view') && <Link href="/constructora/commissions" className="mt-1 block text-forest-900 underline decoration-forest-900/25 underline-offset-4">Ver comisiones</Link>}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          <section className="cf-card" style={{ padding: 22 }} aria-labelledby="vr-t">
            <h2 id="vr-t" className="font-mono text-[10px] uppercase tracking-widest text-forest-900">Versiones del plan</h2>
            <div className="mt-3">
              {revisions.error
                ? <p className="text-[13px] text-flame-700" role="alert">{constructoraError(revisions.error, 'No se pudieron cargar las versiones.')}</p>
                : <PlanRevisions revisions={revisions.data ?? []} currency={sale.currency} />}
            </div>
          </section>
        </aside>
      </div>

    </>
  );
}

export default function SaleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const { modules, pending } = useModulesState();
  const ready = !pending && modules.includes('constructora') && can('constructora.sales.view');
  const sale = useSale(id, { enabled: ready });
  const rules = useRules({ enabled: ready });
  const [dialog, setDialog] = useState<SaleDialog | null>(null);
  const deliver = useConstructoraMutation(() => constructoraAPI.deliverSale(id));
  const data = sale.data;
  const now = useMemo(() => Date.now(), [sale.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/purity
  const today = localIsoDate(now);

  async function doDeliver() {
    try {
      await deliver.mutateAsync();
      toast.success('Venta marcada como entregada');
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo marcar la venta como entregada.'));
      return false;
    }
  }

  const late = data && data.overdue_count > 0 ? (
    <span className="cf-badge cf-badge--vencido">{data.overdue_count} {data.overdue_count === 1 ? 'cuota atrasada' : 'cuotas atrasadas'}</span>
  ) : null;

  return (
    <ConstructoraPage
      permission="constructora.sales.view"
      eyebrow={data ? `Venta ${data.number} — ${data.project_code} · ${data.building_name} · ${data.unit_number}` : 'Venta'}
      title={
        data ? (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span>{data.customer_name}</span>{' '}
            {data.co_buyer_detail && <span className="text-sage-600" style={{ fontSize: '0.6em' }}>y {data.co_buyer_detail.name}</span>}{' '}
            {late}
          </span>
        ) : 'Venta'
      }
      actions={data ? <SaleActions sale={data} can={can} rulesReady={rules.isSuccess} onOpen={setDialog} /> : undefined}
    >
      {sale.error ? (
        <Alert variant="destructive"><AlertDescription>{isNotFound(sale.error) ? 'La venta no existe o fue eliminada.' : (forbiddenMessage(sale.error, 'constructora.sales.view', 'la venta') ?? constructoraError(sale.error, 'No se pudo cargar la venta.'))}</AlertDescription></Alert>
      ) : !data ? (
        <p role="status" aria-busy="true">Cargando…</p>
      ) : (
        <>
          {rules.isError && (
            <Alert variant="destructive" className="mb-6"><AlertDescription>{constructoraError(rules.error, 'No se pudieron cargar las reglas de la empresa.')} Cancelar y liberar quedan deshabilitados hasta que carguen.</AlertDescription></Alert>
          )}
          <SaleBody sale={data} today={today} />
          {dialog === 'balance' && <SendBalanceDialog saleId={data.id} buyer={data.customer_name} onClose={() => setDialog(null)} />}
          {(dialog === 'cancel' || dialog === 'release') && (
            <CancelSaleDialog
              sale={data}
              requiresTotp={rules.data?.cancel_requires_totp === true}
              release={dialog === 'release'}
              initialReason={dialog === 'release' ? 'Separación liberada' : ''}
              onClose={() => setDialog(null)}
            />
          )}
          <ConfirmDialog
            open={dialog === 'deliver'}
            onOpenChange={(open) => !open && setDialog(null)}
            title="¿Marcar la venta como entregada?"
            description={`La unidad ${data.unit_number} pasa a entregada y la venta ya no admite pagos ni reacomodos.`}
            customer={data.customer_name}
            confirmLabel="Marcar entregada"
            onConfirm={doDeliver}
          />
        </>
      )}
    </ConstructoraPage>
  );
}
