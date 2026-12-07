import { useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MoneyText } from '@/components/constructora/MoneyText';
import { useConstructoraMutation, useSalePayments } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { formatShortDate } from '@/lib/constructora/dates';
import type { Sale } from '@/types/constructora';

/**
 * Los depósitos de una separación que siguen sin confirmar (pagos `completado` que entraron al banco):
 * cada uno se confirma con el mismo endpoint que el detalle de la venta.
 */
export function ConfirmHeldDepositDialog({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const payments = useSalePayments(sale.id);
  const confirm = useConstructoraMutation((id: string) => constructoraAPI.confirmDeposit(id));
  const inFlight = useRef(false);
  const pendingDeposits = (payments.data ?? []).filter(
    (p) => p.status === 'completado' && p.destination === 'banco' && !p.deposit_confirmed,
  );

  async function run(id: string, number: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      await confirm.mutateAsync(id);
      toast.success(`Depósito del pago ${number} confirmado`);
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo confirmar el depósito.'));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !confirm.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Confirmar depósito</DialogTitle>
          <DialogDescription>{sale.number} · {sale.customer_name}. Confirma que el dinero ya aparece en el banco.</DialogDescription>
        </DialogHeader>
        {payments.isLoading ? (
          <p role="status" aria-busy="true">Cargando…</p>
        ) : payments.error ? (
          <Alert variant="destructive"><AlertDescription>{constructoraError(payments.error, 'No se pudieron cargar los pagos.')}</AlertDescription></Alert>
        ) : pendingDeposits.length === 0 ? (
          <p className="text-[13px] text-sage-600">Esta separación no tiene depósitos por confirmar.</p>
        ) : (
          <ul className="divide-y divide-forest-900/10">
            {pendingDeposits.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-4 py-3">
                <div>
                  <span className="block text-[14px] text-forest-900">
                    {p.number} · <MoneyText amount={p.amount} currency={p.currency} />
                  </span>
                  <span className="cf-table__sub">{formatShortDate(p.date)}</span>
                </div>
                <button type="button" className="cf-btn cf-btn--primary cf-btn--sm" disabled={confirm.isPending} onClick={() => void run(p.id, p.number)}>
                  {confirm.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  Confirmar depósito
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end pt-2">
          <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={confirm.isPending}>Cerrar</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
