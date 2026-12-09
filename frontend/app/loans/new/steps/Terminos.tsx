import { useMemo, type ReactNode } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { RotateCw } from 'lucide-react';
import { DataTable } from '@/components/ui/data-table';
import { formatMoney } from '@/lib/utils/currency';
import { fechaCorta } from '@/app/customers/new/schema';
import { FREQUENCIES, MAX_PAYMENTS, METHODS, anual, cuotasDeMas, dueDates, firstPaymentDate, graciaPolitica, numberOfPayments, simboloPolitica, tasaPolitica } from '../schema';
import type { CalculationsState } from '../useCalculations';
import { Field, GroupError, SecHead, fieldA11y, type LoanStepProps } from './ui';

interface PreviewRow {
  n: number;
  vence: string;
  capital: number;
  interes: number;
  cuota: number;
  saldo: number;
}

const money = (v: number) => formatMoney(v, '');

const columnas = (simbolo: string): ColumnDef<PreviewRow, any>[] => [
  { id: 'n', header: '#', accessorKey: 'n', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{getValue()}</span> },
  { id: 'vence', header: 'Vence', accessorKey: 'vence', meta: { type: 'date' }, cell: ({ getValue }) => <span className="cf-mono">{getValue() ? fechaCorta(getValue()) : '—'}</span> },
  { id: 'capital', header: 'Capital', accessorKey: 'capital', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{money(getValue())}</span> },
  { id: 'interes', header: 'Interés', accessorKey: 'interes', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{money(getValue())}</span> },
  { id: 'cuota', header: `Cuota ${simbolo}`, accessorKey: 'cuota', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-amount">{money(getValue())}</span> },
  { id: 'saldo', header: `Saldo ${simbolo}`, accessorKey: 'saldo', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{money(getValue())}</span> },
];

function Sufijo({ sufijo, children }: { sufijo: string; children: ReactNode }) {
  return (
    <div className="cf-input-group">
      {children}
      <span className="cf-prefix" aria-hidden="true" style={{ paddingLeft: 6 }}>
        {sufijo}
      </span>
    </div>
  );
}

export function Terminos({ draft, set, errors, policy, disabled, calc }: LoanStepProps & { calc: CalculationsState }) {
  // Sólo montos del cálculo vigente: mientras llega uno nuevo no se muestran los viejos.
  const listo = calc.status === 'ok';
  const elegido = listo ? calc.byMethod[draft.interest_type] : undefined;
  const plazo = Number(draft.term_months);
  const demasiadas = Number.isInteger(plazo) && plazo > 0 && numberOfPayments(plazo, draft.payment_frequency) > MAX_PAYMENTS;
  const simbolo = simboloPolitica(policy);
  const columns = useMemo(() => columnas(simbolo), [simbolo]);
  const gracia = graciaPolitica(policy);
  const primer = firstPaymentDate(draft.disbursement_date, draft.payment_frequency, draft.payday, gracia);
  const fechas = elegido ? dueDates(primer, draft.payment_frequency, elegido.schedule.length) : [];
  const filas: PreviewRow[] = elegido
    ? elegido.schedule.map((r, i) => ({
        n: r.installment_number,
        vence: fechas[i] ?? '',
        capital: r.principal,
        interes: r.interest,
        cuota: r.payment,
        saldo: r.balance,
      }))
    : [];
  const vista = filas.length > 7 ? [...filas.slice(0, 6), filas[filas.length - 1]] : filas;
  const tasaHint = [anual(draft.interest_rate) ? `${anual(draft.interest_rate)} nominal anual` : null, tasaPolitica(policy)].filter(Boolean).join(' · ');
  const mensual = draft.payment_frequency === 'monthly';
  const primerHint = [
    mensual ? 'Se calcula con el día de pago' : 'Un período después del desembolso',
    gracia ? `más ${gracia} ${gracia === 1 ? 'día' : 'días'} de gracia` : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div>
      <SecHead n={3} title="Términos" desc="Tasa, plazo y forma de cobro. La comparación de métodos se recalcula al cambiar cualquier valor." />

      <div className="grid sm:grid-cols-2 gap-8">
        <Field id="interest_rate" label="Tasa mensual" error={errors.interest_rate} hint={tasaHint}>
          <Sufijo sufijo="%">
            <input
              {...fieldA11y('interest_rate', errors.interest_rate, tasaHint)}
              className="cf-input cf-input--mono"
              inputMode="decimal"
              autoComplete="off"
              value={draft.interest_rate}
              disabled={disabled}
              onChange={(e) => set('interest_rate', e.target.value.replace(',', '.'))}
            />
          </Sufijo>
        </Field>
        <Field id="term_months" label="Plazo" error={errors.term_months}>
          <Sufijo sufijo="meses">
            <input
              {...fieldA11y('term_months', errors.term_months)}
              className="cf-input cf-input--mono"
              inputMode="numeric"
              autoComplete="off"
              value={draft.term_months}
              disabled={disabled}
              onChange={(e) => set('term_months', e.target.value.replace(/\D/g, ''))}
            />
          </Sufijo>
        </Field>
      </div>

      <div className="mt-8 cf-field">
        <span className="cf-label" id="lbl-payment_frequency">
          Frecuencia de pago
        </span>
        <div className="cf-tabs" role="radiogroup" aria-labelledby="lbl-payment_frequency">
          {FREQUENCIES.map((f) => (
            <button
              key={f.value}
              type="button"
              role="radio"
              aria-checked={draft.payment_frequency === f.value}
              className={`cf-tab${draft.payment_frequency === f.value ? ' active' : ''}`}
              disabled={disabled}
              onClick={() => set('payment_frequency', f.value)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <GroupError id="payment_frequency" error={errors.payment_frequency} />
      </div>

      <div className="cf-label mt-8" id="lbl-interest_type">
        Método de amortización
      </div>
      <div className="grid sm:grid-cols-2 gap-2 mt-1" role="radiogroup" aria-labelledby="lbl-interest_type">
        {METHODS.map((m) => {
          const r = listo ? calc.byMethod[m.value] : undefined;
          return (
            <label key={m.value} className="opt min-w-0">
              <input
                type="radio"
                name="interest_type"
                value={m.value}
                checked={draft.interest_type === m.value}
                disabled={disabled}
                onChange={() => set('interest_type', m.value)}
              />
              <div className="flex flex-wrap justify-between gap-x-3">
                <span className="opt__title">{m.title}</span>
                <span className="font-mono text-[15px] font-medium">
                  {r ? (
                    <>
                      {m.fixed ? null : <span className="text-[11px] text-sage-600">desde </span>}
                      <span data-pay={m.value}>{formatMoney(r.payment_amount, `${simbolo} `)}</span>
                    </>
                  ) : calc.status === 'loading' ? (
                    <span className="text-[11px] text-sage-500" aria-label="Calculando">…</span>
                  ) : null}
                </span>
              </div>
              <div className="opt__desc">{m.desc}</div>
              <div className="mt-2 font-mono text-[11px] text-sage-600">
                interés total <span data-int={m.value}>{r ? formatMoney(r.total_interest, `${simbolo} `) : '—'}</span>
              </div>
            </label>
          );
        })}
      </div>
      <GroupError id="interest_type" error={errors.interest_type} />

      <div className={`grid gap-8 mt-8 ${mensual ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <Field id="disbursement_date" label="Desembolso" error={errors.disbursement_date} hint="Fecha prevista; define el primer pago">
          <input
            {...fieldA11y('disbursement_date', errors.disbursement_date, 'hint')}
            type="date"
            className="cf-input cf-input--mono"
            value={draft.disbursement_date}
            disabled={disabled}
            onChange={(e) => set('disbursement_date', e.target.value)}
          />
        </Field>
        {mensual ? (
          <Field id="payday" label="Día de pago" error={errors.payday}>
            <input
              {...fieldA11y('payday', errors.payday)}
              className="cf-input cf-input--mono"
              inputMode="numeric"
              value={draft.payday}
              disabled={disabled}
              onChange={(e) => set('payday', e.target.value.replace(/\D/g, '').slice(0, 2))}
            />
          </Field>
        ) : null}
        <Field
          id="first_payment_date"
          label="Primer pago"
          error={errors.first_payment_date}
          hint={primerHint}
        >
          <input
            {...fieldA11y('first_payment_date', errors.first_payment_date, primerHint)}
            className="cf-input cf-input--mono cf-input--readonly"
            value={primer ? fechaCorta(primer) : '—'}
            readOnly
          />
        </Field>
      </div>

      <div className="mt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
          <span className="cf-eyebrow">Vista previa de cuotas</span>
          {elegido ? (
            <span className="font-mono text-[11px] text-sage-600">
              {elegido.schedule.length} cuotas · interés {formatMoney(elegido.total_interest, `${simbolo} `)} · total {formatMoney(elegido.total_loan, `${simbolo} `)}
            </span>
          ) : null}
        </div>
        {calc.status === 'error' ? (
          <p role="alert" className="text-[12px] text-sage-700 flex flex-wrap items-center gap-2">
            No se pudo calcular la cuota.
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={calc.retry}>
              <RotateCw aria-hidden="true" /> Reintentar
            </button>
          </p>
        ) : calc.status === 'idle' ? (
          <p className="text-[12px] text-sage-600">
            {demasiadas ? cuotasDeMas(plazo, draft.payment_frequency) : 'Escribe el monto, la tasa y el plazo para ver las cuotas.'}
          </p>
        ) : !elegido ? (
          <p className="text-[12px] text-sage-600" aria-live="polite">
            Calculando…
          </p>
        ) : (
          <>
            <div className="cf-table-scroll">
              <DataTable columns={columns} data={vista} className="cf-table--dense" />
            </div>
            <p className="mt-2 text-[12px] text-sage-600">Primeras 6 y última cuota. La tabla completa se genera al desembolsar.</p>
          </>
        )}
        <GroupError id="calc" error={errors.calc} />
      </div>
    </div>
  );
}
