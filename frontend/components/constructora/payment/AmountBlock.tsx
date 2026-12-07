import { FieldRow } from '@/components/constructora/FieldRow';
import { formatShortDate } from '@/lib/constructora/dates';
import { currencySymbol, formatAmount, formatMoneyIn, fromCents } from '@/lib/constructora/money';
import { RATE_SOURCE_LABELS } from '@/lib/constructora/labels';
import { useCan } from '@/lib/permissions';
import Link from '@/lib/navigation/link';
import type { PaymentModel } from './usePaymentModel';

const TAB_LABEL = { USD: 'US$ · dólares', DOP: 'RD$ · pesos' } as const;

/** Bloque 1: cuánto y en qué moneda; con otra moneda que la de la venta, la tasa y el «Equivale a». */
export function AmountBlock({ m, amountError }: { m: PaymentModel; amountError?: string }) {
  const can = useCan();
  const { sale, draft, rate, currency } = m;
  const symbol = currencySymbol(currency);
  const op = currency === 'USD' ? '×' : '÷';
  const typed = draft.amount.trim() !== '' && !m.amount;
  const showRate = !m.sameCurrency;

  return (
    <section className="cf-sec" style={{ paddingTop: 0 }} aria-labelledby="pay-b1">
      <div className="cf-sec__head"><div className="cf-sec__eyebrow">01</div><h2 id="pay-b1" className="cf-sec__title">Cuánto y en qué moneda</h2></div>

      {m.offered.length > 1 && (
        <div className="cf-tabs mb-6" role="tablist" aria-label="Moneda del pago">
          {m.offered.map((c) => (
            <button
              key={c} type="button" role="tab" className="cf-tab" aria-selected={currency === c}
              disabled={m.cash && c !== 'DOP'} onClick={() => m.setCurrency(c)}
            >
              {TAB_LABEL[c]}
            </button>
          ))}
        </div>
      )}
      {m.cash && <p className="mb-4 text-[12px] text-sage-600">El efectivo es siempre en RD$. El efectivo en dólares entra como depósito a una cuenta en US$.</p>}

      <div className={`grid grid-cols-1 gap-x-8 gap-y-6 ${showRate ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <FieldRow id="pay-amount" label="Monto recibido" error={amountError ?? (typed ? 'Escribe un monto mayor que cero, con dos decimales como máximo.' : undefined)} hint={m.excess ? undefined : 'Lo que entró a la caja o a la cuenta'}>
          {(p) => (
            <div className="flex items-baseline gap-2">
              <span className="cf-mono text-[13px] text-sage-500">{symbol}</span>
              <input {...p} className="cf-input cf-input--mono cf-input--large flex-1" inputMode="decimal" autoComplete="off" value={draft.amount} onChange={(e) => m.set({ amount: e.target.value })} />
            </div>
          )}
        </FieldRow>

        {showRate && (
          <>
            <FieldRow
              id="pay-rate" label="Tasa del día"
              error={rate.invalid ? 'La tasa admite hasta 4 decimales y debe ser mayor que cero' : undefined}
              hint={rate.today && rate.prefill ? `${RATE_SOURCE_LABELS[rate.today.source]} · vigente al ${formatShortDate(rate.today.date)}${rate.canOverride ? ' · la puedes cambiar' : ''}` : undefined}
            >
              {(p) => (
                <input
                  {...p} className={`cf-input cf-input--mono cf-input--large ${rate.readOnly ? 'cf-input--readonly' : ''}`} inputMode="decimal" autoComplete="off"
                  readOnly={rate.readOnly} value={rate.text} onChange={(e) => m.set({ rateInput: e.target.value })}
                />
              )}
            </FieldRow>
            <FieldRow id="pay-equiv" label="Equivale a" hint={m.convertedText && rate.value ? `${formatAmount(m.amount ?? '0')} ${op} ${rate.text}` : undefined}>
              {(p) => (
                <div className="flex items-baseline gap-2">
                  <span className="cf-mono text-[13px] text-sage-500">{currencySymbol(sale.currency)}</span>
                  <input {...p} className="cf-input cf-input--mono cf-input--readonly cf-input--large flex-1" readOnly value={m.convertedText} />
                </div>
              )}
            </FieldRow>
          </>
        )}
      </div>

      {showRate && <RateNotes m={m} canSettings={can('constructora.settings')} />}

      {m.excess && (
        <p className="mt-3 text-[13px] text-flame-700" role="alert">
          El pago excede lo pendiente de la venta: el máximo es {formatMoneyIn(sale.pending_total, sale.currency)}.
        </p>
      )}

      {m.shortcuts.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Montos rápidos">
          {m.shortcuts.map((s) => {
            const value = m.shortcutAmount(s.cents);
            return (
              <button key={s.key} type="button" className="cf-chip" disabled={value === null} onClick={() => value !== null && m.set({ amount: value })}>
                {/* Lo que el atajo pone en el campo, en la moneda de la pestaña; sin tasa para convertir, el monto de la venta. */}
                {s.label} · {value !== null ? formatMoneyIn(value, currency) : formatMoneyIn(fromCents(s.cents), sale.currency)}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function RateNotes({ m, canSettings }: { m: PaymentModel; canSettings: boolean }) {
  const { rate } = m;
  return (
    <div className="mt-3 space-y-1 text-[12px] text-sage-600">
      {rate.loading && <p role="status">Buscando la tasa del día…</p>}
      {rate.manualMissing && (
        <p className="text-flame-700" role="alert">
          La oficina pone la tasa cada día; aún no hay tasa de hoy.{' '}
          {canSettings && <Link href="/settings/constructora" className="underline decoration-forest-900/25 underline-offset-2">Poner la tasa</Link>}
        </p>
      )}
      {!rate.manualMissing && rate.missing && !rate.loading && (
        <p className="text-flame-700" role="alert">
          No hay tasa del día, así que no se puede registrar un pago en otra moneda. Pide a quien tenga permiso que la ponga.
          {canSettings && <> <Link href="/settings/constructora" className="underline decoration-forest-900/25 underline-offset-2">Poner la tasa</Link></>}
        </p>
      )}
      {!rate.manualMissing && !rate.missing && !rate.prefill && !rate.loading && rate.canOverride && (
        <p>No hay tasa del día: escribe la tasa de este pago.</p>
      )}
      {rate.today?.is_fallback && rate.prefill && <p>La tasa es de hace varios días: no hay una más reciente.</p>}
      {rate.edited && <p>Tasa escrita a mano</p>}
      {rate.credit && (
        <p><a href={rate.credit.url} target="_blank" rel="noreferrer" className="underline decoration-forest-900/25 underline-offset-2">{rate.credit.label}</a></p>
      )}
    </div>
  );
}
