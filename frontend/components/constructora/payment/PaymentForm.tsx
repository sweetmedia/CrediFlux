import { useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { MoneyText } from '@/components/constructora/MoneyText';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { formatShortDate } from '@/lib/constructora/dates';
import { formatMoneyIn, fromCents } from '@/lib/constructora/money';
import { paymentError } from '@/lib/constructora/payment';
import { itemLabel } from '@/lib/constructora/plan';
import Link from '@/lib/navigation/link';
import type { ConstructoraRules, SaleDetail, SalePayment } from '@/types/constructora';
import { AllocationBlock } from './AllocationBlock';
import { AmountBlock } from './AmountBlock';
import { MethodBlock } from './MethodBlock';
import { usePaymentModel } from './usePaymentModel';

const FIELDS = ['amount', 'date', 'rate', 'bank_account', 'item_ids', 'voucher', 'reference'] as const;

/**
 * Formulario de «Registrar pago»: tres bloques (monto y tasa, método y destino, reparto) y un resumen
 * con el botón. Una sola petición por envío (guarda con ref: `isPending` llega un tick tarde). Al
 * terminar avisa con el pago que guardó el servidor (la página muestra el resultado).
 */
export function PaymentForm({ sale, rules, onRegistered }: { sale: SaleDetail; rules: ConstructoraRules; onRegistered: (payment: SalePayment) => void }) {
  const m = usePaymentModel(sale, rules);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<(typeof FIELDS)[number], string>>>({});
  const inFlight = useRef(false);
  const register = useConstructoraMutation(
    (vars: { body: ReturnType<typeof m.buildBody>; voucher: File | null }) => constructoraAPI.registerPayment(sale.id, vars.body, vars.voucher),
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current || register.isPending || !m.canSubmit) return;
    inFlight.current = true;
    setError(null);
    setFieldErrors({});
    try {
      const payment = await register.mutateAsync({ body: m.buildBody(), voucher: m.draft.voucher });
      toast.success(`Pago ${payment.number} registrado`);
      onRegistered(payment);
    } catch (err) {
      const fields = fieldErrorsFrom(err, FIELDS);
      const code = (err as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
      if (code === 'comprobante_invalido') setFieldErrors({ voucher: paymentError(err) });
      else if (Object.keys(fields).length) setFieldErrors(fields);
      else setError(paymentError(err));
    } finally {
      inFlight.current = false;
    }
  }

  const { allocation, draft } = m;
  const totalCuotas = sale.items.filter((i) => i.kind === 'cuota').length;
  const next = allocation.rows.find((r) => r.remaining > 0);
  const afterCents = m.pendingCents - m.convertedCents;
  const hint = m.blockers.includes('rate') && !m.sameCurrency && !m.rate.invalid ? 'Falta la tasa del día.' : null;

  return (
    <form id="payment-form" onSubmit={submit} noValidate className="grid grid-cols-12 gap-y-12 lg:gap-x-12">
      <div className="col-span-12 min-w-0 lg:col-span-7">
        {error && <Alert variant="destructive" className="mb-6" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <AmountBlock m={m} amountError={fieldErrors.amount ?? fieldErrors.rate} />
        <MethodBlock m={m} fieldErrors={fieldErrors} />
        <AllocationBlock m={m} itemsError={fieldErrors.item_ids} />
      </div>

      <aside className="col-span-12 min-w-0 space-y-6 lg:col-span-5">
        <div className="rounded border border-forest-900/10 bg-white">
          <div className="border-b border-forest-900/[0.06] px-6 pb-4 pt-5">
            <span className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Resumen del pago</span>
            <div className="mt-2 text-[12px] text-sage-600">{sale.customer_name} · {sale.unit_number}</div>
          </div>
          <dl className="px-6 py-3 text-[13px]">
            <div className="flex justify-between py-1.5"><dt className="text-sage-600">Recibido</dt><dd className="cf-mono text-forest-900">{m.amount ? formatMoneyIn(m.amount, m.currency) : '—'}</dd></div>
            {!m.sameCurrency && <div className="flex justify-between py-1.5"><dt className="text-sage-600">Tasa</dt><dd className="cf-mono text-forest-900">{m.rate.value ?? '—'}</dd></div>}
            <div className="flex justify-between py-1.5 font-medium"><dt className="text-forest-900">Aplicado</dt><dd className="cf-mono text-forest-900">{m.amount && (m.sameCurrency || m.convertedText) ? formatMoneyIn(fromCents(m.convertedCents), sale.currency) : '—'}</dd></div>
            <div className="mt-1 flex justify-between border-t border-forest-900/[0.06] py-1.5 pt-2.5"><dt className="text-sage-600">Falta del inicial</dt><dd><MoneyText amount={fromCents(Math.max(0, afterCents))} currency={sale.currency} className="text-forest-900" /></dd></div>
            {next && <div className="flex justify-between py-1.5"><dt className="text-sage-600">Próximo vencimiento</dt><dd className="cf-mono text-forest-900">{itemLabel(next.item, totalCuotas, sale.items)} · {formatShortDate(next.item.due_date)}</dd></div>}
          </dl>
          {draft.voucher && <p className="px-6 pb-3 text-[12px] text-sage-600">Comprobante: {draft.voucher.name}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="cf-btn cf-btn--primary" disabled={!m.canSubmit || register.isPending}>
            {register.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Registrar pago
          </button>
          <Link href={`/constructora/sales/${encodeURIComponent(sale.id)}`} className="cf-btn cf-btn--secondary">Cancelar</Link>
        </div>
        {hint && <p className="text-[12px] text-sage-600">{hint}</p>}
      </aside>
    </form>
  );
}
