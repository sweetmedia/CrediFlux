import { Bath, BedDouble, Layers, Ruler, type LucideIcon } from 'lucide-react';
import { currencyOf, formatMoneyIn } from '@/lib/constructora/money';
import type { PublicUnit } from '@/lib/api/constructora-public';

function ImageWithFallback({ src, alt }: { src: string; alt: string }) {
  return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" className="w-full rounded border border-forest-900/10 object-contain" />;
}

/** «2.0» → «2», «2.50» → «2.5»: los baños llegan como decimal. */
const trimDecimal = (value: string) => (Number.isFinite(Number(value)) ? String(Number(value)) : value);

function Fact({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 border-b border-forest-900/[0.06] py-2.5">
      <Icon className="h-4 w-4 shrink-0 text-sage-600" aria-hidden="true" strokeWidth={1.75} />
      <span className="text-sage-600">{label}</span>
      <span className="ml-auto text-right font-medium text-forest-900">{children}</span>
    </li>
  );
}

/** Ficha de la unidad elegida. El precio sólo sale si la API lo mandó (`price` no nulo). */
export function UnitDetail({ unit }: { unit: PublicUnit }) {
  const label = `${unit.building} · ${unit.number}`;
  const baths = trimDecimal(unit.bathrooms);
  return (
    <section aria-label={`Unidad seleccionada ${label}`} className="cf-card p-5">
      {unit.floor_plan_url && (
        <div className="mb-4">
          <ImageWithFallback src={unit.floor_plan_url} alt={`Plano de la unidad ${label}`} />
        </div>
      )}
      <div className="cf-eyebrow">Unidad seleccionada</div>
      <h2 className="mt-1 font-display text-[22px] font-semibold text-forest-900">{label}</h2>
      <p className="text-[13px] text-sage-600">{unit.type}</p>
      <ul className="mt-4 border-t border-forest-900/[0.06] text-[13px]" aria-label="Características">
        <Fact icon={BedDouble} label={unit.bedrooms === 1 ? 'Habitación' : 'Habitaciones'}>{unit.bedrooms}</Fact>
        <Fact icon={Bath} label={baths === '1' ? 'Baño' : 'Baños'}>{baths}</Fact>
        <Fact icon={Ruler} label="Área"><span className="cf-mono">{unit.area_m2} m²</span></Fact>
        <Fact icon={Layers} label="Piso">{unit.floor}</Fact>
      </ul>
      <dl className="text-[13px]">
        <div className="flex items-baseline justify-between pt-3">
          <dt className="text-sage-600">Precio</dt>
          <dd className="cf-mono text-[15px] font-medium text-forest-900">{unit.price === null ? 'Consultar' : formatMoneyIn(unit.price, currencyOf(unit.currency))}</dd>
        </div>
      </dl>
    </section>
  );
}
