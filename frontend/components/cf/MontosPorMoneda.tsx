import { useConfig } from '@/lib/contexts/ConfigContext';
import { formatMontos, type Montos } from '@/lib/utils/montos';

interface MontosPorMonedaProps {
  montos: Montos;
  /** «1.2M» en vez de «1,200,000» (KPIs). */
  corto?: boolean;
  decimales?: number;
  className?: string;
}

/** Total en varias monedas («RD$ 1.2M · US$ 15K»); la por defecto de la financiera va primero. */
export function MontosPorMoneda({ montos, corto, decimales, className }: MontosPorMonedaProps) {
  const { config } = useConfig();
  return <span className={className}>{formatMontos(montos, config.currency, { corto, decimales })}</span>;
}
