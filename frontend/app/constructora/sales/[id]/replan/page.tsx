import { useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { FieldRow } from '@/components/constructora/FieldRow';
import { KpiStrip } from '@/components/constructora/KpiStrip';
import { MoneyText } from '@/components/constructora/MoneyText';
import { PdfButtons } from '@/components/constructora/PdfButtons';
import { PlanEditor } from '@/components/constructora/PlanEditor';
import { PlanRevisions } from '@/components/constructora/PlanRevisions';
import { ReplanCompare } from '@/components/constructora/ReplanCompare';
import { SendBalanceDialog } from '@/components/constructora/SendBalanceDialog';
import { TramosEditor } from '@/components/constructora/TramosEditor';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useConstructoraMutation, usePlanRevisions, useReplanPreview, useRules, useSale } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { formatMonthYear } from '@/lib/constructora/dates';
import { constructoraError, forbiddenMessage, isNotFound } from '@/lib/constructora/errors';
import { formatMoneyIn, fromCents, toCents } from '@/lib/constructora/money';
import {
  checkTramos, cuotaBase, entriesFromItems, entriesFromLines, formatDiff, linesBody, linesFromItems, pendingCuotas,
  pendingTotalCents, replanBlockReason, seedLines, sumCents, warningText, type TramoRow,
} from '@/lib/constructora/replan';
import type { EditableLine } from '@/lib/constructora/sale-wizard';
import { useModulesState } from '@/lib/modules';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import type { ConstructoraRules, ReplanBody, ReplanResult, SaleDetail } from '@/types/constructora';

const DEBOUNCE_MS = 400;
const warningsOf = (err: unknown): string[] | null => {
  const res = (err as { response?: { status?: number; data?: { warnings?: unknown } } } | null)?.response;
  return res?.status === 409 && Array.isArray(res.data?.warnings) ? (res.data.warnings as string[]) : null;
};

/** Reacomodar el plan (F3): lo que falta del inicial se reparte de nuevo, por tramos o cuota por cuota. */
export default function SaleReplanPage() {
  const { id } = useParams<{ id: string }>();
  const can = useCan();
  const { modules, pending } = useModulesState();
  const ready = !pending && modules.includes('constructora') && can('constructora.sales.edit_plan');
  const sale = useSale(id, { enabled: ready });
  const rules = useRules({ enabled: ready });
  const [result, setResult] = useState<ReplanResult | null>(null);
  const data = sale.data;
  const back = `/constructora/sales/${encodeURIComponent(id)}`;
  const blocked = data && !result ? replanBlockReason(data) : null;

  return (
    <ConstructoraPage
      permission="constructora.sales.edit_plan"
      eyebrow={data ? `Venta — ${data.project_code} · ${data.building_name} · ${data.unit_number}` : 'Venta'}
      title="Reacomodar el plan"
      description="Se reparte distinto lo que falta del inicial: el total no cambia y lo que ya se pagó no se toca."
      actions={<Link href={back} className="cf-btn cf-btn--secondary">Cancelar</Link>}
    >
      <Link href={back} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-sage-600 hover:text-forest-900">
        ← {data ? `${data.number} · ${data.customer_name}` : 'Volver a la venta'}
      </Link>
      {sale.error ? (
        <Alert variant="destructive"><AlertDescription>{isNotFound(sale.error) ? 'La venta no existe o fue eliminada.' : (forbiddenMessage(sale.error, 'constructora.sales.view', 'la venta') ?? constructoraError(sale.error, 'No se pudo cargar la venta.'))}</AlertDescription></Alert>
      ) : rules.error ? (
        <Alert variant="destructive"><AlertDescription>{constructoraError(rules.error, 'No se pudieron cargar las reglas del módulo.')}</AlertDescription></Alert>
      ) : !data || !rules.data ? (
        <p role="status" aria-busy="true">Cargando…</p>
      ) : result ? (
        <ReplanDone sale={data} result={result} back={back} canSend={can('constructora.payments.create')} />
      ) : blocked ? (
        <Alert role="status"><AlertDescription>{blocked}{' '}<Link href={back} className="underline">Volver a la venta</Link></AlertDescription></Alert>
      ) : (
        <ReplanForm sale={data} rules={rules.data} onSaved={setResult} />
      )}
    </ConstructoraPage>
  );
}

