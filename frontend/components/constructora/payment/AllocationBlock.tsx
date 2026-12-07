import { useMemo } from 'react';
import { formatShortDate } from '@/lib/constructora/dates';
import { openItems } from '@/lib/constructora/payment';
import { currencySymbol, formatAmount, fromCents } from '@/lib/constructora/money';
import { daysOverdue, itemLabel } from '@/lib/constructora/plan';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import type { PaymentModel } from './usePaymentModel';

const SHOWN_WHEN_OLDEST = 4;

/** Bloque 3: a qué se aplica. Por defecto al vencimiento más viejo (vista previa); «Elegir a mano» marca cuotas. */
export function AllocationBlock({ m, itemsError }: { m: PaymentModel; itemsError?: string }) {
  const can = useCan();
  const { sale, draft, allocation, mode } = m;
  const totalCuotas = useMemo(() => sale.items.filter((i) => i.kind === 'cuota').length, [sale.items]);
  const manual = mode === 'manual';
  // A mano las filas siguen el orden del plan; el orden de aplicación lo marca el número de cada cuota elegida.
  const planOrder = openItems(sale.items).map((i) => i.id);
  const all = manual ? [...allocation.rows].sort((a, b) => planOrder.indexOf(a.item.id) - planOrder.indexOf(b.item.id)) : allocation.rows;
  // Con el reparto automático se ven las cuotas que reciben dinero y las siguientes; a mano, todas.
  const lastWithMoney = all.reduce((last, r, i) => (r.applies > 0 ? i : last), -1);
  const rows = manual ? all : all.slice(0, Math.max(SHOWN_WHEN_OLDEST, lastWithMoney + 2));
  const symbol = currencySymbol(sale.currency);

  return (
    <section className="cf-sec" style={{ borderBottom: 0 }} aria-labelledby="pay-b3">
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">03</div><h2 id="pay-b3" className="cf-sec__title">A qué se aplica</h2>
        <p className="cf-sec__desc">Sin mora ni interés: todo va a capital del vencimiento.</p>
      </div>

      {m.rules.allocate_oldest_first ? (
        <div className="mb-4 flex flex-wrap gap-6" role="radiogroup" aria-label="Cómo se reparte">
          <label className="cf-check-label text-[13px] text-forest-900">
            <input type="radio" name="pay-mode" checked={draft.mode === 'oldest'} onChange={() => m.set({ mode: 'oldest', chosen: [] })} /> Al vencimiento más viejo
          </label>
          <label className="cf-check-label text-[13px] text-forest-900">
            <input type="radio" name="pay-mode" checked={draft.mode === 'manual'} onChange={() => m.set({ mode: 'manual' })} /> Elegir a mano
          </label>
        </div>
      ) : (
        <p className="mb-4 text-[13px] text-sage-600">Esta constructora no reparte sola: marca las cuotas a las que se aplica el pago, en el orden en que quieres cubrirlas.</p>
      )}
      {itemsError && <p className="mb-3 text-[13px] text-flame-700" role="alert">{itemsError}</p>}

      {rows.length === 0 ? (
        <p className="text-[13px] text-sage-600">No queda nada por cobrar en el plan.</p>
      ) : (
        <div className="relative max-h-96 overflow-auto rounded border border-forest-900/10 bg-white">
          <table className="cf-table cf-table--dense">
            <thead>
              <tr>
                {manual && <th scope="col"><span className="sr-only">Elegir</span></th>}
                <th scope="col">Vencimiento</th><th scope="col">Vence</th>
                <th scope="col" className="cf-num">Pendiente {symbol}</th><th scope="col" className="cf-num">Se aplica</th><th scope="col" className="cf-num">Queda</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ item, applies, remaining }) => {
                const label = itemLabel(item, totalCuotas, sale.items);
                const late = daysOverdue(item, m.todayIso);
                const position = draft.chosen.indexOf(item.id);
                return (
                  <tr key={item.id}>
                    {manual && (
                      <td>
                        <input type="checkbox" className="cf-checkbox" aria-label={`Aplicar a ${label}`} checked={position >= 0} onChange={() => m.toggleItem(item.id)} />
                        {position >= 0 && <span title="Orden de aplicación" className="cf-mono ml-1 rounded bg-forest-900/[0.06] px-1 text-[11px] text-forest-900">{position + 1}</span>}
                      </td>
                    )}
                    <td className="font-medium text-forest-900">{label}</td>
                    <td className={`cf-mono whitespace-nowrap ${late ? 'text-flame-700' : ''}`}>{formatShortDate(item.due_date)}{late ? ` · ${late} ${late === 1 ? 'día' : 'días'}` : ''}</td>
                    <td className="cf-num cf-amount">{formatAmount(item.pending)}</td>
                    <td className="cf-num cf-amount">{applies > 0 ? formatAmount(fromCents(applies)) : <span className="text-sage-600">—</span>}</td>
                    <td className="cf-num cf-mono">{formatAmount(fromCents(remaining))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!manual && all.length > rows.length && <p className="mt-2 text-[12px] text-sage-600">Y {all.length - rows.length} vencimientos más, que siguen pendientes.</p>}

      <div className="mt-5 cf-field">
        <span className="cf-label">Si el pago no cubre una cuota completa</span>
        <div className="flex items-center gap-4 rounded border border-forest-900/10 bg-white px-4 py-3 text-[13px]">
          <span className="flex-1 text-forest-900">
            Lo que no cubra una cuota se abona a la siguiente. El pago no puede pasar de lo pendiente de la venta, y el plan no cambia.
            <span className="block text-[12px] text-sage-600">¿El comprador quiere pagar distinto por unos meses? Eso se hace reacomodando el plan.</span>
          </span>
          {can('constructora.sales.edit_plan') && <Link href={`/constructora/sales/${encodeURIComponent(sale.id)}/replan`} className="cf-btn cf-btn--ghost cf-btn--sm">Reacomodar el plan</Link>}
        </div>
      </div>
    </section>
  );
}
