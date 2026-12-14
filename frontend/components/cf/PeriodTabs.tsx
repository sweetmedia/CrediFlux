import { StatusTabs } from './StatusTabs';

export interface PeriodOption {
  value: string;
  label: string;
}

interface PeriodTabsProps {
  options: PeriodOption[];
  value: string;
  onChange: (value: string) => void;
  label?: string;
}

/** Selector de periodo del dashboard: pestañas segmentadas, con flechas del teclado. */
export function PeriodTabs({ options, value, onChange, label = 'Periodo' }: PeriodTabsProps) {
  return (
    <StatusTabs
      tabs={options.map((o) => ({ id: o.value, label: o.label }))}
      value={value}
      onChange={onChange}
      label={label}
      variant="segmented"
    />
  );
}
