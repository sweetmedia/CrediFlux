import { FieldRow } from '@/components/constructora/FieldRow';
import { useSellers } from '@/hooks/useConstructora';
import { forbiddenMessage } from '@/lib/constructora/errors';
import type { Seller } from '@/types/constructora';

const sellerLabel = (s: Pick<Seller, 'name' | 'kind'>) => `${s.name} · ${s.kind}`;

interface SellerSelectProps {
  /** Id del vendedor; null = quien registra la venta. */
  value: number | null;
  onChange: (seller: number | null) => void;
  id?: string;
  /** Mensaje del servidor sobre el vendedor (un 400 al confirmar la venta). */
  error?: string;
  /** Para filtrar: etiqueta del campo, texto de la opción vacía (en vez de «Yo…») y sin pista. */
  filter?: { label: string; emptyLabel: string };
}

/** Vendedores desde `sellers/` («Carlos Tejada · externo»); sólo los activos se pueden elegir. */
export function SellerSelect({ value, onChange, id = 'sale-seller', error, filter }: SellerSelectProps) {
  const query = useSellers();
  // Al filtrar también salen los inactivos: sus comisiones siguen en el reporte.
  const active = (query.data ?? []).filter((s) => filter || s.is_active);
  return (
    <FieldRow id={id} label={filter?.label ?? 'Quién cerró la venta'} hint={filter ? undefined : 'Queda en la venta para el reporte de comisiones.'} error={error ?? (query.error ? (forbiddenMessage(query.error, 'constructora.sales.view', 'los vendedores') ?? 'No se pudo cargar la lista de vendedores.') : undefined)}>
      {(p) => (
        <select
          {...p}
          className="cf-select-line"
          value={value === null ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        >
          <option value="">{filter?.emptyLabel ?? 'Yo (quien registra la venta)'}</option>
          {active.map((s) => (
            <option key={s.id} value={s.id}>{sellerLabel(s)}</option>
          ))}
        </select>
      )}
    </FieldRow>
  );
}
