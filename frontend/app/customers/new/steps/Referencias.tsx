import { Plus, X } from 'lucide-react';
import { MAX_REFERENCES, RELATIONSHIP_OPTIONS, emptyReference, type ReferenceDraft } from '../schema';
import { Divider, Field, Prefixed, StepActions, StepHeading, fieldA11y, type StepProps } from './ui';

interface ReferenciasProps extends StepProps {
  onBack: () => void;
  onNext: () => void;
}

export function Referencias({ draft, set, errors, disabled, onBack, onNext }: ReferenciasProps) {
  const refs = draft.references;

  const update = (i: number, patch: Partial<ReferenceDraft>) =>
    set('references', refs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const remove = (i: number) => set('references', refs.filter((_, j) => j !== i));
  const add = () => set('references', [...refs, emptyReference()]);

  return (
    <section>
      <StepHeading title="Referencias personales">
        <p className="text-[12px] text-sage-600">
          Hasta tres personas que puedan dar fe del cliente. Es opcional: las filas vacías no se guardan.
        </p>
      </StepHeading>

      {refs.map((r, i) => {
        const id = (f: string) => `ref-${i}-${f}`;
        return (
          <div key={i} className="mb-8">
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0"><Divider label={`Referencia ${i + 1}`} /></div>
              <button
                type="button"
                className="cf-btn cf-btn--ghost cf-btn--icon mb-3"
                aria-label={`Quitar referencia ${i + 1}`}
                onClick={() => remove(i)}
                disabled={disabled}
              >
                <X aria-hidden="true" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-8 gap-y-6">
              <Field id={id('full_name')} label="Nombre completo" error={errors[id('full_name')]}>
                <input
                  {...fieldA11y(id('full_name'), errors[id('full_name')])}
                  className="cf-input"
                  placeholder="Nombre y apellido"
                  value={r.full_name}
                  disabled={disabled}
                  onChange={(e) => update(i, { full_name: e.target.value })}
                />
              </Field>
              <Field id={id('phone')} label="Teléfono" error={errors[id('phone')]}>
                <Prefixed prefix="+1">
                  <input
                    {...fieldA11y(id('phone'), errors[id('phone')])}
                    type="tel"
                    inputMode="tel"
                    className="cf-input cf-input--mono"
                    placeholder="809-000-0000"
                    value={r.phone}
                    disabled={disabled}
                    onChange={(e) => update(i, { phone: e.target.value })}
                  />
                </Prefixed>
              </Field>
              <Field id={id('relationship')} label="Relación" error={errors[id('relationship')]}>
                <select
                  {...fieldA11y(id('relationship'), errors[id('relationship')])}
                  className="cf-select-line"
                  value={r.relationship}
                  disabled={disabled}
                  onChange={(e) => update(i, { relationship: e.target.value as ReferenceDraft['relationship'] })}
                >
                  <option value="">Seleccionar…</option>
                  {RELATIONSHIP_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </Field>
            </div>
          </div>
        );
      })}

      {refs.length < MAX_REFERENCES ? (
        <button
          type="button"
          className="cf-btn cf-btn--sm border border-dashed border-forest-900/15 text-sage-600 hover:border-forest-900/30"
          onClick={add}
          disabled={disabled}
        >
          <Plus aria-hidden="true" />
          Agregar referencia
        </button>
      ) : null}

      <StepActions onBack={onBack} nextLabel="Revisar y confirmar" onNext={onNext} nextDisabled={disabled} />
    </section>
  );
}
