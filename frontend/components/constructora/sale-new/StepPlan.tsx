import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DataTable } from '@/components/ui/data-table';
import { FieldRow } from '@/components/constructora/FieldRow';
import { MoneyText } from '@/components/constructora/MoneyText';
import { PlanEditor } from '@/components/constructora/PlanEditor';
import { formatShortDate } from '@/lib/constructora/dates';
import { fromCents, toCents } from '@/lib/constructora/money';
import {
  initialAmount, lineLabel, type ExtraPayment, type PlanInputs, type PlanTotals, type WizardState,
} from '@/lib/constructora/sale-wizard';
import type { Currency, PlanPreview } from '@/types/constructora';

interface StepPlanProps {
  state: WizardState;
  onChange: (patch: Partial<WizardState>) => void;
  currency: Currency;
  preview: PlanPreview | undefined;
  /** Mensaje del servidor sobre el plan (un 400 de la vista previa o de «Confirmar venta»). */
  error: string | null;
  loading: boolean;
  totals: PlanTotals | null;
  listPrice: string | null;
}

type Row = { kind: string; due_date: string; amount: string; label: string };

/** Reparto del precio para el resumen. */
function Summary({ totals, currency }: { totals: PlanTotals; currency: Currency }) {
  const sum = (kind: string) => fromCents(totals.lines.filter((l) => l.kind === kind).reduce((t, l) => t + toCents(l.amount), 0));
  const count = (kind: string) => totals.lines.filter((l) => l.kind === kind).length;
  const rows: [string, string][] = [
    ['Separación', sum('separacion')],
    ['Firma', sum('firma')],
    [`${count('adicional')} ${count('adicional') === 1 ? 'pago extra' : 'pagos extra'}`, sum('adicional')],
    [`${count('cuota')} cuotas`, sum('cuota')],
  ];
  return (
    <dl className="text-[13px]" aria-label="Resumen del plan">
      {rows.filter(([, amount]) => toCents(amount) > 0).map(([label, amount]) => (
        <div key={label} className="flex justify-between py-1.5"><dt className="text-sage-600">{label}</dt><dd><MoneyText amount={amount} currency={currency} /></dd></div>
      ))}
      <div className="mt-1 flex justify-between border-t border-forest-900/[0.06] py-1.5 pt-2.5 font-medium"><dt className="text-forest-900">Inicial {totals.pct} %</dt><dd><MoneyText amount={totals.initial} currency={currency} /></dd></div>
      <div className="flex justify-between py-1.5"><dt className="text-sage-600">A la entrega</dt><dd><MoneyText amount={totals.delivery} currency={currency} /></dd></div>
      <div className="mt-1 flex justify-between border-t border-forest-900/[0.06] py-1.5 pt-2.5 font-medium"><dt className="text-forest-900">Precio de venta</dt><dd><MoneyText amount={totals.price} currency={currency} /></dd></div>
    </dl>
  );
}

