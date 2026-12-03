import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import Image from '@/components/ui/image';
import Link from '@/lib/navigation/link';
import { UnitDialog } from '@/components/constructora/InventoryDialogs';
import { MoneyText } from '@/components/constructora/MoneyText';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { useConstructoraMutation, useSales } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import type { Unit } from '@/types/constructora';

interface UnitPanelProps {
  unit: Unit;
  canManage: boolean;
  canViewSales: boolean;
  canCreateSale: boolean;
  onClose: () => void;
}

const isPdf = (url: string) => /\.pdf(\?|#|$)/i.test(url);

/**
 * Ficha de la unidad elegida en el mapa: datos, plano efectivo y, según el estado, «Nueva venta»
 * o «Ver venta». La unidad no trae el id de su venta, así que se busca en `sales/?unit=` (sólo con
 * `constructora.sales.view`); una venta cancelada no cuenta.
 */
export function UnitPanel({ unit, canManage, canViewSales, canCreateSale, onClose }: UnitPanelProps) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const needsSale = unit.status !== 'disponible' && canViewSales;
  const sales = useSales({ unit: unit.id, page_size: 50 }, { enabled: needsSale });
  const sale = sales.data?.results.find((s) => s.status !== 'cancelada');
  const remove = useConstructoraMutation(() => constructoraAPI.deleteUnit(unit.id));

  const plan = unit.effective_floor_plan;

  async function confirmDelete() {
    try {
      await remove.mutateAsync();
      toast.success('Unidad eliminada');
      onClose();
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo eliminar la unidad.'));
    }
  }

  return (
    <section className="rounded border border-forest-900/10 bg-white" aria-label={`Unidad ${unit.building_name} · ${unit.number}`}>
      {(unit.photo || plan) && (
        <div className="p-2 pb-0">
          {unit.photo && <Image src={unit.photo} alt={`Foto de ${unit.building_name} · ${unit.number}`} className="h-[150px] w-full rounded object-cover" />}
          {!unit.photo && plan && !isPdf(plan) && (
            <Image src={plan} alt={`Plano de ${unit.building_name} · ${unit.number}`} className="h-[150px] w-full rounded object-contain" />
          )}
        </div>
      )}
      <div className="border-b border-forest-900/[0.06] px-5 pb-3 pt-4">
        <div className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Unidad seleccionada</div>
        <div className="mt-1 flex items-center justify-between gap-3">
          <h2 className="font-display text-[20px] font-semibold text-forest-900">{unit.building_name} · {unit.number}</h2>
          <StatusBadge kind="unit" value={unit.status} />
        </div>
      </div>

      <dl className="px-5 py-2 text-[13px]">
        {([
          ['Tipo', unit.unit_type_name],
          ['Piso', String(unit.floor)],
          ['Área', `${unit.area_m2} m²`],
        ] as const).map(([label, value]) => (
          <div key={label} className="flex justify-between border-b border-forest-900/[0.06] py-2">
            <dt className="text-sage-600">{label}</dt><dd className="cf-mono text-forest-900">{value}</dd>
          </div>
        ))}
        <div className="flex justify-between py-2">
          <dt className="text-sage-600">Precio de lista</dt>
          <dd className="text-forest-900"><MoneyText amount={unit.list_price} currency={unit.currency} /></dd>
        </div>
      </dl>

      {plan && (
        <p className="px-5 text-[12px] text-sage-600">
          {unit.floor_plan ? 'Plano propio de la unidad' : 'Usa el plano del tipo'}
          {' · '}
          <a href={plan} target="_blank" rel="noreferrer" className="underline hover:text-forest-900">
            {isPdf(plan) ? 'ver PDF' : 'abrir plano'}
          </a>
        </p>
      )}

      <div className="flex flex-col gap-2 px-5 pb-5 pt-4">
        {unit.status === 'disponible' && canCreateSale && (
          <Link href={`/constructora/sales/new?unit=${unit.id}`} className="cf-btn cf-btn--primary justify-center">Nueva venta</Link>
        )}
        {needsSale && sales.isLoading && <p role="status" aria-busy="true" className="text-[12px] text-sage-600">Buscando la venta…</p>}
        {needsSale && sale && (
          <Link href={`/constructora/sales/${sale.id}`} className="cf-btn cf-btn--secondary justify-center">Ver venta</Link>
        )}
        {canManage && (
          <>
            <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm justify-center" onClick={() => setEditing(true)}>Editar unidad</button>
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm justify-center" onClick={() => setConfirming(true)}>Eliminar unidad</button>
          </>
        )}
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm justify-center" onClick={onClose}>Cerrar ficha</button>
      </div>

      {editing && <UnitDialog unit={unit} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Eliminar unidad"
        description={`Se elimina la unidad ${unit.building_name} · ${unit.number}. Sólo se puede eliminar una unidad disponible.`}
        confirmLabel="Eliminar"
        variant="destructive"
        onConfirm={confirmDelete}
      />
    </section>
  );
}
