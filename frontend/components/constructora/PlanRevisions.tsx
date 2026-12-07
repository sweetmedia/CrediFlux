import { formatShortDate, localIsoDate } from '@/lib/constructora/dates';
import { ITEM_KIND_LABELS, labelOf } from '@/lib/constructora/labels';
import { formatMoneyIn } from '@/lib/constructora/money';
import type { Currency, PlanRevision } from '@/types/constructora';

/** «Versiones del plan»: cada reacomodo guarda cómo estaba el plan antes, con su motivo y quién lo hizo. */
export function PlanRevisions({ revisions, currency }: { revisions: PlanRevision[]; currency: Currency }) {
  if (revisions.length === 0) return <p className="text-[13px] text-sage-600">El plan no se ha reacomodado.</p>;
  return (
    <ul className="space-y-3 text-[13px]">
      {[...revisions].sort((a, b) => b.version - a.version).map((r) => (
        <li key={r.id} className="border-b border-forest-900/[0.06] pb-3 last:border-b-0">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-medium text-forest-900">Versión {r.version}</span>
            <span className="cf-mono text-[12px] text-sage-600">{formatShortDate(localIsoDate(Date.parse(r.created_at)))}</span>
          </div>
          {r.created_by_name && <span className="block text-[12px] text-sage-600">{r.created_by_name}</span>}
          {r.reason && <p className="mt-1 text-forest-900">{r.reason}</p>}
          <details className="mt-1">
            <summary className="cursor-pointer text-[12px] text-sage-600">Así estaba el plan ({r.previous_items.length} líneas)</summary>
            <ul className="mt-2 space-y-1">
              {r.previous_items.map((i) => (
                <li key={i.id} className="flex justify-between gap-3 text-[12px]">
                  <span>{labelOf(ITEM_KIND_LABELS, i.kind)} · {formatShortDate(i.due_date)}</span>
                  <span className="cf-mono whitespace-nowrap">{formatMoneyIn(i.amount, currency)}</span>
                </li>
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}
