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
  // Más de cuatro cifras no caben en una fila (un monto en RD$ pisa a la cifra de al lado): filas de tres.
  const wrapped = items.length > 4;
  const perRow = wrapped ? 3 : Math.max(items.length, 1);
  return (
    // En pantallas angostas, dos columnas y cifras más chicas: cuatro cifras de 32 px no caben en 390 px.
    <div
      data-per-row={perRow}
      className={cn(
        'cf-kpi-strip max-sm:!grid-cols-2 max-sm:gap-y-6 max-sm:[&_.cf-kpi:nth-child(2n)]:border-r-0 max-sm:[&_.cf-kpi:nth-child(2n+1)]:pl-0',
        wrapped && 'sm:gap-y-8 sm:[&_.cf-kpi:nth-child(3n+1)]:!pl-0 sm:[&_.cf-kpi:nth-child(3n)]:!border-r-0',
      )}
      style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}
    >
      {items.map((item) => (
        <div key={item.label} className="cf-kpi">
          <div className="cf-kpi__label">{item.label}</div>
          <div className="cf-kpi__value">
            {item.currency && <span className="cf-kpi__currency">{currencySymbol(item.currency)}</span>}
            <span className={cn('cf-kpi__number max-sm:!text-[22px]', wrapped && 'sm:max-xl:!text-[24px]', item.tone === 'overdue' && 'cf-kpi__number--overdue')}>
              {item.currency ? formatAmount(item.value) : item.value}
            </span>
          </div>
          {item.hint && <div className="cf-kpi__delta">{item.hint}</div>}
        </div>
      ))}
    </div>
  );
}
