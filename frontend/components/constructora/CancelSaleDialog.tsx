import { useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { TotpAuthorizationDialog } from '@/components/auth/TotpAuthorizationDialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MoneyText } from '@/components/constructora/MoneyText';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { formatMoneyIn, toCents } from '@/lib/constructora/money';
import type { CancelSaleResult, Sale, TotpAuthorization } from '@/types/constructora';

/** Lo que el diálogo usa de la venta: sirve la fila de la lista y el detalle. */
type CancelableSale = Pick<Sale, 'id' | 'number' | 'customer_name' | 'currency' | 'paid_total'>;

interface CancelSaleDialogProps {
  sale: CancelableSale;
  /** `cancel_requires_totp` del tenant: pide quién autoriza y su código. */
  requiresTotp: boolean;
  /** Motivo con el que arranca el campo (editable): «Separación liberada» al liberar la unidad. */
  initialReason?: string;
  /** «Liberar unidad» de una separación: cambia los textos, el endpoint es el mismo. */
  release?: boolean;
  onClose: () => void;
}

const NOTE =
  'Los pagos no se anulan al cancelar: si hay que devolver dinero, la devolución se registra anulando esos pagos.';

/** Qué hace «Cancelar»/«Liberar»: cancela la venta y su comisión pendiente, libera la unidad y deja los pagos como están. */
function cancelCopy(sale: CancelableSale): string {
  const received = toCents(sale.paid_total) > 0
    ? `Ya se recibieron ${formatMoneyIn(sale.paid_total, sale.currency)}: no se anulan al cancelar.`
    : 'Todavía no se ha recibido dinero.';
  return `Esto cancela la venta ${sale.number} y su comisión pendiente. La unidad vuelve a estar disponible. ${received} Si hay que devolver dinero, la devolución se registra aparte, anulando esos pagos.`;
}

/**
 * Cancela la venta (libera la unidad). Pide el motivo y, con `cancel_requires_totp`, el autorizador
 * (dueño o administrador) y su código; un código errado deja el diálogo abierto. Al terminar muestra
 * lo cobrado del inicial (`monto_cobrado`), que es lo que habría que devolver.
 */
export function CancelSaleDialog({ sale, requiresTotp, initialReason = '', release = false, onClose }: CancelSaleDialogProps) {
  const [result, setResult] = useState<CancelSaleResult | null>(null);
  const done = useRef(false);
  const cancel = useConstructoraMutation(
    (vars: { reason: string; authorization?: TotpAuthorization }) => constructoraAPI.cancelSale(sale.id, vars.reason, vars.authorization),
  );
  const title = release ? 'Liberar la unidad' : 'Cancelar la venta';
  const buyer = sale.customer_name;

  async function run(reason: string, authorization?: TotpAuthorization) {
    const res = await cancel.mutateAsync({ reason, authorization });
    done.current = true;
    setResult(res);
  }

  if (result) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{release ? 'Unidad liberada' : 'Venta cancelada'}</DialogTitle>
            <DialogDescription>{sale.number} · {buyer}</DialogDescription>
          </DialogHeader>
          <p className="text-[14px] text-forest-900">
            Monto cobrado: <MoneyText amount={result.monto_cobrado} currency={sale.currency} className="font-medium" />
          </p>
          <p className="text-[13px] text-sage-600">{NOTE}</p>
          <div className="flex justify-end pt-2">
            <button type="button" className="cf-btn cf-btn--primary" onClick={onClose}>Entendido</button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  if (requiresTotp) {
    return (
      <TotpAuthorizationDialog
        open
        onOpenChange={(open) => {
          if (!open && !done.current) onClose();
        }}
        title={`${title}: ${sale.number}`}
        description={`${cancelCopy(sale)} Lo autoriza el dueño o un administrador con su código de verificación.`}
        customer={buyer}
        confirmLabel={release ? 'Liberar unidad' : 'Cancelar venta'}
        reasonLabel="Motivo"
        reasonPlaceholder="Ej.: el comprador desistió"
        initialReason={initialReason}
        errorFallback="No se pudo cancelar la venta."
        onSubmit={(reason, authorizerId, code) => run(reason, { authorizer_id: authorizerId, code })}
      />
    );
  }

  return <PlainCancel title={title} sale={sale} initialReason={initialReason} release={release} pending={cancel.isPending} onRun={run} onClose={onClose} />;
}

function PlainCancel({ title, sale, initialReason, release, pending, onRun, onClose }: {
  title: string; sale: CancelableSale; initialReason: string; release: boolean; pending: boolean;
  onRun: (reason: string) => Promise<void>; onClose: () => void;
}) {
  const [reason, setReason] = useState(initialReason);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending || inFlight.current) return;
    if (!reason.trim()) {
      setError('Indica el motivo.');
      return;
    }
    setError(null);
    inFlight.current = true;
    try {
      await onRun(reason.trim());
    } catch (err) {
      setError(constructoraError(err, 'No se pudo cancelar la venta.'));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{sale.customer_name}. {cancelCopy(sale)}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <div className="cf-field">
            <label className="cf-label" htmlFor="cancel-reason">Motivo</label>
            <textarea id="cancel-reason" className="cf-input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: el comprador desistió" />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={pending}>Volver</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={pending}>
              {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {release ? 'Liberar unidad' : 'Cancelar venta'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
