import type { CSSProperties, ReactNode } from 'react';
import Link from '@/lib/navigation/link';

export interface KpiItem {
  label: string;
  /** Con `empty` no se pinta número. */
  value?: ReactNode;
  hint?: ReactNode;
  /** `overdue` pinta el número en tono de mora. */
  tone?: 'default' | 'overdue';
  /** Prefijo monetario, p. ej. «RD$». */
  currency?: string;
  /** Explicación plegable «¿Cómo se calcula?». */
  how?: ReactNode;
  /** Variación con tono; el texto lleva el signo («−1.8 pts»). */
  delta?: { text: string; tone: 'good' | 'bad' | 'neutral' };
  /** Estado vacío en lugar del número (p. ej. una meta sin definir). */
  empty?: { title: string; text: string; action?: { label: string; href: string } };
  /** Etiqueta corta junto al nombre del KPI («Por decidir»). */
  chip?: string;
}

const ICONO_INFO = (
  <svg className="db-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8h.01M11 12h1v5h1" />
  </svg>
);

function Kpi({ item }: { item: KpiItem }) {
  return (
    <div className="cf-kpi">
      <div className="cf-kpi__label">
        {item.label}
        {item.chip ? <span className="db-chip">{item.chip}</span> : null}
      </div>
      {item.empty ? (
        <div className="db-empty">
          <div className="db-empty__t">{item.empty.title}</div>
          <div className="db-empty__d">{item.empty.text}</div>
          {item.empty.action ? (
            <Link href={item.empty.action.href} className="cf-btn cf-btn--secondary cf-btn--sm db-empty__a">
              {item.empty.action.label}
            </Link>
          ) : null}
        </div>
      ) : (
        <div className="cf-kpi__value">
          {item.currency ? <span className="cf-kpi__currency">{item.currency}</span> : null}
          <span className={`cf-kpi__number${item.tone === 'overdue' ? ' cf-kpi__number--overdue' : ''}`}>{item.value}</span>
        </div>
      )}
      {item.delta ? (
        <div className="cf-kpi__delta">
          <span className={`db-kpi__${item.delta.tone}`}>{item.delta.text}</span>
        </div>
      ) : null}
      {item.hint ? <div className="cf-kpi__delta">{item.hint}</div> : null}
      {item.how ? (
        <details className="db-how">
          <summary>
            {ICONO_INFO}
            ¿Cómo se calcula?
          </summary>
          <div className="db-how__body">{item.how}</div>
        </details>
      ) : null}
    </div>
  );
}

/** `className` se suma a `cf-kpi-strip`; `db-kpis` da el paso 4–5 → 2 (<1280 px) → 1 (móvil) del dashboard. */
export function KpiStrip({ items, className }: { items: KpiItem[]; className?: string }) {
  return (
    <div
      className={className ? `cf-kpi-strip ${className}` : 'cf-kpi-strip'}
      style={{ '--cf-kpi-cols': items.length || 1 } as CSSProperties}
    >
      {items.map((item) => (
        <Kpi key={item.label} item={item} />
      ))}
    </div>
  );
}
