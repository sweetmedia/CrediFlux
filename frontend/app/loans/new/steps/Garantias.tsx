import { parseMoney } from '@/app/customers/new/schema';
import { COLLATERAL_TYPES, emptyCollateral, type CollateralDraft, type CollateralType, simboloPorDefecto } from '../schema';
import { Field, GroupError, Prefixed, SecHead, fieldA11y, type LoanStepProps } from './ui';
import { VEHICLE_BRANDS, VEHICLE_BRAND_MODELS, VEHICLE_YEARS } from './vehiculos';

const MAX_COLLATERALS = 5;

type MetaField = { key: string; label: string; mono?: boolean; upper?: boolean; placeholder?: string };

const META_FIELDS: Partial<Record<CollateralType, MetaField[]>> = {
  vehicle: [
    { key: 'plate', label: 'Placa', mono: true, upper: true },
    { key: 'color', label: 'Color' },
    { key: 'vin', label: 'VIN · chasis', mono: true, upper: true },
  ],
  property: [
    { key: 'address', label: 'Dirección del inmueble' },
    { key: 'size_sqm', label: 'Tamaño (m²)', mono: true },
    { key: 'title_deed_number', label: 'No. de título', mono: true },
    { key: 'registry_number', label: 'No. de registro', mono: true },
  ],
  equipment: [
    { key: 'brand', label: 'Marca' },
    { key: 'model', label: 'Modelo' },
    { key: 'serial_number', label: 'Número de serie', mono: true },
  ],
};

function Ltv({ principal, value }: { principal?: number; value?: number }) {
  if (!principal || !value) {
    return <p className="mt-2 text-[12px] text-sage-600">Se calcula con el monto del préstamo y el valor tasado.</p>;
  }
  const pct = (principal / value) * 100;
  return (
    <>
      <div className="mt-2 font-mono text-[24px] font-medium">{pct.toFixed(1)}%</div>
      <div className="cf-meter mt-2" aria-hidden="true">
        <span style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </>
  );
}