/** Paso 3: condiciones del plan, vista previa del servidor y, si hace falta, el plan línea por línea. */
export function StepPlan({ state, onChange, currency, preview, error, loading, totals, listPrice }: StepPlanProps) {
  const { plan } = state;
  const setPlan = (patch: Partial<PlanInputs>) => onChange({ plan: { ...plan, ...patch } });
  const setExtra = (i: number, patch: Partial<ExtraPayment>) =>
    setPlan({ extras: plan.extras.map((e, j) => (j === i ? { ...e, ...patch } : e)) });
  const lineMode = state.lines !== null;

  const rows = useMemo<Row[]>(
    () => (preview?.lines ?? []).map((l) => ({ ...l, label: lineLabel(l, preview?.lines ?? []) })),
    [preview],
  );
  const columns = useMemo<ColumnDef<Row, any>[]>(
    () => [
      { id: 'due_date', header: 'Fecha', accessorFn: (r) => r.due_date, cell: ({ row }) => <span className="cf-mono whitespace-nowrap">{formatShortDate(row.original.due_date)}</span>, meta: { type: 'date' } },
      { id: 'label', header: 'Concepto', accessorFn: (r) => r.label, meta: { type: 'text' } },
      { id: 'amount', header: 'Monto', accessorFn: (r) => r.amount, cell: ({ row }) => <MoneyText amount={row.original.amount} currency={currency} />, meta: { type: 'num' } },
    ],
    [currency],
  );

  function toLineMode() {
    if (!preview) return;
    const entrega = preview.lines.find((l) => l.kind === 'entrega');
    onChange({
      plan: { ...plan, price: preview.agreed_price, pct: preview.initial_pct },
      lines: preview.lines.filter((l) => l.kind !== 'entrega').map((l) => ({ kind: l.kind, due_date: l.due_date, amount: l.amount })),
      entrega: entrega ? { due_date: entrega.due_date, amount: entrega.amount } : null,
    });
  }

  const delivery = lineMode ? totals?.delivery : preview?.delivery_balance;

  return (
    <div className="grid grid-cols-12 gap-y-12 lg:gap-x-12">
      <section className="col-span-12 min-w-0 lg:col-span-7">
        <div className="cf-sec__head" style={{ marginBottom: 20 }}>
          <div className="cf-sec__eyebrow">Paso 03</div>
          <h2 className="cf-sec__title">Plan de pagos</h2>
          <p className="cf-sec__desc">{state.customer?.name} · {state.unitLabel}. Arma el inicial como lo acordó el cliente; el resto se paga a la entrega.</p>
        </div>

        {error && <Alert variant="destructive" className="mb-5" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}

        <div className="grid gap-x-8 gap-y-6" style={{ gridTemplateColumns: '1.5fr .8fr 1.2fr' }}>
          <FieldRow id="plan-price" label="Precio de venta" hint={listPrice ? `Lista ${listPrice}` : undefined}>
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono cf-input--large" disabled={lineMode} value={plan.price} onChange={(e) => setPlan({ price: e.target.value })} />}
          </FieldRow>
          <FieldRow id="plan-pct" label="Inicial (%)">
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono cf-input--large" disabled={lineMode} value={plan.pct} onChange={(e) => setPlan({ pct: e.target.value })} />}
          </FieldRow>
          <div className="cf-field">
            <span className="cf-label">A la entrega</span>
            <div className="cf-input cf-input--mono cf-input--readonly cf-input--large">{delivery ? <MoneyText amount={delivery} currency={currency} /> : '—'}</div>
          </div>
        </div>

        {lineMode ? (
          <div className="mt-9">
            <div className="mb-3 flex items-end justify-between">
              <h3 className="font-display text-[15px] font-semibold text-forest-900">Plan línea por línea</h3>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => onChange({ lines: null, entrega: null })}>Volver al plan automático</button>
            </div>
            <PlanEditor
              currency={currency}
              initial={initialAmount(plan.price, plan.pct)}
              lines={state.lines ?? []}
              onChange={(lines) => onChange({ lines })}
            />
          </div>
        ) : (
          <>
            <div className="mt-9 grid grid-cols-2 gap-x-8 gap-y-6">
              <FieldRow id="plan-reservation" label="Separación">
                {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={plan.reservation} onChange={(e) => setPlan({ reservation: e.target.value })} />}
              </FieldRow>
              <FieldRow id="plan-reservation-date" label="Fecha de la separación" hint="Si la dejas vacía, hoy.">
                {(p) => <input {...p} type="date" className="cf-input cf-input--mono" value={plan.reservationDate} onChange={(e) => setPlan({ reservationDate: e.target.value })} />}
              </FieldRow>
              <FieldRow id="plan-signing" label="Firma del contrato">
                {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={plan.signing} onChange={(e) => setPlan({ signing: e.target.value })} />}
              </FieldRow>
              <FieldRow id="plan-signing-date" label="Fecha de la firma" hint="Si la dejas vacía, el día de la separación.">
                {(p) => <input {...p} type="date" className="cf-input cf-input--mono" value={plan.signingDate} onChange={(e) => setPlan({ signingDate: e.target.value })} />}
              </FieldRow>
              <FieldRow id="plan-installments" label="Cuotas">
                {(p) => <input {...p} inputMode="numeric" className="cf-input cf-input--mono" value={plan.installments} onChange={(e) => setPlan({ installments: e.target.value })} />}
              </FieldRow>
              <FieldRow id="plan-first-due" label="Primera cuota" hint="Si la dejas vacía, un mes después de la separación.">
                {(p) => <input {...p} type="date" className="cf-input cf-input--mono" value={plan.firstDue} onChange={(e) => setPlan({ firstDue: e.target.value })} />}
              </FieldRow>
            </div>

            <div className="mt-9">
              <div className="mb-3 flex items-end justify-between">
                <h3 className="font-display text-[15px] font-semibold text-forest-900">Pagos extra</h3>
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setPlan({ extras: [...plan.extras, { due_date: '', amount: '' }] })}>+ Pago extra</button>
              </div>
              {plan.extras.length === 0 ? (
                <p className="text-[13px] text-sage-600">Sin pagos extra: el resto del inicial se reparte en las cuotas.</p>
              ) : (
                plan.extras.map((e, i) => (
                  <div key={i} className="mb-2 flex items-center gap-3">
                    <input type="date" aria-label={`Fecha del pago extra ${i + 1}`} className="cf-input cf-input--mono" style={{ maxWidth: 160 }} value={e.due_date} onChange={(ev) => setExtra(i, { due_date: ev.target.value })} />
                    <input inputMode="decimal" aria-label={`Monto del pago extra ${i + 1}`} className="cf-input cf-input--mono text-right" style={{ maxWidth: 140 }} value={e.amount} onChange={(ev) => setExtra(i, { amount: ev.target.value })} />
                    <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Quitar pago extra ${i + 1}`} onClick={() => setPlan({ extras: plan.extras.filter((_, j) => j !== i) })}>✕</button>
                  </div>
                ))
              )}
            </div>

            <div className="mt-9">
              <div className="mb-3 flex items-end justify-between">
                <h3 className="font-display text-[15px] font-semibold text-forest-900">Vencimientos</h3>
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={!preview || loading} onClick={toLineMode}>Editar línea por línea</button>
              </div>
              {loading && !preview && <p role="status" aria-busy="true" className="text-[13px] text-sage-600">Calculando…</p>}
              {preview && (
                <div className="relative max-h-[420px] overflow-auto rounded border border-forest-900/10 bg-white" aria-busy={loading}>
                  <DataTable columns={columns} data={rows} initialSort={{ id: 'due_date', desc: false }} className="cf-table--dense" />
                </div>
              )}
            </div>
          </>
        )}
      </section>

      <aside className="col-span-12 min-w-0 lg:col-span-5">
        <div className="sticky top-6 rounded border border-forest-900/10 bg-white px-6 py-5">
          <div className="mb-3 font-mono text-[10px] uppercase tracking-widest text-sage-600">Resumen del plan</div>
          {totals ? <Summary totals={totals} currency={currency} /> : <p className="text-[13px] text-sage-600">{loading ? 'Calculando…' : 'Completa el plan para ver el resumen.'}</p>}
        </div>
      </aside>
    </div>
  );
}
