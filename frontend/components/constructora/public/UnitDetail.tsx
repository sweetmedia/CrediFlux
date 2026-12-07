import { currencyOf, formatMoneyIn } from '@/lib/constructora/money';
import type { PublicUnit } from '@/lib/api/constructora-public';

function ImageWithFallback({ src, alt }: { src: string; alt: string }) {
  return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" className="w-full rounded border border-forest-900/10 object-contain" />;
}

/** Ficha de la unidad elegida. El precio sólo sale si la API lo mandó (`price` no nulo). */
export function UnitDetail({ unit }: { unit: PublicUnit }) {
  const label = `${unit.building} · ${unit.number}`;
  return (
    <section aria-label={`Unidad seleccionada ${label}`} className="cf-card p-5">
      {unit.floor_plan_url && (
        <div className="mb-4">
          <ImageWithFallback src={unit.floor_plan_url} alt={`Plano de la unidad ${label}`} />
        </div>
      )}
      <div className="cf-eyebrow">Unidad seleccionada</div>
      <h2 className="mt-1 font-display text-[22px] font-semibold text-forest-900">{label}</h2>
      <p className="text-[13px] text-sage-600">
        {unit.type} · {unit.bedrooms} {unit.bedrooms === 1 ? 'habitación' : 'habitaciones'} · {unit.bathrooms} baños · {unit.area_m2} m² · piso {unit.floor}
      </p>
      <dl className="mt-4 border-t border-forest-900/[0.06] text-[13px]">
        <div className="flex justify-between py-2">
          <dt className="text-sage-600">Precio</dt>
          <dd className="cf-mono">{unit.price === null ? 'Consultar' : formatMoneyIn(unit.price, currencyOf(unit.currency))}</dd>
        </div>
      </dl>
    </section>
  );
}
