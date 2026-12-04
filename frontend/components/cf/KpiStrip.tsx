import type { CSSProperties, ReactNode } from 'react';

export interface KpiItem {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** `overdue` pinta el número en tono de mora. */
  tone?: 'default' | 'overdue';
  /** Prefijo monetario, p. ej. «RD$». */
  currency?: string;
}

export function KpiStrip({ items }: { items: KpiItem[] }) {
  return (
    <div className="cf-kpi-strip" style={{ '--cf-kpi-cols': items.length || 1 } as CSSProperties}>
      {items.map((item) => (
        <div className="cf-kpi" key={item.label}>
          <div className="cf-kpi__label">{item.label}</div>
          <div className="cf-kpi__value">
            {item.currency ? <span className="cf-kpi__currency">{item.currency}</span> : null}
            <span className={`cf-kpi__number${item.tone === 'overdue' ? ' cf-kpi__number--overdue' : ''}`}>{item.value}</span>
          </div>
          {item.hint ? <div className="cf-kpi__delta">{item.hint}</div> : null}
        </div>
      ))}
    </div>
  );
}
