import type { ReactNode } from 'react';
import { aNumero } from './numbers';

export type HBarTone = 'sage' | 'flame-soft' | 'flame' | 'flame-strong' | 'forest';

export interface HBarRow {
  label: ReactNode;
  /** Cifra principal a la derecha, ya formateada (p. ej. `RD$ 98,300.00`). */
  value: ReactNode;
  /** Texto secundario a la izquierda (p. ej. «31 cuotas · 46 %»). */
  sub?: ReactNode;
  /** Porcentaje del total (0–100); la barra más larga es la del mayor. */
  pct: number | string | null;
  /** Por omisión, escalonado de sage a flame según la fila (tramos de mora). */
  tone?: HBarTone;
}

const ESCALA: HBarTone[] = ['sage', 'flame-soft', 'flame', 'flame-strong'];

/** Barras horizontales con el texto en HTML: legibles y sin tooltip. */
export function HBars({ rows, ariaLabel }: { rows: HBarRow[]; ariaLabel: string }) {
  const pcts = rows.map((r) => aNumero(r.pct));
  const max = Math.max(0, ...pcts);
  if (max <= 0) return <p className="db-chart-empty">Sin datos para este periodo</p>;
  return (
    <ul className="db-hbars" aria-label={ariaLabel}>
      {rows.map((row, i) => (
        <li className="db-hbar" key={i}>
          <span className="db-hbar__l">{row.label}</span>
          <span className="db-hbar__track" aria-hidden="true">
            <span
              className={`db-tone--${row.tone ?? ESCALA[Math.min(i, ESCALA.length - 1)]}`}
              style={{ width: `${Math.round((pcts[i] / max) * 1000) / 10}%` }}
            />
          </span>
          <span className="db-hbar__v">
            <span>{row.sub}</span>
            <b>{row.value}</b>
          </span>
        </li>
      ))}
    </ul>
  );
}
