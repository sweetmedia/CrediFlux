import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { SettingsSection } from '@/components/constructora/settings/SettingsParts';
import { DataTable } from '@/components/ui/data-table';
import { useConstructoraMutation, useRates, useTodayRate } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { formatShortDate } from '@/lib/constructora/dates';
import { constructoraError, forbiddenMessage } from '@/lib/constructora/errors';
import { parseRate } from '@/lib/constructora/settings';
import { useCan } from '@/lib/permissions';
import type { ManualRate, TodayRate } from '@/types/constructora';

const RATE_FIELDS = ['buy', 'sell', 'date'] as const;
const rateText = (v: string) => `RD$ ${v}`;

function TodayRateCard({ data }: { data: TodayRate }) {
  const rate = data.rate;
  if (!rate) {
    return <p className="text-[13px] text-sage-600">No hay tasa para hoy. Ponla aquí abajo para que los pagos en otra moneda puedan registrarse.</p>;
  }
  const origin = rate.source === 'manual' ? 'la puso la oficina' : 'automática (Divisa)';
  const side = rate.side === 'sell' ? 'Los pagos usan la tasa de venta.' : rate.side === 'buy' ? 'Los pagos usan la tasa de compra.' : null;
  return (
    <div className="rounded border border-forest-900/10 bg-white p-4">
      <div className="text-[12px] text-sage-600">1 US$ vale, al {formatShortDate(rate.date)}</div>
      <dl className="mt-2 grid grid-cols-2 gap-4">
        <div><dt className="cf-label">Compra</dt><dd className="cf-mono text-[18px] font-medium text-forest-900">{rateText(rate.buy)}</dd></div>
        <div><dt className="cf-label">Venta</dt><dd className="cf-mono text-[18px] font-medium text-forest-900">{rateText(rate.sell)}</dd></div>
      </dl>
      <p className="mt-2 text-[12px] text-sage-600">
        Origen: {origin}
        {rate.is_fallback ? ' · es la última tasa publicada, no la de hoy' : ''}
      </p>
      {side && <p className="text-[12px] text-sage-600">{side}</p>}
      {rate.credit && /^https:\/\//.test(rate.credit.url) && (
        <a className="text-[12px] underline" href={rate.credit.url} target="_blank" rel="noreferrer noopener">{rate.credit.label}</a>
      )}
    </div>
  );
}

/** Tasa de hoy, formulario para ponerla a mano (compra y venta, 4 decimales) y las tasas manuales. */
export function ExchangeRateSection() {
  const can = useCan();
  const canRead = can('constructora.sales.view');
  const todayQ = useTodayRate(undefined, { enabled: canRead });
  const ratesQ = useRates({ enabled: canRead });
  const [values, setValues] = useState({ buy: '', sell: '' });
  const [errors, setErrors] = useState<Partial<Record<(typeof RATE_FIELDS)[number], string>>>({});
  const busy = useRef(false);
  const save = useConstructoraMutation((body: { buy: string; sell: string }) => constructoraAPI.setRate(body));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    const buy = parseRate(values.buy);
    const sell = parseRate(values.sell);
    const next: typeof errors = {};
    if ('error' in buy) next.buy = buy.error;
    if ('error' in sell) next.sell = sell.error;
    setErrors(next);
    if ('error' in buy || 'error' in sell) return;
    busy.current = true;
    save.mutate({ buy: buy.value, sell: sell.value }, {
      onSuccess: () => { toast.success('Tasa de hoy guardada'); setValues({ buy: '', sell: '' }); },
      onError: (err) => {
        const byField = fieldErrorsFrom(err, RATE_FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) toast.error(constructoraError(err, 'No se pudo guardar la tasa.'));
      },
      onSettled: () => { busy.current = false; },
    });
  }

  const columns = useMemo<ColumnDef<ManualRate, unknown>[]>(() => [
    { id: 'date', header: 'Día', accessorFn: (r) => r.date, cell: ({ row }) => <span className="cf-mono whitespace-nowrap">{formatShortDate(row.original.date)}</span>, meta: { type: 'date' } },
    { id: 'buy', header: 'Compra', accessorFn: (r) => r.buy, cell: ({ row }) => <span className="cf-mono">{row.original.buy}</span>, meta: { type: 'num' } },
    { id: 'sell', header: 'Venta', accessorFn: (r) => r.sell, cell: ({ row }) => <span className="cf-mono">{row.original.sell}</span>, meta: { type: 'num' } },
  ], []);

  const readError = todayQ.error ?? ratesQ.error;
  return (
    <SettingsSection
      id="cs-tasa" eyebrow="02 · Tasa" title="Tasa de hoy"
      description="La tasa de Divisa se revisa sola durante el día. Si la pones aquí, vale para todo el día y queda en la auditoría."
    >
      <div className="space-y-6">
        {canRead && todayQ.data && <TodayRateCard data={todayQ.data} />}
        {canRead && readError && (
          <p className="cf-error" role="alert">{forbiddenMessage(readError, 'constructora.sales.view', 'las tasas') ?? 'No se pudieron cargar las tasas.'}</p>
        )}

        <form onSubmit={submit} noValidate className="grid items-start gap-4 sm:grid-cols-[1fr_1fr_auto]">
          <FieldRow id="cs-buy" label="Compra" error={errors.buy} hint="RD$ por 1 US$">
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.buy} onChange={(e) => setValues((v) => ({ ...v, buy: e.target.value }))} />}
          </FieldRow>
          <FieldRow id="cs-sell" label="Venta" error={errors.sell} hint="RD$ por 1 US$">
            {(p) => <input {...p} inputMode="decimal" className="cf-input cf-input--mono" value={values.sell} onChange={(e) => setValues((v) => ({ ...v, sell: e.target.value }))} />}
          </FieldRow>
          <div className="pt-6">
            <button type="submit" className="cf-btn cf-btn--primary" disabled={save.isPending}>Poner la tasa</button>
          </div>
          {errors.date && <p className="cf-error sm:col-span-3" role="alert">{errors.date}</p>}
          <p className="cf-hint sm:col-span-3">Si ya hay una tasa puesta a mano para hoy, se reemplaza.</p>
        </form>

        {canRead && ratesQ.data && (
          <div className="relative overflow-x-auto">
            <DataTable
              columns={columns} data={ratesQ.data} initialSort={{ id: 'date', desc: true }}
              empty={<span className="text-sage-600">Todavía no se ha puesto ninguna tasa a mano.</span>}
            />
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
