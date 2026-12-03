import { cn } from '@/lib/utils';
import {
  COMMISSION_STATUS_LABELS, ITEM_STATUS_LABELS, LEAD_STATUS_LABELS, PAYMENT_STATUS_LABELS,
  SALE_STATUS_LABELS, UNIT_STATUS_LABELS, labelOf,
} from '@/lib/constructora/labels';

export type StatusKind = 'sale' | 'unit' | 'item' | 'payment' | 'lead' | 'commission';

type Tone = 'activo' | 'vencido' | 'mora' | 'liquidado' | 'pendiente' | 'inactivo';

/** Etiqueta y variante `cf-badge--*` de cada estado. «vencido» (sólo ítems) es el atraso. */
const CONFIG: Record<StatusKind, { labels: Record<string, string>; tones: Record<string, Tone> }> = {
  sale: {
    labels: SALE_STATUS_LABELS,
    tones: {
      borrador: 'inactivo', separada: 'pendiente', activa: 'activo',
      inicial_saldado: 'liquidado', entregada: 'liquidado', cancelada: 'inactivo',
    },
  },
  unit: {
    labels: UNIT_STATUS_LABELS,
    tones: { disponible: 'activo', bloqueada: 'pendiente', vendida: 'liquidado' },
  },
  item: {
    labels: { ...ITEM_STATUS_LABELS, vencido: 'Vencido' },
    tones: { pendiente: 'pendiente', parcial: 'pendiente', pagado: 'liquidado', vencido: 'vencido' },
  },
  payment: {
    labels: PAYMENT_STATUS_LABELS,
    tones: { completado: 'activo', anulado: 'inactivo' },
  },
  lead: {
    labels: LEAD_STATUS_LABELS,
    tones: { nuevo: 'pendiente', contactado: 'activo', convertido: 'liquidado', descartado: 'inactivo' },
  },
  commission: {
    labels: COMMISSION_STATUS_LABELS,
    tones: { pendiente: 'pendiente', ganada: 'activo', pagada: 'liquidado', cancelada: 'inactivo' },
  },
};

interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  kind: StatusKind;
  value: string;
}

/** Estado como insignia del DS (`cf-badge--*`); un estado que no conocemos se muestra tal cual. */
export function StatusBadge({ kind, value, className, ...props }: StatusBadgeProps) {
  const { labels, tones } = CONFIG[kind];
  return (
    <span className={cn('cf-badge', `cf-badge--${tones[value] ?? 'inactivo'}`, className)} {...props}>
      {labelOf(labels, value)}
    </span>
  );
}
