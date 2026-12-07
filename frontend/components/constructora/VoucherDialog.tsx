import { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { VoucherField } from '@/components/constructora/payment/VoucherField';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { paymentError, validateVoucher } from '@/lib/constructora/payment';
import type { SalePayment } from '@/types/constructora';

/** Sube, cambia o quita el comprobante de un pago ya registrado (PDF o foto, hasta 10 MB). */
export function VoucherDialog({ payment, onClose }: { payment: SalePayment; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inFlight = useRef(false);
  const save = useConstructoraMutation((f: File) => constructoraAPI.setVoucher(payment.id, f));
  const remove = useConstructoraMutation(() => constructoraAPI.clearVoucher(payment.id));
  const busy = save.isPending || remove.isPending;
  const clientError = file ? validateVoucher(file) : null;

  async function run(action: () => Promise<unknown>, done: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      await action();
      toast.success(done);
      onClose();
    } catch (err) {
      setError(paymentError(err, 'No se pudo guardar el comprobante.'));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{payment.has_voucher ? 'Cambiar comprobante' : 'Subir comprobante'}</DialogTitle>
          <DialogDescription>
            Pago {payment.number}.{payment.has_voucher && payment.voucher_name ? ` Ahora tiene: ${payment.voucher_name}.` : ''} Foto o PDF, hasta 10 MB.
          </DialogDescription>
        </DialogHeader>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <VoucherField file={file} onChange={(f) => { setFile(f); setError(null); }} error={clientError} />
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div>
            {payment.has_voucher && !confirmRemove && (
              <button type="button" className="cf-btn cf-btn--ghost text-flame-700" disabled={busy} onClick={() => setConfirmRemove(true)}>Quitar comprobante</button>
            )}
            {payment.has_voucher && confirmRemove && (
              <span className="flex items-center gap-2 text-[13px]">
                ¿Quitar el archivo?
                <button type="button" className="cf-btn cf-btn--destructive cf-btn--sm" disabled={busy} onClick={() => run(() => remove.mutateAsync(), 'Comprobante quitado')}>Sí, quitar</button>
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={busy} onClick={() => setConfirmRemove(false)}>No</button>
              </span>
            )}
          </div>
          <div className="flex gap-3">
            <button type="button" className="cf-btn cf-btn--secondary" disabled={busy} onClick={onClose}>Cancelar</button>
            <button type="button" className="cf-btn cf-btn--primary" disabled={busy || !file || !!clientError} onClick={() => file && run(() => save.mutateAsync(file), 'Comprobante guardado')}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {payment.has_voucher ? 'Reemplazar' : 'Subir'}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
