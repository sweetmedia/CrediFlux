import { useState } from 'react';
import { toast } from 'sonner';
import { SplitButton } from '@/components/cf/SplitButton';
import { MoneyText } from '@/components/constructora/MoneyText';
import { constructoraAPI } from '@/lib/api/constructora';
import { openPdf } from '@/lib/api/download';
import { formatShortDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import { TAMANOS_IMPRESO, type FormatoImpreso } from '@/lib/constructora/print';
import { METHOD_LABELS } from '@/lib/constructora/labels';
import { itemLabel } from '@/lib/constructora/plan';
import Link from '@/lib/navigation/link';
import type { SaleDetail, SalePayment } from '@/types/constructora';

/** Resultado del registro: lo que el servidor guardó (monto aplicado, reparto real, comprobante) y el recibo. */
export function PaymentResult({ sale, payment }: { sale: SaleDetail; payment: SalePayment }) {
  const [busy, setBusy] = useState(false);
  const totalCuotas = sale.items.filter((i) => i.kind === 'cuota').length;
  const converted = payment.currency !== payment.converted_currency && !!payment.rate;
  const pending = payment.destination === 'banco' && !payment.deposit_confirmed;

  async function printReceipt(formato?: FormatoImpreso) {
    if (busy) return;
    setBusy(true);
    try {
      await openPdf(constructoraAPI.receiptPdfUrl(payment.id, formato));
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo obtener el recibo.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="max-w-3xl" aria-labelledby="pay-done" data-testid="payment-result">
      <h2 id="pay-done" className="cf-sec__title mb-1">Pago registrado · {payment.number}</h2>
      <p className="mb-6 text-[13px] text-sage-600">
        {sale.number} · {sale.customer_name} · {METHOD_LABELS[payment.method]} · {formatShortDate(payment.date)}
      </p>

      <dl className="border-t border-forest-900/[0.06] text-[13px]">
        <div className="flex justify-between gap-4 border-b border-forest-900/[0.06] py-2.5"><dt className="text-sage-600">Recibido</dt><dd><MoneyText amount={payment.amount} currency={payment.currency} />{converted && <span className="cf-mono text-sage-600"> × {payment.rate}</span>}</dd></div>
        <div className="flex justify-between gap-4 border-b border-forest-900/[0.06] py-2.5 font-medium"><dt className="text-forest-900">Aplicado a la venta</dt><dd><MoneyText amount={payment.converted_amount} currency={payment.converted_currency} /></dd></div>
        <div className="flex justify-between gap-4 border-b border-forest-900/[0.06] py-2.5"><dt className="text-sage-600">Comprobante</dt><dd>{payment.has_voucher ? `Adjunto${payment.voucher_name ? `: ${payment.voucher_name}` : ''}` : 'Sin comprobante'}</dd></div>
        <div className="flex justify-between gap-4 border-b border-forest-900/[0.06] py-2.5"><dt className="text-sage-600">Destino</dt><dd>{payment.destination === 'caja' ? 'Caja' : 'Cuenta de banco'}{pending && <span className="cf-badge cf-badge--pendiente ml-2">por confirmar</span>}</dd></div>
      </dl>

      <h3 className="mt-8 mb-3 font-mono text-[10px] uppercase tracking-widest text-forest-900">Cómo se aplicó</h3>
      <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
        <table className="cf-table cf-table--dense">
          <thead><tr><th scope="col">Vencimiento</th><th scope="col" className="cf-num">Se aplicó</th></tr></thead>
          <tbody>
            {payment.allocations.map((a) => {
              const item = sale.items.find((i) => i.id === a.item);
              return (
                <tr key={a.position}>
                  <td className="font-medium text-forest-900">{item ? itemLabel(item, totalCuotas, sale.items) : `Ítem ${a.item_order}`}</td>
                  <td className="cf-num"><MoneyText amount={a.amount} currency={payment.converted_currency} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-8 flex flex-wrap gap-3">
        <SplitButton
          disabled={busy}
          onClick={() => void printReceipt()}
          menuLabel="Tamaño del recibo"
          options={TAMANOS_IMPRESO.map(({ label, formato }) => ({ label, onSelect: () => void printReceipt(formato) }))}
        >
          Imprimir recibo
        </SplitButton>
        <Link href={`/constructora/sales/${encodeURIComponent(sale.id)}`} className="cf-btn cf-btn--primary">Volver a la venta</Link>
      </div>
    </section>
  );
}
