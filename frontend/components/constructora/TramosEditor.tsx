import { MoneyText } from '@/components/constructora/MoneyText';
import { formatShortDate } from '@/lib/constructora/dates';
import { currencySymbol, formatMoneyIn, fromCents, toCents } from '@/lib/constructora/money';
import type { TramoRow } from '@/lib/constructora/replan';
import type { Currency, PlanLine } from '@/types/constructora';

interface TramosEditorProps {
  currency: Currency;
  rows: TramoRow[];
  onChange: (rows: TramoRow[]) => void;
  /** Fechas de las cuotas pendientes, en orden: los tramos las reparten sin moverlas. */
  dates: string[];
  /** Cuotas de cada tramo (la del último sale de las que sobran); vacío si los tramos no se pueden leer todavía. */
  counts: number[];
  /** Cuotas pagadas antes de la primera pendiente: de ahí se numeran. */
  base: number;
  /** Cuotas nuevas del servidor (vista previa); null mientras no haya. */
  preview: PlanLine[] | null;
}

/**
 * Tramos del reacomodo: «cuántas cuotas y de cuánto» por fila; el último tramo («el resto») reparte lo que
 * queda en partes iguales y su monto lo calcula el servidor (la última cuota absorbe el redondeo).
 */
export function TramosEditor({ currency, rows, onChange, dates, counts, base, preview }: TramosEditorProps) {
  const patch = (index: number, change: Partial<TramoRow>) => onChange(rows.map((r, i) => (i === index ? { ...r, ...change } : r)));
  const last = rows.length - 1;
  const known = counts.length === rows.length;
  const starts = counts.reduce<number[]>((acc, c, i) => [...acc, (acc[i] ?? 0) + c], [0]);

  return (
    <div>
      <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
        <table className="cf-table cf-table--dense">
          <thead>
            <tr>
              <th scope="col">Tramo</th>
              <th scope="col">Desde · hasta</th>
              <th scope="col" className="cf-num">Cuotas</th>
              <th scope="col" className="cf-num">Cuota</th>
              <th scope="col" className="cf-num">Suma</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const isRest = i === last;
              const n = i + 1;
              const from = known ? dates[starts[i]] : undefined;
              const to = known ? dates[starts[i + 1] - 1] : undefined;
              const slice = known && preview ? preview.slice(starts[i], starts[i + 1]) : null;
              const sliceCents = slice ? slice.reduce((t, l) => t + toCents(l.amount), 0) : null;
              const fixedCents = !isRest && known ? counts[i] * toCents(row.amount) : null;
              const suma = isRest ? sliceCents : fixedCents;
              return (
                <tr key={i}>
                  <td>
                    <span className="block whitespace-nowrap font-medium text-forest-900">{n} · {isRest ? 'el resto' : i === 0 ? 'paga menos o más' : 'sigue'}</span>
                    {known && <span className="cf-table__sub">cuotas {base + starts[i] + 1} a {base + starts[i + 1]}</span>}
                  </td>
                  <td className="cf-mono whitespace-nowrap">{from && to ? `${formatShortDate(from)} → ${formatShortDate(to)}` : '—'}</td>
                  <td className="cf-num">
                    {isRest ? (
                      <span className="cf-mono">{known ? counts[i] : '—'}</span>
                    ) : (
                      <input
                        inputMode="numeric"
                        aria-label={`Meses del tramo ${n}`}
                        className="cf-input cf-input--mono text-right"
                        style={{ width: 56 }}
                        value={row.count}
                        onChange={(e) => patch(i, { count: e.target.value })}
                      />
                    )}
                  </td>
                  <td className="cf-num">
                    {isRest ? (
                      slice && slice.length > 0 ? (
                        <span className="cf-amount">
                          {formatMoneyIn(slice[0].amount, currency)}
                          {slice.length > 1 && slice[slice.length - 1].amount !== slice[0].amount && (
                            <span className="cf-table__sub">la última {formatMoneyIn(slice[slice.length - 1].amount, currency)}</span>
                          )}
                        </span>
                      ) : (
                        <span className="text-sage-600">—</span>
                      )
                    ) : (
                      <span className="inline-flex items-baseline justify-end gap-1.5 whitespace-nowrap">
                        <span className="cf-mono text-[12px] text-sage-500">{currencySymbol(currency)}</span>
                        <input
                          inputMode="decimal"
                          aria-label={`Cuota del tramo ${n}`}
                          className="cf-input cf-input--mono text-right"
                          style={{ width: 100 }}
                          value={row.amount}
                          onChange={(e) => patch(i, { amount: e.target.value })}
                        />
                      </span>
                    )}
                  </td>
                  <td className="cf-num cf-amount">{suma === null ? '—' : <MoneyText amount={fromCents(suma)} currency={currency} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => onChange([...rows.slice(0, -1), { count: '', amount: '' }, rows[last]])}>
          + Agregar tramo
        </button>
        {rows.slice(0, -1).map((_, i) => (
          <button
            key={i}
            type="button"
            className="cf-btn cf-btn--ghost cf-btn--sm"
            aria-label={`Quitar el tramo ${i + 1}`}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            Quitar el tramo {i + 1}
          </button>
        ))}
      </div>
    </div>
  );
}