function ReplanForm({ sale, rules, onSaved }: { sale: SaleDetail; rules: ConstructoraRules; onSaved: (r: ReplanResult) => void }) {
  const { items, currency } = sale;
  const cuotas = useMemo(() => pendingCuotas(items), [items]);
  const target = fromCents(pendingTotalCents(items));
  const [mode, setMode] = useState<'tramos' | 'lines'>(cuotas.length > 0 ? 'tramos' : 'lines');
  const [rows, setRows] = useState<TramoRow[]>([{ count: '1', amount: '' }, { count: '', amount: '' }]);
  const [lines, setLines] = useState<EditableLine[]>(() => linesFromItems(items));
  const [reason, setReason] = useState('');
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false); // `isPending` llega un tick tarde: un doble clic no debe reacomodar dos veces
  const required = rules.replan_requires_reason;

  const scopeCents = cuotas.reduce((t, i) => t + toCents(i.pending), 0);
  const check = useMemo(() => checkTramos(rows, cuotas.length, scopeCents), [rows, cuotas.length, scopeCents]);
  const body: ReplanBody | null = mode === 'tramos' ? check.body : linesBody(lines, target);
  const key = body ? JSON.stringify(body) : '';
  const settled = useDebouncedValue(key, DEBOUNCE_MS);
  const previewBody = useMemo(() => (settled ? (JSON.parse(settled) as ReplanBody) : null), [settled]);
  const preview = useReplanPreview(sale.id, previewBody);
  const fresh = key !== '' && key === settled && preview.isSuccess ? preview.data : null;
  const revisions = usePlanRevisions(sale.id);
  const save = useConstructoraMutation((v: { confirm: boolean }) =>
    constructoraAPI.replan(sale.id, { ...(body as ReplanBody), ...(reason.trim() ? { reason: reason.trim() } : {}), ...(v.confirm ? { confirm_warnings: true } : {}) }));

  const before = useMemo(() => entriesFromItems(items), [items]);
  const base = useMemo(() => cuotaBase(items), [items]);
  const after = useMemo(() => {
    if (mode === 'lines') return entriesFromLines(lines);
    return fresh ? [...entriesFromItems(items.filter((i) => i.kind !== 'cuota')), ...entriesFromLines(fresh.lines)] : null;
  }, [mode, lines, fresh, items]);
  const newSum = after ? sumCents(after) : null;
  const diff = newSum === null ? null : toCents(target) - newSum;
  const lastDue = (entries: { due_date: string }[]) => entries.reduce((m, e) => (e.due_date > m ? e.due_date : m), '');
  const endsBefore = lastDue(before);
  const ends = after && after.length > 0 ? lastDue(after) : endsBefore;
  const money = (amount: string) => formatMoneyIn(amount, currency);
  const diffHint = diff !== null
    ? `diferencia ${formatDiff(diff, money)}`
    : mode === 'tramos' ? (check.error ? 'completa los tramos' : 'calculando…') : '';
  const previewError = key !== '' && key === settled && preview.isError ? constructoraError(preview.error, 'No se pudo calcular el plan nuevo.') : null;
  const canSave = !!fresh && diff === 0 && (!required || reason.trim() !== '') && !save.isPending;

  async function send(confirm: boolean): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setError(null);
    try {
      onSaved(await save.mutateAsync({ confirm }));
      return true;
    } catch (err) {
      const asked = warningsOf(err);
      if (asked) setWarnings(asked);
      else { setWarnings(null); setError(constructoraError(err, 'No se pudo reacomodar el plan.')); }
      return false;
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <>
      <KpiStrip items={[
        { label: 'Falta del inicial', value: target, currency, hint: 'esto es lo que se reparte' },
        { label: 'Plan nuevo suma', value: newSum === null ? '—' : fromCents(newSum), currency: newSum === null ? undefined : currency, hint: diffHint },
        // Sin plan nuevo todavía no se sabe cuándo termina: no se dice «igual que antes» con la fecha del plan de hoy.
        after === null
          ? { label: 'Termina', value: '—', hint: check.error ? 'completa los tramos' : 'calculando…' }
          : { label: 'Termina', value: formatMonthYear(ends), hint: ends === endsBefore ? 'igual que antes' : `antes: ${formatMonthYear(endsBefore)}` },
      ]} />

      <div className="mt-10 grid grid-cols-12 gap-y-12 lg:gap-x-12">
        <div className="col-span-12 min-w-0 lg:col-span-7">
          <section className="cf-sec" style={{ paddingTop: 0 }} aria-labelledby="rp-plan">
            <div className="cf-sec__head">
              <div className="cf-sec__eyebrow">01</div>
              <h2 className="cf-sec__title" id="rp-plan">{mode === 'tramos' ? 'Cuotas por tramos' : 'Cuota por cuota'}</h2>
              <p className="cf-sec__desc">
                {mode === 'tramos'
                  ? 'Pon cuántas cuotas y de cuánto. El último tramo reparte lo que quede en partes iguales; las fechas no se mueven.'
                  : 'Todo lo pendiente: mueve fechas, cambia montos o agrega pagos extra. La suma debe cuadrar con lo que falta del inicial.'}
              </p>
            </div>
            {mode === 'tramos' ? (
              <TramosEditor currency={currency} rows={rows} onChange={setRows} dates={cuotas.map((c) => c.due_date)} counts={check.counts} base={base.after} preview={fresh ? fresh.lines : null} />
            ) : (
              <PlanEditor currency={currency} initial={target} lines={lines} onChange={setLines} />
            )}
            {mode === 'tramos' && check.error && <p className="mt-3 text-[13px] text-flame-700">{check.error}</p>}
            {cuotas.length > 0 && (
              <div className="mt-3">
                {mode === 'tramos' ? (
                  <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => { setLines(seedLines(items, fresh ? fresh.lines : null)); setMode('lines'); }}>Editar cuota por cuota</button>
                ) : (
                  <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setMode('tramos')}>Volver a los tramos</button>
                )}
              </div>
            )}
          </section>

          <section className="cf-sec" style={{ borderBottom: 0 }} aria-labelledby="rp-why">
            <div className="cf-sec__head"><div className="cf-sec__eyebrow">02</div><h2 className="cf-sec__title" id="rp-why">Por qué se cambia</h2></div>
            <FieldRow id="rp-reason" label={required ? 'Motivo' : 'Motivo (opcional)'} hint="Queda en el historial de la venta con tu nombre y la fecha">
              {(props) => <input {...props} className="cf-input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </FieldRow>
            {previewError && <Alert variant="destructive" className="mt-4" role="alert"><AlertDescription>{previewError}</AlertDescription></Alert>}
            {error && <Alert variant="destructive" className="mt-4" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
            {fresh && fresh.warnings.length > 0 && (
              <ul className="mt-4 space-y-1 text-[13px] text-flame-700" aria-label="Avisos">
                {fresh.warnings.map((w) => <li key={w}>{warningText(w)}</li>)}
              </ul>
            )}
            <div className="mt-5">
              <button type="button" className="cf-btn cf-btn--primary" disabled={!canSave} onClick={() => void send(false)}>
                {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Guardar plan nuevo
              </button>
            </div>
          </section>
        </div>

        <aside className="col-span-12 min-w-0 space-y-6 lg:col-span-5">
          <ReplanCompare currency={currency} before={before} after={after} base={base} />
          <div className="cf-card" style={{ padding: 22 }}>
            <div className="font-mono text-[10px] uppercase tracking-widest text-forest-900">Lo que no cambia</div>
            <ul className="mt-3 space-y-2 text-[13px] text-forest-900">
              <li className="flex justify-between gap-4"><span>Pagado hasta hoy</span><MoneyText amount={sale.paid_total} currency={currency} /></li>
              <li className="flex justify-between gap-4"><span>Saldo a la entrega</span><MoneyText amount={sale.delivery_balance} currency={currency} /></li>
            </ul>
          </div>
          <section aria-labelledby="rp-versions">
            <h2 id="rp-versions" className="mb-3 font-mono text-[10px] uppercase tracking-widest text-sage-600">Versiones del plan</h2>
            <div className="rounded border border-forest-900/10 bg-white p-5">
              {revisions.data ? <PlanRevisions revisions={revisions.data} currency={currency} /> : <p className="text-[13px] text-sage-600">{revisions.error ? 'No se pudieron cargar las versiones.' : 'Cargando…'}</p>}
            </div>
          </section>
        </aside>
      </div>

      <ConfirmDialog
        open={warnings !== null}
        onOpenChange={(open) => !open && setWarnings(null)}
        title="El plan nuevo tiene avisos"
        description="Revisa los avisos. Si es lo que quieres, guárdalo de todos modos."
        confirmLabel="Guardar de todos modos"
        cancelLabel="Volver a revisar"
        onConfirm={() => send(true)}
      >
        <ul className="list-disc space-y-1 pl-5 text-[13px] text-forest-900">
          {(warnings ?? []).map((w) => <li key={w}>{warningText(w)}</li>)}
        </ul>
      </ConfirmDialog>
    </>
  );
}

/** Tras guardar: lo que quedó y lo que sigue con el comprador (imprimir o enviarle el balance nuevo). */
function ReplanDone({ sale, result, back, canSend }: { sale: SaleDetail; result: ReplanResult; back: string; canSend: boolean }) {
  const [sending, setSending] = useState(false);
  return (
    <section className="max-w-3xl" aria-labelledby="rp-done">
      <h2 id="rp-done" className="cf-sec__title mb-1">Plan reacomodado · versión {result.revision.version}</h2>
      <p className="mb-6 text-[13px] text-sage-600">
        {sale.number} · {sale.customer_name}. Lo que había queda guardado en «Versiones del plan».
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <PdfButtons items={[{ label: 'Imprimir balance', path: constructoraAPI.balancePdfUrl(sale.id), ticketPath: constructoraAPI.balancePdfUrl(sale.id, 'ticket') }]} />
        {canSend && <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setSending(true)}>Enviar balance</button>}
        <Link href={back} className="cf-btn cf-btn--primary">Volver a la venta</Link>
      </div>
      {sending && <SendBalanceDialog saleId={sale.id} buyer={sale.customer_name} onClose={() => setSending(false)} />}
    </section>
  );
}
