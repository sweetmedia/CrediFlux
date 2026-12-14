import { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable } from '@/components/ui/data-table';
import { BulkUnitsDialog } from '@/components/constructora/BulkUnitsDialog';
import { BuildingDialog, UnitTypeDialog } from '@/components/constructora/InventoryDialogs';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import type { Building, Unit, UnitType } from '@/types/constructora';

interface ProjectInventoryProps {
  projectId: string;
  units: Unit[];
  buildings: Building[];
  unitTypes: UnitType[];
  /** Avisos «Mostrando N de M» cuando la lista del servidor es más larga de lo recibido. */
  moreBuildings?: number;
  moreTypes?: number;
}

type Dialog =
  | { kind: 'building'; building?: Building }
  | { kind: 'type'; unitType?: UnitType }
  | { kind: 'bulk'; building: Building };

type Removal = { kind: 'building'; item: Building } | { kind: 'type'; item: UnitType };

/** Pestaña «Inventario» (con `projects.manage`): edificios, tipos de unidad y «Generar unidades». */
export function ProjectInventory({ projectId, units, buildings, unitTypes, moreBuildings, moreTypes }: ProjectInventoryProps) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const removeBuilding = useConstructoraMutation((id: string) => constructoraAPI.deleteBuilding(id));
  const removeType = useConstructoraMutation((id: string) => constructoraAPI.deleteUnitType(id));

  const buildingColumns = useMemo<ColumnDef<Building, any>[]>(
    () => [
      { id: 'name', header: 'Edificio', accessorFn: (b) => b.name, cell: ({ row }) => <span className="font-medium text-forest-900">{row.original.name}</span>, meta: { type: 'text' } },
      { id: 'floors', header: 'Pisos', accessorFn: (b) => b.floors, cell: ({ row }) => <span className="cf-mono">{row.original.floors}</span>, meta: { type: 'num' } },
      {
        id: 'units', header: 'Unidades',
        accessorFn: (b) => units.filter((u) => u.building === b.id).length,
        cell: ({ getValue }) => <span className="cf-mono">{getValue() as number}</span>,
        meta: { type: 'num' },
      },
      {
        id: 'actions', header: () => <span className="sr-only">Acciones</span>, meta: { sortable: false },
        cell: ({ row }) => {
          const b = row.original;
          return (
            <div className="flex justify-end gap-1">
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" aria-label={`Generar unidades de ${b.name}`} onClick={() => setDialog({ kind: 'bulk', building: b })}>Generar unidades</button>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Editar ${b.name}`} onClick={() => setDialog({ kind: 'building', building: b })}>Editar</button>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Eliminar ${b.name}`} onClick={() => setRemoval({ kind: 'building', item: b })}>Eliminar</button>
            </div>
          );
        },
      },
    ],
    [units],
  );

  const typeColumns = useMemo<ColumnDef<UnitType, any>[]>(
    () => [
      { id: 'name', header: 'Tipo', accessorFn: (t) => t.name, cell: ({ row }) => <span className="font-medium text-forest-900">{row.original.name}</span>, meta: { type: 'text' } },
      { id: 'area', header: 'm²', accessorFn: (t) => t.area_m2, cell: ({ row }) => <span className="cf-mono">{row.original.area_m2}</span>, meta: { type: 'num' } },
      { id: 'bedrooms', header: 'Hab.', accessorFn: (t) => t.bedrooms, cell: ({ row }) => <span className="cf-mono">{row.original.bedrooms}</span>, meta: { type: 'num' } },
      { id: 'bathrooms', header: 'Baños', accessorFn: (t) => t.bathrooms, cell: ({ row }) => <span className="cf-mono">{row.original.bathrooms}</span>, meta: { type: 'num' } },
      {
        id: 'plan', header: 'Plano', accessorFn: (t) => (t.floor_plan ? 'Con plano' : 'Sin plano'),
        cell: ({ row }) =>
          row.original.floor_plan
            ? <a href={row.original.floor_plan} target="_blank" rel="noreferrer" className="underline hover:text-forest-900">Ver plano</a>
            : <span className="text-sage-600">Sin plano</span>,
        meta: { type: 'text' },
      },
      {
        id: 'actions', header: () => <span className="sr-only">Acciones</span>, meta: { sortable: false },
        cell: ({ row }) => (
          <div className="flex justify-end gap-1">
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Editar ${row.original.name}`} onClick={() => setDialog({ kind: 'type', unitType: row.original })}>Editar</button>
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Eliminar ${row.original.name}`} onClick={() => setRemoval({ kind: 'type', item: row.original })}>Eliminar</button>
          </div>
        ),
      },
    ],
    [],
  );

  async function confirmRemoval() {
    if (!removal) return;
    try {
      if (removal.kind === 'building') await removeBuilding.mutateAsync(removal.item.id);
      else await removeType.mutateAsync(removal.item.id);
      toast.success(removal.kind === 'building' ? 'Edificio eliminado' : 'Tipo eliminado');
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo eliminar.'));
    }
  }

  const close = () => setDialog(null);

  return (
    <div className="space-y-12">
      <section aria-labelledby="inv-b-t">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="inv-b-t" className="cf-sec__title" style={{ fontSize: 18 }}>Edificios</h2>
            <p className="mt-1 text-[13px] text-sage-600">«Generar unidades» crea de una vez las unidades por piso y posición.</p>
          </div>
          <button type="button" className="cf-btn cf-btn--primary" onClick={() => setDialog({ kind: 'building' })}>Nuevo edificio</button>
        </div>
        {!!moreBuildings && <p className="mb-3 text-[12px] text-sage-600">Mostrando {buildings.length} de {moreBuildings}</p>}
        <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
          <DataTable columns={buildingColumns} data={buildings} initialSort={{ id: 'name', desc: false }}
            empty={<p className="py-4 text-center text-[13px] text-sage-600">Todavía no hay edificios.</p>} />
        </div>
      </section>

      <section aria-labelledby="inv-t-t">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="inv-t-t" className="cf-sec__title" style={{ fontSize: 18 }}>Tipos de unidad</h2>
            <p className="mt-1 text-[13px] text-sage-600">Cada tipo define el área, las habitaciones y el plano que heredan sus unidades.</p>
          </div>
          <button type="button" className="cf-btn cf-btn--primary" onClick={() => setDialog({ kind: 'type' })}>Nuevo tipo</button>
        </div>
        {!!moreTypes && <p className="mb-3 text-[12px] text-sage-600">Mostrando {unitTypes.length} de {moreTypes}</p>}
        <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
          <DataTable columns={typeColumns} data={unitTypes} initialSort={{ id: 'name', desc: false }}
            empty={<p className="py-4 text-center text-[13px] text-sage-600">Todavía no hay tipos de unidad.</p>} />
        </div>
      </section>

      {dialog?.kind === 'building' && <BuildingDialog projectId={projectId} building={dialog.building} onClose={close} />}
      {dialog?.kind === 'type' && <UnitTypeDialog projectId={projectId} unitType={dialog.unitType} onClose={close} />}
      {dialog?.kind === 'bulk' && <BulkUnitsDialog building={dialog.building} unitTypes={unitTypes} onClose={close} />}

      <ConfirmDialog
        open={!!removal}
        onOpenChange={(open) => !open && setRemoval(null)}
        title={removal?.kind === 'type' ? 'Eliminar tipo de unidad' : 'Eliminar edificio'}
        description={
          removal
            ? removal.kind === 'type'
              ? `Se elimina el tipo ${removal.item.name}. No se puede si tiene unidades.`
              : `Se elimina ${removal.item.name}. No se puede si tiene unidades.`
            : undefined
        }
        confirmLabel="Eliminar"
        variant="destructive"
        onConfirm={confirmRemoval}
      />
    </div>
  );
}
