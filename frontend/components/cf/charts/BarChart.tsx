import { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/ui/data-table';
import { aNumero, compacto, escala } from './numbers';

export type SeriesTone = 'forest' | 'sage' | 'flame';

export interface BarSeries {
  key: string;
  label: string;
  tone: SeriesTone;
}

type Row = Record<string, number | string | boolean | null>;

export interface BarChartProps {
  series: BarSeries[];
  data: Row[];
  xKey: string;
  ariaLabel: string;
  /** Formato de los valores en el tooltip y en la tabla (p. ej. montos `RD$ 12,345.00`). */
  format?: (v: number) => string;
  /** Formato de la categoría en el eje (la tabla ordena por el valor crudo, p. ej. `2026-12`). */
  xFormat?: (v: string) => string;
  /** Formato largo de la categoría para el tooltip y la tabla (p. ej. «dic 2026» si el eje dice «dic»); por omisión, `xFormat`. */
  xTitle?: (v: string) => string;
  /** Encabezado de la columna de categorías en la tabla de datos. */
  xHeader?: string;
  stacked?: boolean;
  /** Llave booleana de la fila que marca un periodo aún abierto (se pinta atenuado). */
  partialKey?: string;
}

const W = 100; // ancho de cada grupo en unidades del viewBox
const H = 260;

const porDefecto = (v: number) => v.toLocaleString('es-DO');

/** Barras agrupadas o apiladas en SVG propio, con tooltip `<title>` y tabla de datos accesible. */
export function BarChart({
  series,
  data,
  xKey,
  ariaLabel,
  format = porDefecto,
  xFormat = (v) => v,
  xTitle,
  xHeader = 'Periodo',
  stacked = false,
  partialKey,
}: BarChartProps) {
  const titulo = xTitle ?? xFormat;
  const filas = useMemo(
    () =>
      data.map((row) => ({
        x: String(row[xKey] ?? ''),
        parcial: partialKey ? Boolean(row[partialKey]) : false,
        valores: series.map((s) => aNumero(row[s.key])),
      })),
    [data, xKey, partialKey, series],
  );

  const columns = useMemo<ColumnDef<(typeof filas)[number], unknown>[]>(
    () => [
      {
        id: 'x',
        header: xHeader,
        accessorFn: (f) => f.x,
        cell: ({ row }) => `${titulo(row.original.x)}${row.original.parcial ? ' (parcial)' : ''}`,
      },
      ...series.map<ColumnDef<(typeof filas)[number], unknown>>((s, i) => ({
        id: s.key,
        header: s.label,
        accessorFn: (f) => f.valores[i],
        cell: ({ row }) => <span className="cf-mono">{format(row.original.valores[i])}</span>,
        meta: { type: 'num' },
      })),
    ],
    [series, format, titulo, xHeader],
  );

  const vacio = filas.length === 0 || filas.every((f) => f.valores.every((v) => v === 0));
  if (vacio) {
    return (
      <figure className="db-chart">
        <p className="db-chart-empty">Sin datos para este periodo</p>
      </figure>
    );
  }

  const maximo = Math.max(
    ...filas.map((f) => (stacked ? f.valores.reduce((a, v) => a + Math.max(v, 0), 0) : Math.max(...f.valores))),
  );
  const marcas = escala(maximo);
  const tope = marcas[marcas.length - 1] || 1;
  const alto = (v: number) => (Math.max(v, 0) / tope) * H;
  const k = series.length;
  const ancho = stacked ? 40 : Math.min(32, 68 / k);
  const inicio = (W - (stacked ? ancho : ancho * k + 4 * (k - 1))) / 2;
  const columnasX = { gridTemplateColumns: `repeat(${filas.length},minmax(0,1fr))` };

  return (
    <figure className="db-chart">
      <div className="db-chart__legend" aria-hidden="true">
        {series.map((s) => (
          <span key={s.key}>
            <i className={`db-sw db-sw--${s.tone}`} />
            {s.label}
          </span>
        ))}
      </div>
      <div className="db-chart__grid" role="img" aria-label={ariaLabel}>
        <div className="db-chart__axis" aria-hidden="true">
          {marcas.map((m) => (
            <span key={m} style={{ top: `${(1 - m / tope) * 100}%` }}>
              {compacto(m)}
            </span>
          ))}
        </div>
        <div className="db-chart__plot">
          <svg viewBox={`0 0 ${filas.length * W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            {marcas.map((m) => {
              const y = H - alto(m);
              return (
                <line
                  key={m}
                  x1={0}
                  x2={filas.length * W}
                  y1={y}
                  y2={y}
                  className={m === 0 ? 'db-chart__base' : 'db-chart__rule'}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
            {filas.map((f, g) => {
              let acumulado = 0;
              const tooltip = `${titulo(f.x)}${f.parcial ? ' (parcial)' : ''}: ${series
                .map((s, i) => `${s.label} ${format(f.valores[i])}`)
                .join(' · ')}`;
              return (
                <g key={`${f.x}-${g}`}>
                  <title>{tooltip}</title>
                  <rect x={g * W} y={0} width={W} height={H} fill="transparent" />
                  {series.map((s, i) => {
                    const h = alto(f.valores[i]);
                    const x = g * W + inicio + (stacked ? 0 : i * (ancho + 4));
                    const y = stacked ? H - acumulado - h : H - h;
                    if (stacked) acumulado += h;
                    return (
                      <rect
                        key={s.key}
                        x={x}
                        y={y}
                        width={ancho}
                        height={h}
                        className={`db-bar db-bar--${s.tone}${f.parcial ? ' db-bar--partial' : ''}`}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  })}
                </g>
              );
            })}
          </svg>
        </div>
        <div className="db-chart__x" style={columnasX} aria-hidden="true">
          {filas.map((f, g) => (
            <span key={`${f.x}-${g}`}>
              {xFormat(f.x)}
              {f.parcial ? <small>parcial</small> : null}
            </span>
          ))}
        </div>
      </div>
      <details className="db-data">
        <summary>Ver los datos del gráfico</summary>
        <div className="db-mini">
          <DataTable columns={columns} data={filas} className="cf-table--dense" />
        </div>
      </details>
    </figure>
  );
}
