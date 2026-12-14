import { useState, type ReactNode } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';

import { AutorizacionTotp, authError, useAutorizacionTotp } from '@/components/payments/AutorizacionTotp';
import { paymentsAPI } from '@/lib/api/loans';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';

interface ReversePaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  paymentId: string;
  customer?: string | null;
  amount?: number | string | null;
  /** Moneda del pago (la de su préstamo). */
  currency: string;
  /** Tras un reverso correcto (el diálogo ya se cierra solo). */
  onReversed: () => void | Promise<void>;
  /** Recibo del pago, para el título («¿Revertir RC-04418?»). */
  paymentNumber?: string | null;
  /** Balance de capital antes y después del pago: al revertir vuelve al de antes. */
  balanceAntes?: number | string | null;
  balanceDespues?: number | string | null;
  /** «cuotas 3–4», «abono a capital»…: lo que vuelve a quedar pendiente. */
  cuotasLabel?: string | null;
}

function Fila({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function capitalizar(texto: string): string {
  return texto ? texto[0].toUpperCase() + texto.slice(1) : texto;
}

/**
 * Revertir un pago (modal `pay-modal` del prototipo): motivo obligatorio y el código de 6
 * dígitos del dueño o un administrador con verificación en dos pasos, aunque quien revierte
 * sea administrador.
 */
export function ReversePaymentDialog({
  open,
  onOpenChange,
  paymentId,
  customer,
  amount,
  currency,
  onReversed,
  paymentNumber,
  balanceAntes,
  balanceDespues,
  cuotasLabel,
}: ReversePaymentDialogProps) {
  const [reason, setReason] = useState('');
  const [enviando, setEnviando] = useState(false);
  const auth = useAutorizacionTotp(open);

  const reset = () => {
    setReason('');
    auth.reset();
  };

  const cambiarAbierto = (next: boolean) => {
    if (enviando) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const ready = !!reason.trim() && auth.completa && !enviando;

  const confirmar = async () => {
    if (!ready) return;
    auth.setError(null);
    setEnviando(true);
    try {
      await paymentsAPI.reversePayment(paymentId, reason.trim(), Number(auth.authorizerId), auth.code);
    } catch (err) {
      auth.setError(authError(err, 'No se pudo revertir el pago.'));
      auth.setCode('');
      setEnviando(false);
      return; // sigue abierto para reintentar
    }
    setEnviando(false);
    reset();
    onOpenChange(false);
    await onReversed();
  };

  const hayBalance = balanceAntes != null && balanceDespues != null;
  const hayMonto = amount !== undefined && amount !== null && amount !== '';

  return (
    <AlertDialog.Root open={open} onOpenChange={cambiarAbierto}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="cf-pay-modal__overlay" />
        <AlertDialog.Content className="cf-root cf-pay-modal" onEscapeKeyDown={(e) => enviando && e.preventDefault()}>
          <div className="cf-pay-modal__head">
            <div className="cf-pay-modal__eyebrow">Revertir pago</div>
            <AlertDialog.Title className="cf-pay-modal__title">
              {paymentNumber ? `¿Revertir ${paymentNumber}?` : '¿Revertir este pago?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="cf-pay-modal__desc">
              El pago se anulará y el balance del préstamo se recalculará. Esta acción no se puede deshacer.
            </AlertDialog.Description>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void confirmar();
            }}
          >
            <div className="cf-pay-modal__body">
              {hayBalance || cuotasLabel || hayMonto ? (
                <dl className="cf-dl cf-pay-modal__rows">
                  {hayMonto ? (
                    <Fila label={customer ? `Pago de ${customer}` : 'Monto del pago'}>
                      <span className="cf-mono">{formatMoney(amount, `${simboloMoneda(currency)} `)}</span>
                    </Fila>
                  ) : null}
                  {hayBalance ? (
                    <Fila label="Balance de capital tras este pago">
                      <span className="cf-mono">
                        <s className="pay-struck mr-2">{formatMoney(balanceDespues, '')}</s>
                        {formatMoney(balanceAntes, '')}
                      </span>
                    </Fila>
                  ) : null}
                  {cuotasLabel ? <Fila label={capitalizar(cuotasLabel)}>vuelve a quedar pendiente</Fila> : null}
                </dl>
              ) : null}

              <div className="cf-field mt-6">
                <label className="cf-label" htmlFor="reverse-reason">
                  Motivo (obligatorio)
                </label>
                <textarea
                  id="reverse-reason"
                  className="cf-input"
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ej.: se registró en el préstamo equivocado"
                  aria-describedby="reverse-reason-hint"
                  required
                />
                <div id="reverse-reason-hint" className="cf-hint">
                  Queda en la bitácora del pago.
                </div>
              </div>

              <AutorizacionTotp auth={auth} idPrefix="reverse" disabled={enviando}>
                Revertir siempre pide su código, aunque quien revierte sea administrador. Lo escribe la persona que
                autoriza, desde su app autenticadora.
              </AutorizacionTotp>

              {auth.error?.kind === 'other' ? (
                <p role="alert" className="cf-error">
                  {auth.error.message}
                </p>
              ) : null}
            </div>

            <div className="cf-pay-modal__foot">
              <AlertDialog.Cancel className="cf-btn cf-btn--secondary" disabled={enviando}>
                Cancelar
              </AlertDialog.Cancel>
              <button type="submit" className="cf-btn cf-btn--destructive" disabled={!ready}>
                {enviando ? 'Revirtiendo…' : 'Autorizar y revertir'}
              </button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
