import { FieldRow } from '@/components/constructora/FieldRow';
import { useSellers } from '@/hooks/useConstructora';
import type { Seller } from '@/types/constructora';

const sellerLabel = (s: Pick<Seller, 'name' | 'kind'>) => `${s.name} · ${s.kind}`;

interface SellerSelectProps {
  /** Id del vendedor; null = quien registra la venta. */
  value: number | null;
  onChange: (seller: number | null) => void;
  id?: string;
}

/** Vendedores desde `sellers/` («Carlos Tejada · externo»); sólo los activos se pueden elegir. */
export function SellerSelect({ value, onChange, id = 'sale-seller' }: SellerSelectProps) {
  const query = useSellers();
  const active = (query.data ?? []).filter((s) => s.is_active);
  return (
    <FieldRow id={id} label="Quién cerró la venta" hint="Queda en la venta para el reporte de comisiones." error={query.error ? 'No se pudo cargar la lista de vendedores.' : undefined}>
      {(p) => (
        <select
          {...p}
          className="cf-select-line"
          value={value === null ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        >
          <option value="">Yo (quien registra la venta)</option>
          {active.map((s) => (
            <option key={s.id} value={s.id}>{sellerLabel(s)}</option>
          ))}
        </select>
      )}
    </FieldRow>
  );
}
