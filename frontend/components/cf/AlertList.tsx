import type { ReactNode } from 'react';
import Link from '@/lib/navigation/link';

export type AlertSeverity = 'urgente' | 'hoy' | 'revisar' | 'seguimiento';

export interface AlertItem {
  severity: AlertSeverity;
  title: ReactNode;
  href?: string;
  text: ReactNode;
  /** Contenido extra bajo el texto (p. ej. una tabla corta con las filas). */
  detail?: ReactNode;
  /** Botones; con `primary` va como principal, si no como secundario. */
  actions?: { label: string; href: string; primary?: boolean }[];
}

const TRIANGULO = (
  <>
    <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    <path d="M12 9v4M12 17h.01" />
  </>
);
const RELOJ = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>
);
const INFO = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8h.01M11 12h1v5h1" />
  </>
);

/** Severidad: icono + texto, nunca sólo color. */
const SEVERIDAD: Record<AlertSeverity, { label: string; clase: string; icono: ReactNode }> = {
  urgente: { label: 'Urgente', clase: 'db-sev--urg', icono: TRIANGULO },
  hoy: { label: 'Hoy', clase: 'db-sev--hoy', icono: RELOJ },
  revisar: { label: 'Revisar', clase: 'db-sev--rev', icono: INFO },
  seguimiento: { label: 'Seguimiento', clase: 'db-sev--rev', icono: INFO },
};

export function AlertList({ items }: { items: AlertItem[] }) {
  return (
    <ul className="db-att">
      {items.map((item, i) => {
        const sev = SEVERIDAD[item.severity];
        return (
          <li className="db-att__item" key={i}>
            <span className={`db-sev ${sev.clase}`}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {sev.icono}
              </svg>
              {sev.label}
            </span>
            <div>
              <div className="db-att__title">{item.href ? <Link href={item.href}>{item.title}</Link> : item.title}</div>
              <div className="db-att__desc">{item.text}</div>
              {item.detail}
            </div>
            {item.actions?.length ? (
              <div className="db-att__act">
                {item.actions.map((a) => (
                  <Link
                    key={`${a.href}|${a.label}`}
                    href={a.href}
                    className={`cf-btn cf-btn--sm ${a.primary ? 'cf-btn--primary' : 'cf-btn--secondary'}`}
                  >
                    {a.label}
                  </Link>
                ))}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
