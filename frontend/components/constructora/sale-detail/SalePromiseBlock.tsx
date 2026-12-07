import { useRef, useState, type FormEvent } from 'react';
import { PdfButtons } from '@/components/constructora/PdfButtons';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { formatShortDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import type { SaleDetail } from '@/types/constructora';

/**
 * Promesa de compraventa: se genera en PDF y se anota la fecha en que el comprador la firmó (no futura ni
 * anterior a la separación; el servidor repite las dos reglas). No existe en una venta cancelada.
 */
export function SalePromiseBlock({ sale, canEdit, today }: { sale: SaleDetail; canEdit: boolean; today: string }) {
  const [marking, setMarking] = useState(false);
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const save = useConstructoraMutation((value: string | null) => constructoraAPI.setPromiseSigned(sale.id, value));

  if (sale.status === 'cancelada') return null;

  function apply(value: string | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    save.mutate(value, {
      onSettled: () => { inFlight.current = false; },
      onSuccess: () => setMarking(false),
      onError: (err) => setError(constructoraError(err, 'No se pudo guardar la fecha de la promesa.')),
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!date) return setError('Indica la fecha de firma.');
    if (date > today) return setError('La fecha de firma no puede ser futura.');
    if (date < sale.reservation_date) return setError(`La promesa no puede firmarse antes de la separación (${formatShortDate(sale.reservation_date)}).`);
    apply(date);
  }

  return (
    <section className="cf-card" style={{ padding: 22 }} aria-labelledby="pr-t">
      <h2 id="pr-t" className="font-mono text-[10px] uppercase tracking-widest text-forest-900">Promesa de compraventa</h2>
      <div className="mt-3">
        <PdfButtons items={[{ label: 'Generar promesa', path: constructoraAPI.promisePdfUrl(sale.id) }]} />
      </div>
      <div className="mt-4 text-[13px]">
        {sale.promise_signed_on ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-forest-900">firmada el {formatShortDate(sale.promise_signed_on)}</span>
            {canEdit && <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={save.isPending} onClick={() => apply(null)}>Quitar fecha</button>}
          </div>
        ) : canEdit ? (
          marking ? (
            <form onSubmit={submit} noValidate className="space-y-2">
              <label className="cf-label" htmlFor="promise-date">Fecha de firma</label>
              <input id="promise-date" type="date" className="cf-input cf-input--mono" value={date} min={sale.reservation_date} max={today} onChange={(e) => setDate(e.target.value)} />
              <div className="flex gap-2">
                <button type="submit" className="cf-btn cf-btn--primary cf-btn--sm" disabled={save.isPending}>Guardar fecha</button>
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={save.isPending} onClick={() => { setMarking(false); setError(null); }}>Cancelar</button>
              </div>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <span className="text-sage-600">sin firmar</span>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setMarking(true)}>Marcar firmada</button>
            </div>
          )
        ) : (
          <span className="text-sage-600">sin firmar</span>
        )}
        {error && <p className="cf-error mt-2" role="alert">{error}</p>}
      </div>
    </section>
  );
}
