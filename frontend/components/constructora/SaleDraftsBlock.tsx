import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useConstructoraMutation, useSaleDrafts } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { timeAgo } from '@/lib/constructora/dates';
import { constructoraError } from '@/lib/constructora/errors';
import Link from '@/lib/navigation/link';
import type { SaleDraft } from '@/types/constructora';

/** «Borradores» del usuario: ventas a medio armar del asistente. Cada quien ve sólo los suyos. */
export function SaleDraftsBlock({ now }: { now: number }) {
  const draftsQ = useSaleDrafts();
  const [deleting, setDeleting] = useState<SaleDraft | null>(null);
  const remove = useConstructoraMutation((id: string) => constructoraAPI.deleteSaleDraft(id));
  const drafts = draftsQ.data ?? [];
  if (drafts.length === 0) return null;

  return (
    <section className="mt-10" aria-labelledby="bd-t">
      <h2 id="bd-t" className="cf-sec__title mb-3" style={{ fontSize: 18 }}>Borradores</h2>
      <ul className="rounded border border-forest-900/10 bg-white">
        {drafts.map((d) => (
          <li key={d.id} className="flex items-center gap-4 border-b border-forest-900/[0.06] px-4 py-3 last:border-b-0">
            <span className="flex-1">
              <span className="block font-medium text-forest-900">{d.label || 'Venta sin cliente'}</span>
              <span className="cf-table__sub">actualizado {timeAgo(d.updated_at, now)}</span>
            </span>
            <Link href={`/constructora/sales/new?draft=${encodeURIComponent(d.id)}`} className="cf-btn cf-btn--secondary cf-btn--sm">Continuar</Link>
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setDeleting(d)}>Borrar</button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="¿Borrar este borrador?"
        description={`Se pierde «${deleting?.label ?? ''}». La venta no se crea ni se toca la unidad.`}
        confirmLabel="Borrar borrador"
        variant="destructive"
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
            toast.success('Borrador borrado');
            setDeleting(null);
          } catch (err) {
            toast.error(constructoraError(err, 'No se pudo borrar el borrador.'));
            return false;
          }
        }}
      />
    </section>
  );
}