export function Garantias({ draft, set, errors, policy, disabled }: LoanStepProps) {
  const cols = draft.collaterals;
  const principal = parseMoney(draft.principal_amount);
  const update = (i: number, patch: Partial<CollateralDraft>) =>
    set('collaterals', cols.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const setMeta = (i: number, key: string, value: string) => {
    const meta = { ...cols[i].metadata, [key]: value };
    if (key === 'brand' && cols[i].collateral_type === 'vehicle') meta.model = '';
    update(i, { metadata: meta });
  };
  const setType = (i: number, t: CollateralType) => update(i, { collateral_type: t, metadata: {}, description: cols[i].description });

  return (
    <div>
      <SecHead
        n={4}
        optional
        title="Garantías"
        desc={
          draft.loan_type === 'auto'
            ? 'Bienes que respaldan el préstamo. Para vehículo se registra el vehículo con su tasación.'
            : 'Bienes que respaldan el préstamo. Si no hay, continúa sin garantía.'
        }
      />

      {cols.length === 0 ? (
        <>
          <div className="cf-label" id="lbl-col">
            Tipo de garantía
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-1" role="radiogroup" aria-labelledby="lbl-col">
            <label className="opt min-w-0">
              <input type="radio" name="col-new" checked readOnly />
              <div className="opt__title">Sin garantía</div>
            </label>
            {COLLATERAL_TYPES.map((t) => (
              <label key={t.value} className="opt min-w-0">
                <input type="radio" name="col-new" checked={false} disabled={disabled} onChange={() => set('collaterals', [emptyCollateral(t.value)])} />
                <div className="opt__title">{t.label}</div>
              </label>
            ))}
          </div>
        </>
      ) : null}

      {cols.map((c, i) => {
        const id = (k: string) => `collateral-${i}-${k}`;
        const valor = parseMoney(c.estimated_value);
        const marca = c.metadata.brand ?? '';
        const conDescripcion = !['vehicle', 'property', 'equipment'].includes(c.collateral_type);
        return (
          <section key={i} className={i > 0 ? 'mt-10 pt-8 cf-rule-t' : ''} aria-label={`Garantía ${i + 1}`}>
            <div className="rail-h">
              <span>Garantía {i + 1}</span>
              <button type="button" className="text-[12px] underline" disabled={disabled} onClick={() => set('collaterals', cols.filter((_, k) => k !== i))}>
                Quitar
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-4" role="radiogroup" aria-label={`Tipo de la garantía ${i + 1}`}>
              {COLLATERAL_TYPES.map((t) => (
                <label key={t.value} className="opt min-w-0">
                  <input type="radio" name={`col-${i}`} checked={c.collateral_type === t.value} disabled={disabled} onChange={() => setType(i, t.value)} />
                  <div className="opt__title">{t.label}</div>
                </label>
              ))}
            </div>

            <div className="grid sm:grid-cols-3 gap-x-8 gap-y-6 mt-8">
              {c.collateral_type === 'vehicle' ? (
                <>
                  <Field id={id('brand')} label="Marca" error={errors[id('brand')]}>
                    <select {...fieldA11y(id('brand'), errors[id('brand')])} className="cf-select-line" value={marca} disabled={disabled} onChange={(e) => setMeta(i, 'brand', e.target.value)}>
                      <option value="">Elige la marca</option>
                      {VEHICLE_BRANDS.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field id={id('model')} label="Modelo" error={errors[id('model')]}>
                    <select
                      {...fieldA11y(id('model'), errors[id('model')])}
                      className="cf-select-line"
                      value={c.metadata.model ?? ''}
                      disabled={disabled || !marca}
                      onChange={(e) => setMeta(i, 'model', e.target.value)}
                    >
                      <option value="">{marca ? 'Elige el modelo' : 'Primero la marca'}</option>
                      {(VEHICLE_BRAND_MODELS[marca] ?? []).map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field id={id('year')} label="Año">
                    <select {...fieldA11y(id('year'))} className="cf-select-line" value={c.metadata.year ?? ''} disabled={disabled} onChange={(e) => setMeta(i, 'year', e.target.value)}>
                      <option value="">Elige el año</option>
                      {VEHICLE_YEARS.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </Field>
                </>
              ) : null}
              {(META_FIELDS[c.collateral_type] ?? []).map((f) => (
                <Field key={f.key} id={id(f.key)} label={f.label} error={errors[id(f.key)]} className={f.key === 'address' ? 'sm:col-span-3' : ''}>
                  <input
                    {...fieldA11y(id(f.key), errors[id(f.key)])}
                    className={`cf-input${f.mono ? ' cf-input--mono' : ''}`}
                    value={c.metadata[f.key] ?? ''}
                    disabled={disabled}
                    onChange={(e) => setMeta(i, f.key, f.upper ? e.target.value.toUpperCase() : e.target.value)}
                  />
                </Field>
              ))}
              {conDescripcion ? (
                <Field id={id('description')} label="Descripción" error={errors[id('description')]} className="sm:col-span-3">
                  <input
                    {...fieldA11y(id('description'), errors[id('description')])}
                    className="cf-input"
                    placeholder="Qué es y dónde está"
                    value={c.description}
                    disabled={disabled}
                    onChange={(e) => update(i, { description: e.target.value })}
                  />
                </Field>
              ) : null}
            </div>

            <div className="grid sm:grid-cols-2 gap-8 mt-8">
              <Field id={id('estimated_value')} label="Valor tasado" error={errors[id('estimated_value')]}>
                <Prefixed prefix={simboloPorDefecto(policy)}>
                  <input
                    {...fieldA11y(id('estimated_value'), errors[id('estimated_value')])}
                    className="cf-input cf-input--mono"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={c.estimated_value}
                    disabled={disabled}
                    onChange={(e) => update(i, { estimated_value: e.target.value })}
                  />
                </Prefixed>
              </Field>
              <div className="min-w-0">
                <div className="cf-eyebrow">Préstamo / valor (LTV)</div>
                <Ltv principal={principal} value={valor} />
              </div>
            </div>

            <Field id={id('photo')} label={c.collateral_type === 'vehicle' ? 'Foto del vehículo' : 'Foto o documento'} className="mt-8" hint={c.photo ? c.photo.name : 'Opcional. Una imagen o PDF.'}>
              <input
                {...fieldA11y(id('photo'), undefined, 'hint')}
                type="file"
                accept="image/*,application/pdf"
                className="block w-full text-[12px] text-sage-600"
                disabled={disabled}
                onChange={(e) => update(i, { photo: e.target.files?.[0] ?? null })}
              />
            </Field>
          </section>
        );
      })}

      {cols.length > 0 && cols.length < MAX_COLLATERALS ? (
        <button type="button" className="cf-btn cf-btn--secondary mt-6" disabled={disabled} onClick={() => set('collaterals', [...cols, emptyCollateral('vehicle')])}>
          + Agregar otra garantía
        </button>
      ) : null}
      <GroupError id="collaterals" error={errors.collaterals} />
    </div>
  );
}
