import { TotpAuthorizationDialog } from '@/components/auth/TotpAuthorizationDialog';
import { paymentsAPI } from '@/lib/api/loans';

interface ReversePaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  paymentId: string;
  customer?: string | null;
  amount?: number | string | null;
  /** Tras un reverso correcto (el diálogo ya se cierra solo). */
  onReversed: () => void | Promise<void>;
}

/**
 * Reverso de un pago de préstamo (Task 14): motivo, autorizador (dueño o administrador con 2FA)
 * y su código de 6 dígitos. Es una envoltura de `TotpAuthorizationDialog`.
 */
export function ReversePaymentDialog({
  open,
  onOpenChange,
  paymentId,
  customer,
  amount,
  onReversed,
}: ReversePaymentDialogProps) {
  return (
    <TotpAuthorizationDialog
      open={open}
      onOpenChange={onOpenChange}
      title="¿Revertir este pago?"
      description="El pago se anulará y el balance del préstamo se recalculará. Lo autoriza el dueño o un administrador con su código de verificación."
      customer={customer}
      amount={amount}
      confirmLabel="Revertir pago"
      errorFallback="Error al revertir el pago"
      reasonLabel="Motivo del reverso"
      reasonPlaceholder="Ej.: pago registrado en el préstamo equivocado"
      onSubmit={async (reason, authorizerId, code) => {
        await paymentsAPI.reversePayment(paymentId, reason, authorizerId, code);
      }}
      onSuccess={onReversed}
    />
  );
}
