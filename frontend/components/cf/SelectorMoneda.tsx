import { StatusTabs } from './StatusTabs';
import { simboloMoneda } from '@/lib/utils/currency';

interface SelectorMonedaProps {
  monedas: string[];
  value: string;
  onChange: (moneda: string) => void;
  label?: string;
}

/** Selector de moneda de un tablero: no se muestra con menos de dos monedas. */
export function SelectorMoneda({ monedas, value, onChange, label = 'Moneda' }: SelectorMonedaProps) {
  if (monedas.length < 2) return null;
  return (
    <StatusTabs
      tabs={monedas.map((m) => ({ id: m, label: simboloMoneda(m) }))}
      value={value}
      onChange={onChange}
      label={label}
      variant="segmented"
    />
  );
}
