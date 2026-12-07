import { useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { currencySymbol, formatMoneyIn, toCents } from '@/lib/constructora/money';
import type { Commission } from '@/types/constructora';

const AMOUNT = /^\d+(\.\d{1,2})?$/;

const describe = (c: Commission) => `${c.seller_name} · venta ${c.sale_number} · ${c.customer_name}`;

/** Cambiar el monto de una comisión `pendiente` o `ganada`: monto nuevo y motivo (queda en la auditoría). */
export function CommissionAmountDialog({ commission, onClose }: { commission: Commission; onClose: () => void }) {
  const [amount, setAmount] = useState(commission.amount);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<{ amount?: string; reason?: string }>({});
  const inFlight = useRef(false);
  const save = useConstructoraMutation(() => constructoraAPI.setCommissionAmount(commission.id, { amount: amount.trim(), reason: reason.trim() }));

  const text = amount.trim();
  const amountError = !AMOUNT.test(text) || toCents(text) <= 0 ? 'El monto debe ser mayor que cero y tener como máximo 2 decimales.' : '';
  const reasonError = reason.trim() ? '' : 'Indica el motivo del cambio.';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (save.isPending || inFlight.current) return;
    setError(null);
    setFields({});
    if (amountError || reasonError) {
      setFields({ amount: amountError || undefined, reason: reasonError || undefined });
      return;
    }
    inFlight.current = true;
    try {
      await save.mutateAsync();
      toast.success('Monto de la comisión actualizado');
      onClose();
    } catch (err) {
      const server = fieldErrorsFrom(err, ['amount', 'reason'] as const);
      setFields(server);
      if (Object.keys(server).length === 0) setError(constructoraError(err, 'No se pudo cambiar el monto.'));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Cambiar el monto</DialogTitle>
          <DialogDescription>{describe(commission)}. Ahora: {formatMoneyIn(commission.amount, commission.currency)}.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <FieldRow id="ca-amount" label={`Monto nuevo (${currencySymbol(commission.currency)})`} error={fields.amount}>
            {(p) => <input {...p} inputMode="decimal" className="cf-input font-mono" value={amount} onChange={(e) => setAmount(e.target.value)} />}
          </FieldRow>
          <FieldRow id="ca-reason" label="Motivo" error={fields.reason}>
            {(p) => <textarea {...p} className="cf-input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: acuerdo con el vendedor" />}
          </FieldRow>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={save.isPending}>Cancelar</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Guardar monto
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Cancelar una comisión `pendiente` o `ganada`, con motivo. */
export function CommissionCancelDialog({ commission, onClose }: { commission: Commission; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const cancel = useConstructoraMutation(() => constructoraAPI.cancelCommission(commission.id, reason.trim()));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (cancel.isPending || inFlight.current) return;
    if (!reason.trim()) {
      setError('Indica el motivo.');
      return;
    }
    setError(null);
    inFlight.current = true;
    try {
      await cancel.mutateAsync();
      toast.success('Comisión cancelada');
      onClose();
    } catch (err) {
      setError(constructoraError(err, 'No se pudo cancelar la comisión.'));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !cancel.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Cancelar la comisión</DialogTitle>
          <DialogDescription>{describe(commission)} · {formatMoneyIn(commission.amount, commission.currency)}. Una comisión cancelada no se paga.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <FieldRow id="cc-reason" label="Motivo">
            {(p) => <textarea {...p} className="cf-input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: el vendedor renunció a la comisión" />}
          </FieldRow>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={cancel.isPending}>Volver</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={cancel.isPending}>
              {cancel.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Cancelar comisión
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
