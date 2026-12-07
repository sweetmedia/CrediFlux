import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { UNIT_STATUS_LABELS } from '@/lib/constructora/labels';
import { formatMoneyIn, toCents } from '@/lib/constructora/money';
import type { Building, Unit, UnitStatus } from '@/types/constructora';

interface UnitMapProps {
  units: Unit[];
  buildings: Building[];
  /** Las celdas que devuelven false quedan con `aria-disabled` y no se eligen. */
  selectable?: (unit: Unit) => boolean;
  selectedId?: string | null;
  onSelect: (unit: Unit) => void;
  /** Precio abreviado dentro de la celda (por omisión sí). */
  showPrice?: boolean;
}

const SHORT: Record<UnitStatus, string> = { disponible: 'Libre', bloqueada: 'Bloq.', vendida: 'Vend.' };

/** El color es un refuerzo: cada celda además dice su estado con texto (y en el `aria-label`). */
const TONE: Record<UnitStatus, string> = {
  disponible: 'border border-forest-900/30 bg-white text-forest-900',
  bloqueada: 'border border-sun-500 bg-sun-300 text-forest-900',
  vendida: 'border border-forest-900 bg-forest-900 text-white',
};

/** «155.0k», «1.25M»: el precio cabe en una celda. Lo que redondearía a «1000.0k» ya sale en millones. */
export function abbreviatePrice(amount: string): string {
  const cents = toCents(amount);
  // 999,950.00 en adelante redondea a 1000.0k con un decimal: es «1.00M».
  if (cents >= 99_995_000) return `${(cents / 100_000_000).toFixed(2)}M`;
  return `${(cents / 100_000).toFixed(1)}k`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Columna de una unidad dentro del piso: los dos últimos caracteres del número («601» → «01»). */
const columnOf = (u: Unit) => u.number.slice(-2);

function BuildingGrid({ building, units, selectable, selectedId, onSelect, showPrice }: {
  building: Building; units: Unit[]; selectable?: (u: Unit) => boolean; selectedId?: string | null;
  onSelect: (u: Unit) => void; showPrice: boolean;
}) {
  const columns = useMemo(() => Array.from(new Set(units.map(columnOf))).sort(), [units]);
  const floors = useMemo(() => Array.from(new Set(units.map((u) => u.floor))).sort((a, b) => b - a), [units]);
  const sold = units.filter((u) => u.status === 'vendida').length;
  const free = units.filter((u) => u.status === 'disponible').length;
  const blocked = units.filter((u) => u.status === 'bloqueada').length;

  return (
    <div role="group" aria-label={building.name} className="min-w-0 flex-1">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className="font-display text-[13px] font-semibold text-forest-900">{building.name}</span>
        <span className="cf-mono text-[11px] text-sage-600">
          {plural(sold, 'vendida', 'vendidas')} · {plural(free, 'libre', 'libres')}
          {blocked > 0 && ` · ${plural(blocked, 'bloqueada', 'bloqueadas')}`}
        </span>
      </div>
      {units.length === 0 ? (
        <p className="text-[12px] text-sage-600">Sin unidades.</p>
      ) : (
        <div className="space-y-1">
          {floors.map((floor) => (
            <div key={floor} data-floor={floor} className="flex items-stretch gap-1">
              <span className="flex w-7 shrink-0 items-center font-mono text-[10px] text-sage-600">P{floor}</span>
              <div className="grid flex-1 gap-1" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
                {columns.map((col) => {
                  const unit = units.find((u) => u.floor === floor && columnOf(u) === col);
                  if (!unit) return <span key={col} aria-hidden="true" />;
                  const enabled = selectable ? selectable(unit) : true;
                  const label = `${unit.building_name} · ${unit.number} · ${UNIT_STATUS_LABELS[unit.status]} · ${formatMoneyIn(unit.list_price, unit.currency)}`;
                  return (
                    <button
                      key={col}
                      type="button"
                      aria-label={label}
                      aria-pressed={selectedId === unit.id}
                      aria-disabled={enabled ? undefined : true}
                      title={label}
                      onClick={() => enabled && onSelect(unit)}
                      className={cn(
                        'flex min-h-[44px] min-w-0 flex-col items-center justify-center rounded px-1 py-1 text-center leading-tight',
                        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-900',
                        TONE[unit.status],
                        enabled ? 'cursor-pointer hover:opacity-80' : 'cursor-not-allowed opacity-60',
                        selectedId === unit.id && 'ring-2 ring-forest-900 ring-offset-2',
                      )}
                    >
                      <span className="font-mono text-[12px] font-medium">{unit.number}</span>
                      <span className="text-[9px] uppercase tracking-wide">{SHORT[unit.status]}</span>
                      {showPrice && <span className="font-mono text-[10px]">{abbreviatePrice(unit.list_price)}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Una rejilla por edificio, pisos de arriba abajo. Presentacional: el estado de la selección es del padre. */
export function UnitMap({ units, buildings, selectable, selectedId, onSelect, showPrice = true }: UnitMapProps) {
  const ordered = useMemo(() => [...buildings].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })), [buildings]);
  return (
    <div className="flex flex-col gap-8 md:flex-row md:flex-wrap">
      {ordered.map((b) => (
        <BuildingGrid
          key={b.id}
          building={b}
          units={units.filter((u) => u.building === b.id)}
          selectable={selectable}
          selectedId={selectedId}
          onSelect={onSelect}
          showPrice={showPrice}
        />
      ))}
    </div>
  );
}
