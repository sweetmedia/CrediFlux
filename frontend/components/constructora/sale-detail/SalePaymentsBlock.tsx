import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PaymentsTable } from '@/components/constructora/PaymentsTable';
import { VoidPaymentDialog } from '@/components/constructora/VoidPaymentDialog';
import { VoucherDialog } from '@/components/constructora/VoucherDialog';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { formatMoneyIn } from '@/lib/constructora/money';
import type { SaleDetail, SalePayment } from '@/types/constructora';

type Target = { kind: 'void' | 'confirm' | 'voucher'; payment: SalePayment };

/**
 * «Pagos recibidos» con sus acciones: confirmar depósito, anular (con código del dueño o admin) y
 * subir, cambiar o quitar el comprobante. Cada acción sólo se cablea con su permiso; anular tampoco
 * se ofrece en una venta entregada (el servidor la rechaza).
 */
export function SalePaymentsBlock({ sale, can }: { sale: SaleDetail; can: (code: string) => boolean }) {
  const [target, setTarget] = useState<Target | null>(null);
  const confirm = useConstructoraMutation((id: string) => constructoraAPI.confirmDeposit(id));
  const close = () => setTarget(null);

  async function doConfirm(payment: SalePayment) {
    try {
      await confirm.mutateAsync(payment.id);
      toast.success(`Depósito del pago ${payment.number} confirmado`);
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo confirmar el depósito.'));
      return false;
    }
  }

  return (
    <>
      <PaymentsTable
        payments={sale.payments}
        currency={sale.currency}
        items={sale.items}
        onVoid={can('constructora.payments.void') && sale.status !== 'entregada' ? (payment) => setTarget({ kind: 'void', payment }) : undefined}
        onConfirmDeposit={can('constructora.payments.confirm_deposit') ? (payment) => setTarget({ kind: 'confirm', payment }) : undefined}
        onVoucher={can('constructora.payments.create') ? (payment) => setTarget({ kind: 'voucher', payment }) : undefined}
      />
      {target?.kind === 'void' && <VoidPaymentDialog payment={target.payment} customer={sale.customer_name} onClose={close} />}
      {target?.kind === 'voucher' && <VoucherDialog payment={target.payment} onClose={close} />}
      <ConfirmDialog
        open={target?.kind === 'confirm'}
        onOpenChange={(open) => !open && close()}
        title="¿Confirmar el depósito?"
        description={target?.kind === 'confirm' ? `Confirma que ${formatMoneyIn(target.payment.amount, target.payment.currency)} del pago ${target.payment.number} ya aparece en el banco.` : undefined}
        customer={sale.customer_name}
        confirmLabel="Confirmar depósito"
        onConfirm={() => (target?.kind === 'confirm' ? doConfirm(target.payment) : undefined)}
      />
    </>
  );
}
