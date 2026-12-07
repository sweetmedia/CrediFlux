import { Alert, AlertDescription } from '@/components/ui/alert';
import { MoneyText } from '@/components/constructora/MoneyText';
import { toCents } from '@/lib/constructora/money';
import type { PlanTotals, WizardState } from '@/lib/constructora/sale-wizard';
import type { Currency } from '@/types/constructora';

interface StepReviewProps {
  state: WizardState;
  totals: PlanTotals | null;
  currency: Currency;
  projectName: string;
  sellerName: string;
  openPromise: boolean;
  onOpenPromise: (open: boolean) => void;
  error: string | null;
}

function Row({ label, children, last }: { label: string; children: React.ReactNode; last?: boolean }) {
  return (
    <div className={`flex justify-between gap-6 py-3 ${last ? '' : 'border-b border-forest-900/[0.06]'}`}>
      <dt className="text-sage-600">{label}</dt>
      <dd className="text-right text-forest-900">{children}</dd>
    </div>
  );
}

/** Paso 4: resumen de lo que se va a crear y «Confirmar venta» (el botón vive en el pie del asistente). */
export function StepReview({ state, totals, currency, projectName, sellerName, openPromise, onOpenPromise, error }: StepReviewProps) {
  const count = (kind: string) => totals?.lines.filter((l) => l.kind === kind).length ?? 0;
  const parts = [
    toCents(state.plan.reservation) > 0 || count('separacion') ? 'separación' : '',
    count('firma') ? 'firma' : '',
    count('adicional') ? `${count('adicional')} ${count('adicional') === 1 ? 'pago extra' : 'pagos extra'}` : '',
    count('cuota') ? `${count('cuota')} cuotas` : '',
  ].filter(Boolean);
  return (
    <div className="grid grid-cols-12 gap-y-12 lg:gap-x-12">
      <section className="col-span-12 min-w-0 lg:col-span-7">
        <div className="cf-sec__head" style={{ marginBottom: 20 }}>
          <div className="cf-sec__eyebrow">Paso 04</div>
          <h2 className="cf-sec__title">Revisar y confirmar</h2>
        </div>
        {error && <Alert variant="destructive" className="mb-5" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <dl className="rounded border border-forest-900/10 bg-white px-6 py-2 text-[13px]">
          <Row label="Comprador">{state.customer?.name}</Row>
          {state.coBuyer && <Row label="Co-comprador">{state.coBuyer.name}</Row>}
          <Row label="Unidad">{projectName} · {state.unitLabel}</Row>
          {totals && (
            <>
              <Row label="Precio de venta"><MoneyText amount={totals.price} currency={currency} /></Row>
              <Row label={`Inicial ${totals.pct} %`}>
                <MoneyText amount={totals.initial} currency={currency} />
                {parts.length > 0 && <span className="text-sage-600"> · {parts.join(', ')}</span>}
              </Row>
              <Row label="A la entrega"><MoneyText amount={totals.delivery} currency={currency} /></Row>
            </>
          )}
          <Row label="Vendedor" last>{sellerName}</Row>
        </dl>
        <div className="mt-6">
          <label className="cf-check-label text-[13px] text-forest-900">
            <input type="checkbox" className="cf-checkbox" checked={openPromise} onChange={(e) => onOpenPromise(e.target.checked)} />
            Abrir la promesa de compraventa al confirmar
          </label>
        </div>
      </section>
      <aside className="col-span-12 min-w-0 lg:col-span-5">
        <div className="rounded border border-sun-500/60 bg-sun-100 px-5 py-4 text-[13px] text-forest-900">
          <div className="font-medium">Al confirmar</div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-[12px]">
            <li>La venta nace <b>separada</b>: {state.unitLabel} queda <b>bloqueada</b> para {state.customer?.name} hasta que se cobre la separación.</li>
            <li>Se crea la venta con {totals?.lines.length ?? 0} vencimientos.</li>
            {state.lead && <li>El prospecto queda como convertido.</li>}
          </ul>
        </div>
      </aside>
    </div>
  );
}
