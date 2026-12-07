import { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { MoneyText } from '@/components/constructora/MoneyText';
import { StatusBadge } from '@/components/constructora/StatusBadge';
import { DataTable } from '@/components/ui/data-table';
import { constructoraAPI } from '@/lib/api/constructora';
import { openFile, openPdf } from '@/lib/api/download';
import { formatShortDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import { DESTINATION_LABELS, METHOD_LABELS, labelOf } from '@/lib/constructora/labels';
import { formatMoneyIn } from '@/lib/constructora/money';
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

/** Pagos recibidos de una venta: monto en su moneda con la tasa, lo aplicado, método, destino y recibo. */
export function PaymentsTable({ payments, currency, items, onVoid, onConfirmDeposit, onVoucher }: PaymentsTableProps) {
  const [busy, setBusy] = useState<string | null>(null);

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
      { id: 'number', header: 'Número', accessorFn: (p) => p.number, cell: ({ row: { original: p } }) => <span className="cf-mono">{p.number}</span>, meta: { type: 'text' } },
      { id: 'date', header: 'Fecha', accessorFn: (p) => p.date, cell: ({ row: { original: p } }) => <span className="cf-mono whitespace-nowrap">{formatShortDate(p.date)}</span>, meta: { type: 'date' } },
      {
        id: 'received',
        header: 'Recibido',
        accessorFn: (p) => p.amount,
        cell: ({ row: { original: p } }) => (
          <div>
            {p.currency !== p.converted_currency && p.rate ? (
              <span className="font-mono tabular-nums whitespace-nowrap">{formatMoneyIn(p.amount, p.currency)} × {p.rate}</span>
            ) : (
              <MoneyText amount={p.amount} currency={p.currency} />
            )}
            {p.rate_edited && <span className="cf-table__sub">tasa editada</span>}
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
      { id: 'method', header: 'Método', accessorFn: (p) => labelOf(METHOD_LABELS, p.method), meta: { type: 'text' } },
      {
        id: 'destination',
        header: 'Destino',
        accessorFn: (p) => p.destination,
        cell: ({ row: { original: p } }) => (
          <div>
            {labelOf(DESTINATION_LABELS, p.destination)}
            {p.destination === 'banco' && p.status === 'completado' && !p.deposit_confirmed && <span className="cf-table__sub">sin confirmar</span>}
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'status',
        header: 'Estado',
        accessorFn: (p) => p.status,
        cell: ({ row: { original: p } }) => (
          <div>
            <StatusBadge kind="payment" value={p.status} />
            {p.status === 'anulado' && p.void_reason && <span className="cf-table__sub">{p.void_reason}</span>}
          </div>
        ),
        meta: { type: 'text' },
      },
      {
        id: 'actions',
        header: 'Recibo',
        cell: ({ row: { original: p } }) => (
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={busy !== null} aria-label={`Recibo ${p.number}`} onClick={() => run(`r:${p.id}`, () => openPdf(constructoraAPI.receiptPdfUrl(p.id)), 'No se pudo obtener el recibo.')}>
              Recibo
            </button>
            {p.has_voucher && (
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={busy !== null} aria-label={`Comprobante ${p.number}`} onClick={() => run(`v:${p.id}`, () => openFile(constructoraAPI.voucherUrl(p.id)), 'No se pudo abrir el comprobante.')}>
                Comprobante
              </button>
            )}
            {onVoucher && p.status === 'completado' && (
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => onVoucher(p)}>
                {p.has_voucher ? 'Cambiar comprobante' : 'Subir comprobante'}
              </button>
            )}
            {onConfirmDeposit && p.status === 'completado' && p.destination === 'banco' && !p.deposit_confirmed && (
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => onConfirmDeposit(p)}>Confirmar depósito</button>
            )}
            {onVoid && p.status === 'completado' && (
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm text-flame-700" onClick={() => onVoid(p)}>Anular</button>
            )}
          </div>
        ),
        meta: { sortable: false },
      },
    ];
    return cols;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, currency, busy, onVoid, onConfirmDeposit, onVoucher]);

  return (
    <div className="relative overflow-x-auto rounded border border-forest-900/10 bg-white">
      <DataTable
        columns={columns}
        data={payments}
        initialSort={{ id: 'date', desc: true }}
        className="cf-table--dense"
        empty={<p className="py-4 text-center text-[13px] text-sage-600">Todavía no hay pagos.</p>}
      />
    </div>
  );
}
