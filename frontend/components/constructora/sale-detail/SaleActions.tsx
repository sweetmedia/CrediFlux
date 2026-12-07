import { useState } from 'react';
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

/**
 * Acciones de la cabecera: hasta tres botones (reacomodar, enviar balance, registrar pago) y el menú
 * «Más». Lo que el usuario no puede hacer por permiso o por el estado de la venta no se dibuja.
 */
export function SaleActions({ sale, can, rulesReady, onOpen }: SaleActionsProps) {
  const [menu, setMenu] = useState(false);
  const { status } = sale;
  const open = status === 'separada' || status === 'activa' || status === 'inicial_saldado';
  const id = encodeURIComponent(sale.id);
  const canCancel = open && can('constructora.sales.cancel');
  const canDeliver = status === 'inicial_saldado' && can('constructora.sales.create');
  const pick = (dialog: SaleDialog) => { setMenu(false); onOpen(dialog); };

  return (
    <>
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
        <span className="relative">
          <button type="button" className="cf-btn cf-btn--ghost" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>Más</button>
          {menu && (
            <div role="menu" className="absolute right-0 z-20 mt-1 min-w-48 rounded border border-forest-900/10 bg-white py-1 shadow-lg" onKeyDown={(e) => e.key === 'Escape' && setMenu(false)}>
              {canDeliver && <button type="button" role="menuitem" className="block w-full px-4 py-2 text-left text-[13px] hover:bg-forest-50" onClick={() => pick('deliver')}>Marcar entregada</button>}
              {canCancel && status === 'separada' && (
                <button type="button" role="menuitem" className="block w-full px-4 py-2 text-left text-[13px] text-flame-700 hover:bg-forest-50 disabled:opacity-50" disabled={!rulesReady} onClick={() => pick('release')}>Liberar unidad</button>
              )}
              {canCancel && status !== 'separada' && (
                <button type="button" role="menuitem" className="block w-full px-4 py-2 text-left text-[13px] text-flame-700 hover:bg-forest-50 disabled:opacity-50" disabled={!rulesReady} onClick={() => pick('cancel')}>Cancelar venta</button>
              )}
            </div>
          )}
        </span>
      )}
    </>
  );
}
