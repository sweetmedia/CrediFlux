import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { abbreviatePrice } from '@/components/constructora/UnitMap';
import { formatMoneyIn } from '@/lib/constructora/money';
import type { PublicUnit } from '@/lib/api/constructora-public';

const columnOf = (u: PublicUnit) => u.number.slice(-2);
const STATUS_LABEL = { disponible: 'Disponible', no_disponible: 'No disponible' } as const;

/**
 * Mapa de la página pública: una rejilla por edificio, pisos de arriba abajo. Sólo dos estados
 * (`disponible` / `no_disponible`); la API no distingue reservada de vendida y aquí tampoco.
 * Una celda no disponible no se elige.
 */
export function PublicUnitMap({ units, selectedId, onSelect }: {
  units: PublicUnit[]; selectedId: string | null; onSelect: (unit: PublicUnit) => void;
}) {
  const buildings = useMemo(() => {
    const names = Array.from(new Set(units.map((u) => u.building)));
    return names.sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  }, [units]);

  return (
    <div className="flex flex-col gap-8">
      {buildings.map((name) => {
        const own = units.filter((u) => u.building === name);
        const columns = Array.from(new Set(own.map(columnOf))).sort();
        const floors = Array.from(new Set(own.map((u) => u.floor))).sort((a, b) => b - a);
        const free = own.filter((u) => u.status === 'disponible').length;
        return (
          <div key={name} role="group" aria-label={name}>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <span className="font-display text-[14px] font-semibold text-forest-900">{name}</span>
              <span className="cf-mono text-[11px] text-sage-600">{free} {free === 1 ? 'disponible' : 'disponibles'}</span>
            </div>
            {/* El relleno deja sitio al marco de la unidad elegida (4 px por fuera), que el recorte del scroll cortaba; el margen negativo conserva la alineación. */}
            <div data-map-scroll className="relative -m-1.5 overflow-x-auto p-1.5">
            <div className="space-y-1" style={{ minWidth: 28 + columns.length * 48 }}>
              {floors.map((floor) => (
                <div key={floor} className="flex items-stretch gap-1">
                  <span className="flex w-7 shrink-0 items-center font-mono text-[10px] text-sage-600">P{floor}</span>
                  <div className="grid flex-1 gap-1" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(44px, 1fr))` }}>
                    {columns.map((col) => {
                      const unit = own.find((u) => u.floor === floor && columnOf(u) === col);
                      if (!unit) return <span key={col} aria-hidden="true" />;
                      const available = unit.status === 'disponible';
                      const priced = available && unit.price !== null;
                      // El precio de la celda va abreviado y sin símbolo: el nombre accesible lo dice entero.
                      const label = `${unit.building} · ${unit.number} · ${STATUS_LABEL[unit.status]}${priced ? ` · ${formatMoneyIn(unit.price as string, unit.currency)}` : ''}`;
                      return (
                        <button
                          key={col}
                          type="button"
                          aria-label={label}
                          aria-pressed={selectedId === unit.id}
                          aria-disabled={available ? undefined : true}
                          title={label}
                          onClick={() => available && onSelect(unit)}
                          className={cn(
                            'flex min-h-[44px] min-w-0 flex-col items-center justify-center rounded px-1 py-1 text-center leading-tight',
                            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-900',
                            available
                              ? 'cursor-pointer border border-forest-900/30 bg-white text-forest-900 hover:opacity-80'
                              : 'cursor-not-allowed border border-transparent bg-forest-900/10 text-forest-900/50',
                            selectedId === unit.id && 'ring-2 ring-forest-900 ring-offset-2',
                          )}
                        >
                          <span className="font-mono text-[12px] font-medium">{unit.number}</span>
                          <span className="text-[9px] uppercase tracking-wide">{available ? 'Libre' : 'No disp.'}</span>
                          {priced && <span className="font-mono text-[10px]">{abbreviatePrice(unit.price as string)}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
