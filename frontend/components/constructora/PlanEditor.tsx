import { MoneyText } from '@/components/constructora/MoneyText';
import { formatMoneyIn, fromCents } from '@/lib/constructora/money';
import { planBalance, type EditableLine } from '@/lib/constructora/sale-wizard';
import { ITEM_KIND_LABELS } from '@/lib/constructora/labels';
import type { Currency, PlanItemKind } from '@/types/constructora';

interface PlanEditorProps {
  currency: Currency;
  /** Monto del inicial (texto decimal): lo que deben sumar las líneas. */
  initial: string;
  lines: EditableLine[];
  onChange: (lines: EditableLine[]) => void;
}

/** «Cuota 3 / 40», «Separación», «Pago extra»: el número de la cuota cuenta sólo las cuotas. */
function conceptOf(line: EditableLine, lines: EditableLine[]): string {
  if (line.kind !== 'cuota') return ITEM_KIND_LABELS[line.kind as PlanItemKind] ?? line.kind;
  const cuotas = lines.filter((l) => l.kind === 'cuota');
  return `Cuota ${cuotas.indexOf(line) + 1} / ${cuotas.length}`;
}

/**
 * Tabla editable del plan línea por línea: fecha y monto de cada línea, «pago extra» que se agrega
 * o se quita, y un pie con la «Suma» frente al «Inicial» y la diferencia. Quien la usa lee
 * `planBalance(lines, initial).isBalanced` para dejar guardar sólo un plan que cuadra.
 */
export function PlanEditor({ currency, initial, lines, onChange }: PlanEditorProps) {
  const balance = planBalance(lines, initial);
  const patch = (index: number, change: Partial<EditableLine>) =>
    onChange(lines.map((l, i) => (i === index ? { ...l, ...change } : l)));
  const exact = balance.diffCents === 0;

  return (
    <div>
      <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
        <table className="cf-table cf-table--dense">
          <thead>
            <tr>
              <th scope="col">Concepto</th>
              <th scope="col">Fecha</th>
              <th scope="col" className="cf-num">Monto</th>
              <th scope="col"><span className="sr-only">Quitar</span></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => {
              const concept = conceptOf(line, lines);
              return (
                <tr key={i}>
                  <td className="font-medium text-forest-900">{concept}</td>
                  <td>
                    <input
                      type="date"
                      aria-label={`Fecha de ${concept}`}
                      className="cf-input cf-input--mono"
                      style={{ maxWidth: 150 }}
                      value={line.due_date}
                      onChange={(e) => patch(i, { due_date: e.target.value })}
                    />
                  </td>
                  <td className="cf-num">
                    <input
                      inputMode="decimal"
                      aria-label={`Monto de ${concept}`}
                      className="cf-input cf-input--mono text-right"
                      style={{ maxWidth: 130 }}
                      value={line.amount}
                      onChange={(e) => patch(i, { amount: e.target.value })}
                    />
                  </td>
                  <td className="text-right">
                    {line.kind === 'adicional' && (
                      <button
                        type="button"
                        className="cf-btn cf-btn--ghost cf-btn--sm"
                        aria-label={`Quitar ${concept}`}
                        onClick={() => onChange(lines.filter((_, j) => j !== i))}
                      >
                        ✕
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4}>
                <button
                  type="button"
                  className="cf-btn cf-btn--secondary cf-btn--sm"
                  onClick={() => onChange([...lines, { kind: 'adicional', due_date: '', amount: '' }])}
                >
                  + Pago extra
                </button>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <dl className="mt-4 text-[13px]" aria-live="polite">
        <div className="flex justify-between py-1.5">
          <dt className="text-sage-600">Suma</dt>
          <dd><MoneyText amount={fromCents(balance.sumCents)} currency={currency} /></dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-sage-600">Inicial</dt>
          <dd><MoneyText amount={initial} currency={currency} /></dd>
        </div>
        <div className={`flex justify-between border-t border-forest-900/[0.06] py-1.5 font-medium ${exact ? 'text-forest-700' : 'text-flame-700'}`}>
          <dt>Diferencia</dt>
          <dd role="status">
            {exact
              ? 'Cuadra'
              : `${balance.diffCents > 0 ? 'Faltan' : 'Sobran'} ${formatMoneyIn(fromCents(Math.abs(balance.diffCents)), currency)}`}
          </dd>
        </div>
        {exact && !balance.isComplete && (
          <p className="text-[12px] text-flame-700">Cada línea necesita fecha y un monto mayor que cero.</p>
        )}
      </dl>
    </div>
  );
}
