import { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { CHANNEL_LABELS, NOTIFICATION_STATUS_LABELS, labelOf } from '@/lib/constructora/labels';
import type { NotificationChannel, SaleNotification } from '@/types/constructora';

const CHANNELS: NotificationChannel[] = ['email', 'whatsapp'];

/**
 * «Enviar balance»: manda al comprador el balance de cuotas ya. Sin casillas marcadas usa los canales
 * del proyecto. El resultado se pinta por canal: enviado, omitido (sin dato de contacto) o fallido con su motivo.
 */
export function SendBalanceDialog({ saleId, buyer, onClose }: { saleId: string; buyer: string; onClose: () => void }) {
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [results, setResults] = useState<SaleNotification[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false); // `isPending` llega un tick tarde: un doble clic rápido no debe mandar dos balances
  const send = useConstructoraMutation((c: NotificationChannel[]) => constructoraAPI.sendBalance(saleId, c));

  const toggle = (c: NotificationChannel) => setChannels((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));

  function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    send.mutate(channels, {
      onSettled: () => { inFlight.current = false; },
      onSuccess: (rows) => setResults(rows),
      // El diálogo sigue abierto: 429 `muy_pronto` es «espera un par de minutos», no un fallo definitivo.
      onError: (err) => setError(constructoraError(err, 'No se pudo enviar el balance.')),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !send.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Enviar balance de cuotas</DialogTitle>
          <DialogDescription>A {buyer}, ahora mismo, aunque el aviso automático esté apagado.</DialogDescription>
        </DialogHeader>
        {results ? (
          <>
            <ul className="space-y-2 text-[13px]" aria-label="Resultado del envío">
              {results.map((r) => (
                <li key={r.id} className="flex items-start justify-between gap-3 border-b border-forest-900/[0.06] pb-2 last:border-b-0">
                  <span>
                    <span className="block text-forest-900">{labelOf(CHANNEL_LABELS, r.channel)}{r.to ? ` · ${r.to}` : ''}</span>
                    {r.status !== 'enviado' && r.detail && <span className="block text-[12px] text-sage-600">{r.detail}</span>}
                  </span>
                  <span className={`cf-badge ${r.status === 'enviado' ? 'cf-badge--activo' : r.status === 'fallido' ? 'cf-badge--vencido' : 'cf-badge--inactivo'}`}>
                    {labelOf(NOTIFICATION_STATUS_LABELS, r.status)}
                  </span>
                </li>
              ))}
              {results.length === 0 && <li className="text-sage-600">No hay canales para enviar.</li>}
            </ul>
            <div className="flex justify-end pt-2"><button type="button" className="cf-btn cf-btn--primary" onClick={onClose}>Listo</button></div>
          </>
        ) : (
          <>
            {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
            <fieldset className="space-y-2">
              <legend className="cf-label">Canales</legend>
              {CHANNELS.map((c) => (
                <label key={c} className="flex items-center gap-2 text-[14px] text-forest-900">
                  <input type="checkbox" checked={channels.includes(c)} onChange={() => toggle(c)} />
                  {CHANNEL_LABELS[c]}
                </label>
              ))}
              <p className="cf-hint">Sin marcar ninguno se usan los canales del proyecto.</p>
            </fieldset>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={send.isPending}>Cancelar</button>
              <button type="button" className="cf-btn cf-btn--primary" onClick={submit} disabled={send.isPending}>
                {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Enviar balance
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
