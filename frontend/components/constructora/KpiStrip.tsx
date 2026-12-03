import { cn } from '@/lib/utils';
import { currencySymbol, formatAmount } from '@/lib/constructora/money';
import type { Currency } from '@/types/constructora';

export interface KpiItem {
  label: string;
  /** Cifra tal cual; con `currency` es un monto (texto decimal) y se formatea con miles y 2 decimales. */
  value: string | number;
  currency?: Currency;
  hint?: string;
  /** `overdue` pinta la cifra con el color de atraso. */
  tone?: 'overdue';
}

/** Franja de cifras del DS: números en mono medium, nunca en display. */
export function KpiStrip({ items }: { items: KpiItem[] }) {
  return (
    <div className="cf-kpi-strip" style={{ gridTemplateColumns: `repeat(${Math.max(items.length, 1)}, minmax(0, 1fr))` }}>
      {items.map((item) => (
        <div key={item.label} className="cf-kpi">
          <div className="cf-kpi__label">{item.label}</div>
          <div className="cf-kpi__value">
            {item.currency && <span className="cf-kpi__currency">{currencySymbol(item.currency)}</span>}
            <span className={cn('cf-kpi__number', item.tone === 'overdue' && 'cf-kpi__number--overdue')}>
              {item.currency ? formatAmount(item.value) : item.value}
            </span>
          </div>
          {item.hint && <div className="cf-kpi__delta">{item.hint}</div>}
        </div>
      ))}
    </div>
  );
}
