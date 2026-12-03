import { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow } from '@/components/constructora/FieldRow';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import type { Building, BulkUnitsResult, UnitType } from '@/types/constructora';

const MAX_UNITS = 500;

interface Position {
  key: number;
  suffix: string;
  unitType: string;
}

/**
 * «Generar unidades» de un edificio: para cada posición del piso («01», «02»…) un tipo, y un
 * rango de pisos. Crea una unidad por piso y posición con el precio del proyecto; las que ya
 * existen se omiten. Al terminar queda abierto con el resultado.
 */
export function BulkUnitsDialog({ building, unitTypes, onClose }: { building: Building; unitTypes: UnitType[]; onClose: () => void }) {
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState(String(building.floors));
  const [positions, setPositions] = useState<Position[]>([{ key: 1, suffix: '01', unitType: unitTypes[0]?.id ?? '' }]);
  const [nextKey, setNextKey] = useState(2);
  const [result, setResult] = useState<BulkUnitsResult | null>(null);
  const [general, setGeneral] = useState<string | null>(null);

  const run = useConstructoraMutation((body: Parameters<typeof constructoraAPI.bulkUnits>[1]) =>
    constructoraAPI.bulkUnits(building.id, body),
  );

  const floors = useMemo(() => {
    const a = Number(from);
    const b = Number(to);
    if (!/^\d+$/.test(from) || !/^\d+$/.test(to) || a < 1 || b < a) return [];
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }, [from, to]);

  const suffixes = positions.map((p) => p.suffix);
  const problem =
    unitTypes.length === 0 ? 'Crea primero un tipo de unidad.'
    : floors.length === 0 ? 'Indica un rango de pisos válido.'
    : Number(to) > building.floors ? `El edificio sólo tiene ${building.floors} pisos.`
    : positions.some((p) => !/^\d{2}$/.test(p.suffix)) ? 'Cada sufijo son dos dígitos (01, 02…).'
    : new Set(suffixes).size !== suffixes.length ? 'Los sufijos no pueden repetirse.'
    : positions.some((p) => !p.unitType) ? 'Elige el tipo de cada posición.'
    : floors.length * positions.length > MAX_UNITS ? `Son demasiadas: el máximo es ${MAX_UNITS} unidades por vez.`
    : null;
  const total = floors.length * positions.length;

  function update(key: number, patch: Partial<Position>) {
    setPositions((list) => list.map((p) => (p.key === key ? { ...p, ...patch } : p)));
  }

  function generate() {
    if (problem) return;
    setGeneral(null);
    run.mutate(
      { positions: positions.map((p) => ({ suffix: p.suffix, unit_type: p.unitType })), floors },
      {
        onSuccess: (res) => setResult(res),
        onError: (err) => setGeneral(constructoraError(err, 'No se pudieron generar las unidades.')),
      },
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !run.isPending && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Generar unidades — {building.name}</DialogTitle>
          <DialogDescription>
            Una unidad por piso y posición, con el precio base del proyecto más el precio por piso. Las que ya existen se omiten.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-5">
            <p role="status" className="text-[14px] text-forest-900">
              {result.created} {result.created === 1 ? 'creada' : 'creadas'}, {result.skipped} {result.skipped === 1 ? 'omitida' : 'omitidas'}
            </p>
            <div className="flex justify-end"><button type="button" className="cf-btn cf-btn--primary" onClick={onClose}>Listo</button></div>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); generate(); }} noValidate className="space-y-5">
            {general && <Alert variant="destructive" role="alert"><AlertDescription>{general}</AlertDescription></Alert>}

            <div className="grid grid-cols-2 gap-6">
              <FieldRow id="bulk-from" label="Desde el piso">
                {(p) => <input {...p} inputMode="numeric" className="cf-input cf-input--mono" value={from} onChange={(e) => setFrom(e.target.value)} />}
              </FieldRow>
              <FieldRow id="bulk-to" label="Hasta el piso">
                {(p) => <input {...p} inputMode="numeric" className="cf-input cf-input--mono" value={to} onChange={(e) => setTo(e.target.value)} />}
              </FieldRow>
            </div>

            <fieldset className="space-y-3">
              <legend className="cf-label">Posiciones por piso</legend>
              {positions.map((p, i) => (
                <div key={p.key} className="flex items-end gap-4">
                  <FieldRow id={`bulk-suffix-${p.key}`} label={`Sufijo de la posición ${i + 1}`} className="w-24">
                    {(f) => <input {...f} maxLength={2} className="cf-input cf-input--mono" value={p.suffix} onChange={(e) => update(p.key, { suffix: e.target.value })} />}
                  </FieldRow>
                  <FieldRow id={`bulk-type-${p.key}`} label={`Tipo de la posición ${i + 1}`} className="flex-1">
                    {(f) => (
                      <select {...f} className="cf-select-line" value={p.unitType} onChange={(e) => update(p.key, { unitType: e.target.value })}>
                        <option value="">Elige un tipo</option>
                        {unitTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    )}
                  </FieldRow>
                  {positions.length > 1 && (
                    <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Quitar la posición ${i + 1}`}
                      onClick={() => setPositions((list) => list.filter((x) => x.key !== p.key))}>
                      Quitar
                    </button>
                  )}
                </div>
              ))}
              <button
                type="button" className="cf-btn cf-btn--secondary cf-btn--sm"
                onClick={() => {
                  setPositions((list) => [...list, { key: nextKey, suffix: String(list.length + 1).padStart(2, '0'), unitType: unitTypes[0]?.id ?? '' }]);
                  setNextKey((k) => k + 1);
                }}
              >
                Agregar posición
              </button>
            </fieldset>

            <p className="text-[13px] text-sage-600" aria-live="polite">
              {problem ?? `Se crearán hasta ${total} ${total === 1 ? 'unidad' : 'unidades'} (${floors.length} ${floors.length === 1 ? 'piso' : 'pisos'} × ${positions.length} ${positions.length === 1 ? 'posición' : 'posiciones'}).`}
            </p>

            <div className="flex justify-end gap-3">
              <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={run.isPending}>Cancelar</button>
              <button type="submit" className="cf-btn cf-btn--primary" disabled={run.isPending || !!problem}>
                {run.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Generar
              </button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
