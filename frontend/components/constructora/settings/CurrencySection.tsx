import { FieldRow } from '@/components/constructora/FieldRow';
import { SaveButton, SettingsSection, ToggleRow } from '@/components/constructora/settings/SettingsParts';
import { useSettingsSave } from '@/components/constructora/settings/useSettingsSave';
import { useBaselineDraft } from '@/components/constructora/settings/useBaselineDraft';
import { RATE_SIDE_LABELS } from '@/lib/constructora/settings';
import type { ConstructoraSettings, Currency, RateSide } from '@/types/constructora';

const FIELDS = ['accepted_currencies', 'rate_side', 'show_rate_credit'] as const;
const CURRENCIES: { code: Currency; label: string }[] = [
  { code: 'DOP', label: 'RD$ (pesos)' },
  { code: 'USD', label: 'US$ (dólares)' },
];

const pick = (s: ConstructoraSettings) => ({ accepted_currencies: s.accepted_currencies, rate_side: s.rate_side, show_rate_credit: s.show_rate_credit });

/** Monedas en las que se aceptan pagos, de dónde sale la tasa y si se muestra el crédito de Divisa. */
export function CurrencySection({ settings }: { settings: ConstructoraSettings }) {
  const { draft, set, changes: changesOf, commit } = useBaselineDraft(pick(settings));
  const { submit, errors, pending } = useSettingsSave(FIELDS);
  const changes = changesOf(FIELDS);
  const dirty = Object.keys(changes).length > 0;

  function toggleCurrency(code: Currency, on: boolean) {
    const next = CURRENCIES.map((c) => c.code).filter((c) => (c === code ? on : draft.accepted_currencies.includes(c)));
    if (next.length === 0) return;
    set('accepted_currencies', next);
  }

  return (
    <SettingsSection
      id="cs-moneda" eyebrow="02 · Monedas" title="Monedas y tasa"
      description="Cada proyecto vende en una moneda; los pagos pueden entrar en cualquiera de las aceptadas. La tasa llega sola de Divisa y la oficina puede cambiarla."
    >
      <div className="space-y-5">
        <fieldset aria-describedby="cs-moneda-hint" aria-invalid={errors.accepted_currencies ? true : undefined}>
          <legend className="cf-label">Monedas aceptadas</legend>
          <div className="flex flex-wrap gap-6 pt-1">
            {CURRENCIES.map((c) => {
              const checked = draft.accepted_currencies.includes(c.code);
              return (
                <label key={c.code} className="cf-check-label">
                  <input
                    type="checkbox" className="cf-checkbox" checked={checked}
                    disabled={pending || (checked && draft.accepted_currencies.length === 1)}
                    onChange={(e) => toggleCurrency(c.code, e.target.checked)}
                  />
                  {c.label}
                </label>
              );
            })}
          </div>
          <div className="cf-hint" id="cs-moneda-hint">Debe haber al menos una moneda aceptada.</div>
          {errors.accepted_currencies && <p className="cf-error" role="alert">{errors.accepted_currencies}</p>}
        </fieldset>

        <FieldRow id="cs-rate-side" label="De dónde sale la tasa" error={errors.rate_side} hint="Es la tasa que precarga el formulario de pago.">
          {(p) => (
            <select {...p} className="cf-select-line" value={draft.rate_side} onChange={(e) => set('rate_side', e.target.value as RateSide)}>
              {(Object.keys(RATE_SIDE_LABELS) as RateSide[]).map((side) => <option key={side} value={side}>{RATE_SIDE_LABELS[side]}</option>)}
            </select>
          )}
        </FieldRow>

        <ToggleRow
          id="cs-credit" label="Mostrar el crédito de la tasa"
          hint="Con la tasa automática el crédito «Tasa: Divisa» siempre se muestra, aunque apagues esto. Sólo se oculta cuando la tasa del pago la escribió la oficina a mano."
          checked={draft.show_rate_credit}
          onChange={(v) => set('show_rate_credit', v)}
        />
        {errors.show_rate_credit && <p className="cf-error" role="alert">{errors.show_rate_credit}</p>}

        <div className="flex justify-end">
          <SaveButton dirty={dirty} pending={pending} onClick={() => submit(changes, (saved) => commit(pick(saved), FIELDS))} />
        </div>
      </div>
    </SettingsSection>
  );
}
