import { useState } from 'react';
import { toast } from 'sonner';
import { SplitButton } from '@/components/cf/SplitButton';
import { downloadPdf, openPdf } from '@/lib/api/download';
import { constructoraError } from '@/lib/constructora/errors';

interface PdfButtonsProps {
  /** `path` es la ruta del API (`constructoraAPI.balancePdfUrl(id)`), no un enlace directo. */
  items: { label: string; path: string; ticketPath?: string }[];
}

/** Un botón por impreso: abre el PDF en otra pestaña y ofrece «Descargar»; con `ticketPath` trae además
 * el menú de tamaños (Carta / Ticket 80 mm). Un error sale en un aviso. */
export function PdfButtons({ items }: PdfButtonsProps) {
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo obtener el PDF.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {items.map(({ label, path, ticketPath }) => (
        <span key={path} className="inline-flex items-center gap-1">
          {ticketPath ? (
            <SplitButton
              size="sm"
              disabled={busy !== null}
              onClick={() => void run(`open:${path}`, () => openPdf(path))}
              menuLabel={`Tamaño: ${label}`}
              options={[
                { label: 'Carta', onSelect: () => void run(`open:${path}`, () => openPdf(path)) },
                { label: 'Ticket 80 mm', onSelect: () => void run(`open:${ticketPath}`, () => openPdf(ticketPath)) },
              ]}
            >
              {label}
            </SplitButton>
          ) : (
            <button
              type="button"
              className="cf-btn cf-btn--secondary cf-btn--sm"
              disabled={busy !== null}
              onClick={() => run(`open:${path}`, () => openPdf(path))}
            >
              {label}
            </button>
          )}
          <button
            type="button"
            className="cf-btn cf-btn--ghost cf-btn--sm"
            aria-label={`Descargar ${label}`}
            disabled={busy !== null}
            onClick={() => run(`down:${path}`, () => downloadPdf(path, `${path.split('/').pop() || 'documento'}`))}
          >
            Descargar
          </button>
        </span>
      ))}
    </div>
  );
}
