import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { MoneyText } from '@/components/constructora/MoneyText';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { DataTable } from '@/components/ui/data-table';
import { constructoraAPI } from '@/lib/api/constructora';
import { TAMANOS_IMPRESO } from '@/lib/constructora/print';
import { openFile, openPdf } from '@/lib/api/download';
import { formatShortDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import { DESTINATION_LABELS, METHOD_LABELS, labelOf } from '@/lib/constructora/labels';
import { itemLabel } from '@/lib/constructora/plan';
import type { Currency, PlanItem, SalePayment } from '@/types/constructora';

interface PaymentsTableProps {
  payments: SalePayment[];
  /** Moneda de la venta (en la que se aplican los pagos). */
  currency: Currency;
  /** Plan de la venta: con él, «Aplicado» dice a qué cuotas fue el pago. */
  items?: PlanItem[];
  /** Anular el pago (lo cablea quien tenga `payments.void`); sin él no se dibuja el botón. */
  onVoid?: (payment: SalePayment) => void;
  onConfirmDeposit?: (payment: SalePayment) => void;
  /** Adjuntar o cambiar el comprobante; sin él sólo se puede ver el que ya existe. */
  onVoucher?: (payment: SalePayment) => void;
}

const MENU_ITEM = 'block w-full px-4 py-2 text-left text-[13px] hover:bg-forest-50 disabled:opacity-50';
/** Alto reservado para decidir si el menú abre hacia arriba (cuatro opciones). */
const MENU_ROOM = 170;

interface OpenMenu {
  id: string;
  /** `size`: el menú de tamaños del recibo; `more`: las demás acciones del pago. */
  kind: 'more' | 'size';
  style: { top?: number; bottom?: number; right: number };
}

/** Pagos recibidos de una venta: monto en su moneda con la tasa, lo aplicado, método, destino (con su estado) y recibo. */
export function PaymentsTable({ payments, currency, items, onVoid, onConfirmDeposit, onVoucher }: PaymentsTableProps) {
  const [busy, setBusy] = useState<string | null>(null);
  // El menú «Más» de una fila. Su estado vive aquí y no en la celda: DataTable vuelve a montar las celdas
  // cuando cambian las columnas (por eso `menu` no está entre sus dependencias y `aria-expanded` se pone
  // a mano en el botón que lo abrió). Va con `position: fixed`, anclado al botón, porque el contenedor
  // con `overflow-x-auto` recortaría un menú absoluto.
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeMenu = () => setMenu(null);

  useEffect(() => {
    if (!menu) return;
    const trigger = triggerRef.current;
    trigger?.setAttribute('aria-expanded', 'true');
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const shut = () => setMenu(null);
    const outside = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (menuRef.current?.contains(target) || target?.closest?.('[data-row-menu]')) return;
      shut();
    };
    document.addEventListener('mousedown', outside);
    window.addEventListener('scroll', shut, true);
    window.addEventListener('resize', shut);
    return () => {
      trigger?.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('scroll', shut, true);
      window.removeEventListener('resize', shut);
    };
  }, [menu]);

  const toggleMenu = (id: string, e: ReactMouseEvent<HTMLButtonElement>, kind: OpenMenu['kind'] = 'more') => {
    const trigger = e.currentTarget;
    const r = trigger.getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - r.right);
    const up = r.bottom + MENU_ROOM > window.innerHeight && r.top > MENU_ROOM;
    triggerRef.current = trigger;
    setMenu((open) => (open?.id === id && open.kind === kind ? null : { id, kind, style: up ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right } }));
  };
  /** Escape cierra y devuelve el foco al botón «Más» de la fila. */
  const escapeMenu = () => {
    closeMenu();
    if (triggerRef.current?.isConnected) triggerRef.current.focus();
  };

  const actionsOf = (p: SalePayment) => {
    const live = p.status === 'completado';
    return {
      view: p.has_voucher,
      voucher: !!onVoucher && live,
      confirm: !!onConfirmDeposit && live && p.destination === 'banco' && !p.deposit_confirmed,
      void: !!onVoid && live,
    };
  };
  const menuPayment = menu ? payments.find((p) => p.id === menu.id) : undefined;
  const menuActions = menuPayment ? actionsOf(menuPayment) : null;

  const run = async (key: string, action: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } catch (err) {
      toast.error(constructoraError(err, fallback));
    } finally {
      setBusy(null);
    }
  };

  const columns = useMemo<ColumnDef<SalePayment, any>[]>(() => {
    const totalCuotas = (items ?? []).filter((i) => i.kind === 'cuota').length;
    const cols: ColumnDef<SalePayment, any>[] = [
      { id: 'number', header: 'Número', accessorFn: (p) => p.number, cell: ({ row: { original: p } }) => <span className="cf-mono whitespace-nowrap">{p.number}</span>, meta: { type: 'text' } },
      { id: 'date', header: 'Fecha', accessorFn: (p) => p.date, cell: ({ row: { original: p } }) => <span className="cf-mono whitespace-nowrap">{formatShortDate(p.date)}</span>, meta: { type: 'date' } },
      {
        id: 'received',
        header: 'Recibido',
        accessorFn: (p) => p.amount,
        cell: ({ row: { original: p } }) => (
          <div>
            <MoneyText amount={p.amount} currency={p.currency} />
            {/* La tasa va en la línea de abajo: en la misma línea la columna no cabe a 1440. */}
            {p.currency !== p.converted_currency && p.rate && (
              <span className="cf-table__sub whitespace-nowrap">× {p.rate}{p.rate_edited ? ' · tasa editada' : ''}</span>
            )}
          </div>
        ),
        meta: { type: 'num' },
      },
      {
        id: 'applied',
        header: 'Aplicado',
        accessorFn: (p) => p.converted_amount,
        cell: ({ row: { original: p } }) => {
          const labels = (items ?? []).length
            ? p.allocations.map((a) => items!.find((i) => i.id === a.item)).filter((i): i is PlanItem => !!i).map((i) => itemLabel(i, totalCuotas, items!))
            : [];
          return (
            <div>
              <MoneyText amount={p.converted_amount} currency={p.converted_currency ?? currency} />
              {labels.length > 0 && <span className="cf-table__sub">{labels.join(' + ')}</span>}
            </div>
          );
        },
        meta: { type: 'num' },
      },
      {
        // Destino y estado van plegados bajo el método (con una columna cada uno la tabla no cabe a 1440):
        // «Banco · por confirmar» para un depósito sin confirmar; un pago anulado lleva su insignia y el motivo.
        id: 'method',
        header: 'Método',
        // Ordena por método y luego por destino y estado, que ya no tienen columna propia.
        accessorFn: (p) =>
          [labelOf(METHOD_LABELS, p.method), labelOf(DESTINATION_LABELS, p.destination), p.status, p.deposit_confirmed ? '1' : '0'].join(' · '),
        cell: ({ row: { original: p } }) => (
          <div>
            <span>{labelOf(METHOD_LABELS, p.method)}</span>
            {/* Puede partirse en dos líneas («Banco ·» / «por confirmar») si la tabla va justa; nunca dentro de «por confirmar». */}
            <span className="cf-table__sub !whitespace-normal">
              <span>{labelOf(DESTINATION_LABELS, p.destination)}</span>
              {p.status === 'completado' && p.destination === 'banco' && !p.deposit_confirmed && <> · <span className="whitespace-nowrap">por confirmar</span></>}
            </span>
            {p.status !== 'completado' && (
              <>
                <span className="mt-1 block"><StatusBadge kind="payment" value={p.status} /></span>
                {p.void_reason && <span className="cf-table__sub">{p.void_reason}</span>}
              </>
            )}
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'actions',
        header: 'Recibo',
        cell: ({ row: { original: p } }) => {
          const actions = actionsOf(p);
          return (
            <div className="-ml-2 flex items-center gap-1 whitespace-nowrap">
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm !px-2" disabled={busy !== null} aria-label={`Recibo ${p.number}`} onClick={() => run(`r:${p.id}`, () => openPdf(constructoraAPI.receiptPdfUrl(p.id)), 'No se pudo obtener el recibo.')}>
                Recibo
              </button>
              <button type="button" data-row-menu className="cf-btn cf-btn--ghost cf-btn--sm -ml-1 !px-1" title="Tamaño del recibo" aria-haspopup="menu" aria-expanded={false} aria-label={`Tamaño del recibo ${p.number}`} onClick={(e) => toggleMenu(p.id, e, 'size')}>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {(actions.view || actions.voucher || actions.confirm || actions.void) && (
                <button type="button" data-row-menu className="cf-btn cf-btn--ghost cf-btn--sm !px-2" title="Más acciones" aria-haspopup="menu" aria-expanded={false} aria-label={`Más acciones del pago ${p.number}`} onClick={(e) => toggleMenu(p.id, e)}>
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          );
        },
        meta: { sortable: false },
      },
    ];
    return cols;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, currency, busy, onVoid, onConfirmDeposit, onVoucher]);

  return (
    <div className="relative cf-table-box overflow-x-auto rounded border border-forest-900/10 bg-white">
      <DataTable
        columns={columns}
        data={payments}
        initialSort={{ id: 'date', desc: true }}
        className="cf-table--dense"
        empty={<p className="py-4 text-center text-[13px] text-sage-600">Todavía no hay pagos.</p>}
      />
      {menu && menuPayment && menu.kind === 'size' && (
        <div ref={menuRef} role="menu" aria-label={`Tamaño del recibo ${menuPayment.number}`} className="fixed z-30 min-w-40 rounded border border-forest-900/10 bg-white py-1 shadow-lg" style={menu.style} onKeyDown={(e) => e.key === 'Escape' && escapeMenu()}>
          {TAMANOS_IMPRESO.map(({ label, formato }) => (
            <button key={formato} type="button" role="menuitem" className={MENU_ITEM} disabled={busy !== null} onClick={() => { closeMenu(); void run(`r:${menuPayment.id}`, () => openPdf(constructoraAPI.receiptPdfUrl(menuPayment.id, formato)), 'No se pudo obtener el recibo.'); }}>{label}</button>
          ))}
        </div>
      )}
      {menu && menuPayment && menuActions && menu.kind === 'more' && (
        <div ref={menuRef} role="menu" aria-label={`Acciones del pago ${menuPayment.number}`} className="fixed z-30 min-w-48 rounded border border-forest-900/10 bg-white py-1 shadow-lg" style={menu.style} onKeyDown={(e) => e.key === 'Escape' && escapeMenu()}>
          {menuActions.view && (
            <button type="button" role="menuitem" className={MENU_ITEM} disabled={busy !== null} onClick={() => { closeMenu(); void run(`v:${menuPayment.id}`, () => openFile(constructoraAPI.voucherUrl(menuPayment.id)), 'No se pudo abrir el comprobante.'); }}>Ver comprobante</button>
          )}
          {menuActions.voucher && (
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { closeMenu(); onVoucher?.(menuPayment); }}>{menuPayment.has_voucher ? 'Cambiar comprobante' : 'Subir comprobante'}</button>
          )}
          {menuActions.confirm && (
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => { closeMenu(); onConfirmDeposit?.(menuPayment); }}>Confirmar depósito</button>
          )}
          {menuActions.void && (
            <button type="button" role="menuitem" className={`${MENU_ITEM} text-flame-700`} onClick={() => { closeMenu(); onVoid?.(menuPayment); }}>Anular</button>
          )}
        </div>
      )}
    </div>
  );
}
