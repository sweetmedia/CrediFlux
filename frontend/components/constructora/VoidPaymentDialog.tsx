import { toast } from 'sonner';
import { TotpAuthorizationDialog } from '@/components/auth/TotpAuthorizationDialog';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { formatMoneyIn } from '@/lib/constructora/money';
import type { SalePayment, VoidPaymentBody } from '@/types/constructora';

interface VoidPaymentDialogProps {
  payment: SalePayment;
  customer: string;
  onClose: () => void;
}

/**
 * Anular un pago: motivo y la autorización TOTP del dueño o de un administrador. Un código errado
 * («Quedan N intentos»), el bloqueo (429) o un `sin_turno` dejan el diálogo abierto y sin código;
 * el pago no cambia hasta que el servidor lo anula.
 */
export function VoidPaymentDialog({ payment, customer, onClose }: VoidPaymentDialogProps) {
  const voidPayment = useConstructoraMutation((body: VoidPaymentBody) => constructoraAPI.voidPayment(payment.id, body));
  return (
    <TotpAuthorizationDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Anular el pago ${payment.number}`}
      description={`${formatMoneyIn(payment.amount, payment.currency)} · el pago se revierte del plan y el dinero sale de la caja o del banco. Lo autoriza el dueño o un administrador con su código de verificación.`}
      customer={customer}
      confirmLabel="Anular pago"
      reasonLabel="Motivo"
      reasonPlaceholder="Ej.: el depósito se registró dos veces"
      errorFallback="No se pudo anular el pago."
      onSubmit={async (reason, authorizerId, code) => {
        await voidPayment.mutateAsync({ reason, authorizer_id: authorizerId, code });
        toast.success(`Pago ${payment.number} anulado`);
      }}
    />
  );
}
