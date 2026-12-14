import { useState } from 'react';
import { FileText } from 'lucide-react';
import { toast } from 'sonner';
import { constructoraAPI } from '@/lib/api/constructora';
import { openPdf } from '@/lib/api/download';
import { constructoraError } from '@/lib/constructora/errors';

/** Abre en otra pestaña el comprobante (PDF) del pago de una comisión; sólo existe para una pagada. */
export function CommissionReceiptButton({ commissionId, label, className = '' }: { commissionId: string; label?: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await openPdf(constructoraAPI.commissionReceiptPdfUrl(commissionId));
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo obtener el comprobante.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`cf-btn cf-btn--secondary cf-btn--sm ${className}`} aria-label={label} disabled={busy} onClick={() => void open()}>
      <FileText aria-hidden="true" />Comprobante
    </button>
  );
}
