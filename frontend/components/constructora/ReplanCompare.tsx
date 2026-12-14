import { MoneyText } from '@/components/constructora/MoneyText';
import { formatMoneyIn, fromCents } from '@/lib/constructora/money';
import { compareRows, sumCents, type CompareEntry } from '@/lib/constructora/replan';
import type { Currency } from '@/types/constructora';

interface ReplanCompareProps {
  currency: Currency;
  before: CompareEntry[];
  /** null mientras no hay plan nuevo que mostrar (tramos incompletos o la vista previa en camino). */
  after: CompareEntry[] | null;
  base: { before: number; after: number };
}

/** «Antes y después»: por concepto, lo que falta hoy frente al plan nuevo, con el total de cada lado. */
export function ReplanCompare({ currency, before, after, base }: ReplanCompareProps) {
  const rows = compareRows(before, after ?? before, base, (amount) => formatMoneyIn(amount, currency));
  const cell = (lines: string[]) => lines.map((l, i) => <div key={i} className="cf-mono whitespace-nowrap">{l}</div>);
  return (
    <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
      <div className="border-b border-forest-900/[0.06] px-6 pb-4 pt-5">
        <h3 className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Antes y después</h3>
      </div>
      <table className="cf-table cf-table--dense" aria-label="Antes y después">
        <thead>
          <tr>
            <th scope="col">Lo que falta</th>
            <th scope="col" className="cf-num">Plan de hoy</th>
            <th scope="col" className="cf-num">Plan nuevo</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.slot}>
              <td className="align-top">{r.slot}</td>
              <td className="cf-num align-top">{cell(r.before)}</td>
              <td className="cf-num align-top text-forest-900">{after ? cell(r.after) : <span className="text-sage-600">—</span>}</td>
            </tr>
          ))}
          <tr data-fixed>
            <td className="font-medium text-forest-900">Total</td>
            <td className="cf-num cf-amount"><MoneyText amount={fromCents(sumCents(before))} currency={currency} /></td>
            <td className="cf-num cf-amount">{after ? <MoneyText amount={fromCents(sumCents(after))} currency={currency} /> : '—'}</td>
          </tr>
        </tbody>
      </table>
      {!after && <p className="border-t border-forest-900/[0.06] px-6 py-4 text-[13px] text-sage-600">Completa el plan nuevo para ver cómo queda.</p>}
    </div>
  );
}
