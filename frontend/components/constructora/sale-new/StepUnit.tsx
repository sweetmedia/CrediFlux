import { Alert, AlertDescription } from '@/components/ui/alert';
import { MoneyText } from '@/components/constructora/MoneyText';
import { ProjectSelect } from '@/components/constructora/ProjectSelect';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { UnitMap } from '@/components/constructora/UnitMap';
import { useBuildings, useProject, useProjectUnits } from '@/hooks/useConstructora';
import { constructoraError, forbiddenMessage } from '@/lib/constructora/errors';
import { EMPTY_PLAN, planDefaults, type WizardState } from '@/lib/constructora/sale-wizard';
import type { Unit } from '@/types/constructora';

interface StepUnitProps {
  state: WizardState;
  onChange: (patch: Partial<WizardState>) => void;
  /** Aviso sobre la unidad (la de un borrador que ya no está disponible, o la que se tomó). */
  notice?: string | null;
}

/** Paso 2: proyecto y unidad. Sólo las `disponible` se eligen; las demás se ven pero no se tocan. */
export function StepUnit({ state, onChange, notice }: StepUnitProps) {
  const projectQ = useProject(state.project || undefined);
  const unitsQ = useProjectUnits(state.project || undefined);
  const buildingsQ = useBuildings({ project: state.project, page_size: 500 }, { enabled: !!state.project });
  const units = unitsQ.data ?? [];
  const chosen = units.find((u) => u.id === state.unit);

  const select = (unit: Unit) =>
    onChange({
      unit: unit.id,
      unitLabel: `${unit.building_name} · ${unit.number}`,
      plan: planDefaults(unit, projectQ.data),
      lines: null,
      entrega: null,
    });

  return (
    <div className="grid grid-cols-12 gap-y-12 lg:gap-x-12">
      <section className="col-span-12 min-w-0 lg:col-span-8">
        <div className="cf-sec__head" style={{ marginBottom: 20 }}>
          <div className="cf-sec__eyebrow">Paso 02</div>
          <h2 className="cf-sec__title">¿Qué unidad compra?</h2>
          <p className="cf-sec__desc">Sólo se pueden elegir unidades disponibles. Las bloqueadas y las vendidas se ven pero no se eligen.</p>
        </div>
        {notice && <Alert variant="destructive" className="mb-5" role="alert"><AlertDescription>{notice}</AlertDescription></Alert>}
        <div className="mb-6 max-w-md">
          <ProjectSelect
            value={state.project}
            onChange={(project) => onChange({ project, unit: null, unitLabel: '', plan: { ...EMPTY_PLAN }, lines: null, entrega: null })}
          />
        </div>
        {!state.project ? (
          <p className="text-[13px] text-sage-600">Elige un proyecto para ver sus unidades.</p>
        ) : unitsQ.error || buildingsQ.error ? (
          <Alert variant="destructive"><AlertDescription>{forbiddenMessage(unitsQ.error ?? buildingsQ.error, 'constructora.projects.view', 'las unidades') ?? constructoraError(unitsQ.error ?? buildingsQ.error, 'No se pudieron cargar las unidades.')}</AlertDescription></Alert>
        ) : unitsQ.isLoading || buildingsQ.isLoading ? (
          <p role="status" aria-busy="true">Cargando…</p>
        ) : (
          <UnitMap
            units={units}
            buildings={buildingsQ.data?.results ?? []}
            selectable={(u) => u.status === 'disponible' && !!projectQ.data}
            selectedId={state.unit}
            onSelect={select}
          />
        )}
      </section>

      <aside className="col-span-12 min-w-0 lg:col-span-4">
        <div className="rounded border border-forest-900/10 bg-white">
          <div className="border-b border-forest-900/[0.06] px-5 pb-3 pt-4">
            <div className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Unidad elegida</div>
            {chosen ? (
              <div className="mt-1 flex items-center justify-between">
                <span className="font-display text-[20px] font-semibold text-forest-900">{chosen.building_name} · {chosen.number}</span>
                <StatusBadge kind="unit" value={chosen.status} />
              </div>
            ) : (
              <p className="mt-1 text-[13px] text-sage-600">{state.unitLabel || 'Ninguna todavía'}</p>
            )}
          </div>
          {chosen && (
            <dl className="px-5 py-2 text-[13px]">
              <div className="flex justify-between border-b border-forest-900/[0.06] py-2"><dt className="text-sage-600">Tipo</dt><dd className="text-forest-900">{chosen.unit_type_name}</dd></div>
              <div className="flex justify-between border-b border-forest-900/[0.06] py-2"><dt className="text-sage-600">Área</dt><dd className="cf-mono text-forest-900">{chosen.area_m2} m²</dd></div>
              <div className="flex justify-between py-2"><dt className="text-sage-600">Precio de lista</dt><dd><MoneyText amount={chosen.list_price} currency={chosen.currency} /></dd></div>
            </dl>
          )}
          <p className="px-5 pb-4 text-[12px] text-sage-600">Al confirmar la venta, la unidad pasa a <b className="text-forest-900">vendida</b> y queda amarrada al comprador.</p>
        </div>
      </aside>
    </div>
  );
}
