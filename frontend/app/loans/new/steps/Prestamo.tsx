import { simboloMoneda } from '@/lib/utils/currency';
import { LOAN_TYPES, monedaDe, monedasAdmitidas, montoPolitica } from '../schema';
import { Field, GroupError, Prefixed, SecHead, fieldA11y, type LoanStepProps } from './ui';

export function Prestamo({ draft, set, errors, policy, disabled, officer }: LoanStepProps & { officer: string }) {
  const monedas = monedasAdmitidas(policy);
  const moneda = monedaDe(draft, policy);
  const politicaMonto = montoPolitica(policy, moneda);
  return (
    <div>
      <SecHead n={2} title="Préstamo" desc="Tipo, monto y para qué es. El tipo define qué garantías y documentos se piden después." />

      <div className="cf-label" id="lbl-loan_type">
        Tipo de préstamo
      </div>
      <div
        className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1"
        role="radiogroup"
        aria-labelledby="lbl-loan_type"
        aria-describedby={errors.loan_type ? 'loan_type-error' : undefined}
        aria-invalid={errors.loan_type ? true : undefined}
      >
        {LOAN_TYPES.map((t) => (
          <label key={t.value} className="opt min-w-0">
            <input
              type="radio"
              name="loan_type"
              value={t.value}
              checked={draft.loan_type === t.value}
              disabled={disabled}
              onChange={() => set('loan_type', t.value)}
            />
            <div className="opt__title">{t.label}</div>
            <div className="opt__desc">{t.desc}</div>
          </label>
        ))}
      </div>
      <GroupError id="loan_type" error={errors.loan_type} />

      {monedas.length > 1 ? (
        <div className="grid sm:grid-cols-2 gap-8 mt-8">
          <Field id="moneda" label="Moneda" error={errors.moneda}>
            <select
              {...fieldA11y('moneda', errors.moneda)}
              className="cf-select-line"
              value={moneda}
              disabled={disabled}
              onChange={(e) => set('moneda', e.target.value)}
            >
              {monedas.map((c) => (
                <option key={c} value={c}>{`${simboloMoneda(c)} · ${c}`}</option>
              ))}
            </select>
          </Field>
        </div>
      ) : null}

      <div className="grid sm:grid-cols-2 gap-8 mt-8">
        <Field id="principal_amount" label="Monto" error={errors.principal_amount} hint={politicaMonto}>
          <Prefixed prefix={simboloMoneda(moneda)}>
            <input
              {...fieldA11y('principal_amount', errors.principal_amount, politicaMonto)}
              className="cf-input cf-input--large"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              value={draft.principal_amount}
              disabled={disabled}
              onChange={(e) => set('principal_amount', e.target.value)}
            />
          </Prefixed>
        </Field>
        <Field id="loan_officer" label="Oficial asignado" error={errors.loan_officer}>
          <input {...fieldA11y('loan_officer', errors.loan_officer)} className="cf-input cf-input--readonly" value={officer || '—'} readOnly />
        </Field>
      </div>

      <Field id="purpose" label="Propósito" error={errors.purpose} className="mt-8">
        <input
          {...fieldA11y('purpose', errors.purpose)}
          className="cf-input"
          placeholder="Para qué es el préstamo"
          value={draft.purpose}
          disabled={disabled}
          onChange={(e) => set('purpose', e.target.value)}
        />
      </Field>
      <Field id="notes" label="Notas internas" error={errors.notes} className="mt-8">
        <textarea
          {...fieldA11y('notes', errors.notes)}
          className="cf-input"
          rows={2}
          placeholder="Solo las ve tu equipo"
          value={draft.notes}
          disabled={disabled}
          onChange={(e) => set('notes', e.target.value)}
        />
      </Field>
    </div>
  );
}
