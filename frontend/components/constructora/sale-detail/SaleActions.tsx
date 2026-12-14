import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Download } from 'lucide-react';
import { toast } from 'sonner';
import { constructoraAPI } from '@/lib/api/constructora';
import { downloadPdf, openPdf } from '@/lib/api/download';
import { constructoraError } from '@/lib/constructora/errors';
import Link from '@/lib/navigation/link';
import type { SaleDetail } from '@/types/constructora';

export type SaleDialog = 'balance' | 'cancel' | 'release' | 'deliver';

interface SaleActionsProps {
  sale: SaleDetail;
  can: (code: string) => boolean;
  /** `cancel_requires_totp` todavía no llegó: no se abre el diálogo de cancelar sin saberlo. */
  rulesReady: boolean;
  onOpen: (dialog: SaleDialog) => void;
}

const ITEM = 'block w-full px-4 py-2 text-left text-[13px] hover:bg-forest-50 disabled:opacity-50';

/** Botón con menú desplegable: se cierra con Escape, al elegir (lo hace quien lo usa) o al pulsar fuera. */
function HeaderMenu({ label, open, onToggle, children }: { label: string; open: boolean; onToggle: (open: boolean) => void; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onToggle(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open, onToggle]);
  return (
    <span ref={ref} className="relative" onKeyDown={(e) => e.key === 'Escape' && onToggle(false)}>
      <button type="button" className="cf-btn cf-btn--secondary" aria-haspopup="menu" aria-expanded={open} onClick={() => onToggle(!open)}>
        {label}<ChevronDown aria-hidden="true" />
      </button>
      {open && <div role="menu" aria-label={label} className="absolute right-0 z-20 mt-1 min-w-56 rounded border border-forest-900/10 bg-white py-1 shadow-lg">{children}</div>}
    </span>
  );
}

/**
 * Acciones de la cabecera: el menú «Imprimir» (balance de cuotas en carta o en ticket de 80 mm y estado del cliente; cada uno se
 * abre en otra pestaña o se descarga), hasta tres botones (reacomodar, enviar balance, registrar
 * pago) y el menú «Más». Lo que el usuario no puede hacer por permiso o por el estado de la venta no
 * se dibuja.
 */
export function SaleActions({ sale, can, rulesReady, onOpen }: SaleActionsProps) {
  const [menu, setMenu] = useState<'print' | 'more' | null>(null);
  const [busy, setBusy] = useState(false);
  const { status } = sale;
  const open = status === 'separada' || status === 'activa' || status === 'inicial_saldado';
  const id = encodeURIComponent(sale.id);
  const canCancel = open && can('constructora.sales.cancel');
  const canDeliver = status === 'inicial_saldado' && can('constructora.sales.create');
  const pick = (dialog: SaleDialog) => { setMenu(null); onOpen(dialog); };
  const prints = [
    { label: 'Balance de cuotas · Carta', path: constructoraAPI.balancePdfUrl(sale.id) },
    { label: 'Balance de cuotas · Ticket 80 mm', path: constructoraAPI.balancePdfUrl(sale.id, 'ticket') },
    { label: 'Estado del cliente', path: constructoraAPI.statementPdfUrl(sale.id) },
  ];
  const pdf = async (action: () => Promise<void>) => {
    if (busy) return;
    setMenu(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo obtener el PDF.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <HeaderMenu label="Imprimir" open={menu === 'print'} onToggle={(v) => setMenu(v ? 'print' : null)}>
        {prints.map(({ label, path }) => (
          <div key={path} className="flex items-center">
            <button type="button" role="menuitem" className={`${ITEM} whitespace-nowrap`} disabled={busy} onClick={() => pdf(() => openPdf(path))}>{label}</button>
            <button
              type="button"
              role="menuitem"
              className="cf-btn cf-btn--ghost cf-btn--icon mr-2 shrink-0"
              aria-label={`Descargar ${label}`}
              title="Descargar"
              disabled={busy}
              onClick={() => pdf(() => downloadPdf(path, path.split('?')[0].split('/').pop() || 'documento'))}
            >
              <Download aria-hidden="true" />
            </button>
          </div>
        ))}
      </HeaderMenu>
      {open && can('constructora.sales.edit_plan') && (
        <Link href={`/constructora/sales/${id}/replan`} className="cf-btn cf-btn--secondary">Reacomodar plan</Link>
      )}
      {status !== 'cancelada' && status !== 'borrador' && can('constructora.payments.create') && (
        <button type="button" className="cf-btn cf-btn--secondary" onClick={() => onOpen('balance')}>Enviar balance</button>
      )}
      {open && can('constructora.payments.create') && (
        <Link href={`/constructora/sales/${id}/payment`} className="cf-btn cf-btn--primary">Registrar pago</Link>
      )}
      {(canCancel || canDeliver) && (
        <HeaderMenu label="Más" open={menu === 'more'} onToggle={(v) => setMenu(v ? 'more' : null)}>
          {canDeliver && <button type="button" role="menuitem" className={ITEM} onClick={() => pick('deliver')}>Marcar entregada</button>}
          {canCancel && status === 'separada' && (
            <button type="button" role="menuitem" className={`${ITEM} text-flame-700`} disabled={!rulesReady} onClick={() => pick('release')}>Liberar unidad</button>
          )}
          {canCancel && status !== 'separada' && (
            <button type="button" role="menuitem" className={`${ITEM} text-flame-700`} disabled={!rulesReady} onClick={() => pick('cancel')}>Cancelar venta</button>
          )}
        </HeaderMenu>
      )}
    </>
  );
}
