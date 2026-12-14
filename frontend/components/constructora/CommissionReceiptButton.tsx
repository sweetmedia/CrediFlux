import { useState } from 'react';
import { FileText } from 'lucide-react';
import { toast } from 'sonner';
import { SplitButton } from '@/components/cf/SplitButton';
import { constructoraAPI } from '@/lib/api/constructora';
import { openPdf } from '@/lib/api/download';
import { constructoraError } from '@/lib/constructora/errors';
import { TAMANOS_IMPRESO, type FormatoImpreso } from '@/lib/constructora/print';

/** Abre en otra pestaña el comprobante (PDF) del pago de una comisión, en carta o, desde la flecha, en
 * ticket de 80 mm; sólo existe para una pagada. */
export function CommissionReceiptButton({ commissionId, label, className = '' }: { commissionId: string; label?: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  const open = async (formato?: FormatoImpreso) => {
    if (busy) return;
    setBusy(true);
    try {
      await openPdf(constructoraAPI.commissionReceiptPdfUrl(commissionId, formato));
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo obtener el comprobante.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className={className} role="group" aria-label={label}>
      <SplitButton
        size="sm"
        disabled={busy}
        onClick={() => void open()}
        menuLabel={`Tamaño: ${label ?? 'comprobante de la comisión'}`}
        options={TAMANOS_IMPRESO.map(({ label: tamano, formato }) => ({ label: tamano, onSelect: () => void open(formato) }))}
      >
        <FileText aria-hidden="true" />Comprobante
      </SplitButton>
    </span>
  );
}
