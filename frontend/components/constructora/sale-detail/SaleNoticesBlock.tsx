import { toast } from 'sonner';
import { useConstructoraMutation, useSaleNotifications } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { daysBetween, formatDayMonth, formatShortDate, localIsoDate } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import { CHANNEL_LABELS, NOTIFICATION_KIND_LABELS, NOTIFICATION_STATUS_LABELS, labelOf } from '@/lib/constructora/labels';
import Link from '@/lib/navigation/link';
import type { SaleDetail, SaleNotification } from '@/types/constructora';

const MAX_SHOWN = 8;

function reminderText(sale: SaleDetail): string | null {
  const next = sale.next_reminder;
  if (!next) return null;
  const due = sale.items.find((i) => i.id === next.item)?.due_date;
  const days = due ? daysBetween(next.date, due) : null;
  const when = days === null ? 'Recordatorio' : `Recordatorio ${days} ${days === 1 ? 'día' : 'días'} antes`;
  return `${when} — ${next.item_label ?? 'próxima cuota'} · se envía el ${formatDayMonth(next.date)}`;
}

function NoticeRow({ n }: { n: SaleNotification }) {
  const what = n.kind === 'recordatorio' && n.item_label
    ? `${labelOf(NOTIFICATION_KIND_LABELS, n.kind)} · ${n.item_label}`
    : n.kind === 'pago' && n.payment_number
      ? `${labelOf(NOTIFICATION_KIND_LABELS, n.kind)} · ${n.payment_number}`
      : labelOf(NOTIFICATION_KIND_LABELS, n.kind);
  const tone = n.status === 'enviado' ? 'activo' : n.status === 'fallido' ? 'vencido' : 'inactivo';
  return (
    <li className="flex items-start justify-between gap-3">
      <span className="flex-1">
        <span className="block text-forest-900">{what}</span>
        <span className="block text-[12px] text-sage-600">
          {labelOf(CHANNEL_LABELS, n.channel)}{n.to ? ` · ${n.to}` : ''} · {formatShortDate(localIsoDate(Date.parse(n.created_at)))}
        </span>
        {n.status !== 'enviado' && n.detail && <span className="block text-[12px] text-flame-700">{n.detail}</span>}
      </span>
      <span className={`cf-badge cf-badge--${tone}`}>{labelOf(NOTIFICATION_STATUS_LABELS, n.status)}</span>
    </li>
  );
}

/** «Avisos» al comprador: interruptor del aviso automático, próximo recordatorio y lista de envíos. */
export function SaleNoticesBlock({ sale, canEdit, canSettings }: { sale: SaleDetail; canEdit: boolean; canSettings: boolean }) {
  const notices = useSaleNotifications(sale.id);
  const toggle = useConstructoraMutation((enabled: boolean) => constructoraAPI.setNotifyBuyer(sale.id, enabled));
  const reminder = reminderText(sale);
  const rows = notices.data ?? [];

  return (
    <section className="cf-card" style={{ padding: 22 }} aria-labelledby="av-t">
      <h2 id="av-t" className="font-mono text-[10px] uppercase tracking-widest text-forest-900">Avisos a {sale.customer_name}</h2>
      <ul className="mt-3 space-y-3 text-[13px]">
        <li className="flex items-start gap-3">
          {/* El interruptor va a la izquierda: a la derecha quedaba debajo del botón flotante del asistente (1440 × 900, al cargar). */}
          <label className="cf-toggle">
            <input
              type="checkbox"
              aria-label="Aviso automático de pagos"
              checked={sale.notify_buyer}
              disabled={!canEdit || toggle.isPending}
              onChange={(e) => toggle.mutate(e.target.checked, { onError: (err) => toast.error(constructoraError(err, 'No se pudo cambiar el aviso.')) })}
            />
            <span className="cf-toggle__track" />
          </label>
          <span className="flex-1 text-forest-900">Aviso automático de cada pago<span className="block text-[12px] text-sage-600">{sale.notify_buyer ? 'encendido' : 'apagado'} para esta venta</span></span>
        </li>
        <li className="text-forest-900">
          {reminder ?? (
            <>
              Recordatorio apagado
              {canSettings && <> · <Link href="/settings/constructora" className="underline decoration-forest-900/25 underline-offset-4">Configuración</Link></>}
            </>
          )}
        </li>
      </ul>
      {notices.error ? (
        <p className="mt-4 text-[13px] text-flame-700" role="alert">{constructoraError(notices.error, 'No se pudieron cargar los avisos.')}</p>
      ) : rows.length > 0 ? (
        <ul className="mt-4 space-y-3 border-t border-forest-900/[0.06] pt-4 text-[13px]" aria-label="Avisos enviados">
          {rows.slice(0, MAX_SHOWN).map((n) => <NoticeRow key={n.id} n={n} />)}
          {rows.length > MAX_SHOWN && <li className="text-[12px] text-sage-600">y {rows.length - MAX_SHOWN} más antiguos</li>}
        </ul>
      ) : (
        !notices.isLoading && <p className="mt-4 border-t border-forest-900/[0.06] pt-4 text-[13px] text-sage-600">Todavía no se ha enviado ningún aviso.</p>
      )}
    </section>
  );
}
