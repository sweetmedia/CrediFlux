import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { SettingsSection } from '@/components/constructora/settings/SettingsParts';
import { useConstructoraMutation, useSellers } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError, forbiddenMessage } from '@/lib/constructora/errors';
import { SELLER_KIND_LABELS } from '@/lib/constructora/labels';
import type { Seller, SellerKind } from '@/types/constructora';

const FIELDS = ['kind', 'notes'] as const;

function SellerDialog({ seller, onClose }: { seller: Seller; onClose: () => void }) {
  const [kind, setKind] = useState<SellerKind>(seller.kind);
  const [notes, setNotes] = useState(seller.notes);
  const [errors, setErrors] = useState<Partial<Record<(typeof FIELDS)[number], string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const busy = useRef(false);
  const save = useConstructoraMutation((body: { kind: SellerKind; notes: string }) => constructoraAPI.putSeller(seller.id, body));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setErrors({});
    setGeneral(null);
    save.mutate({ kind, notes: notes.trim() }, {
      onSuccess: () => { toast.success('Vendedor actualizado'); onClose(); },
      onError: (err) => {
        const byField = fieldErrorsFrom(err, FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar el vendedor.'));
      },
      onSettled: () => { busy.current = false; },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{seller.name}</DialogTitle>
          <DialogDescription>Un vendedor externo cobra su comisión aparte de la oficina. Sin ficha, es de la oficina.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-5">
          {general && <Alert variant="destructive" role="alert"><AlertDescription>{general}</AlertDescription></Alert>}
          <FieldRow id="seller-kind" label="Tipo" error={errors.kind}>
            {(p) => (
              <select {...p} className="cf-select-line" value={kind} onChange={(e) => setKind(e.target.value as SellerKind)}>
                <option value="oficina">De la oficina</option>
                <option value="externo">Externo</option>
              </select>
            )}
          </FieldRow>
          <FieldRow id="seller-notes" label="Notas" error={errors.notes} hint="Opcional, hasta 255 caracteres.">
            {(p) => <input {...p} maxLength={255} className="cf-input" value={notes} onChange={(e) => setNotes(e.target.value)} />}
          </FieldRow>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={save.isPending}>Cancelar</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Guardar
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Vendedores del equipo con su tipo (de la oficina o externo) y notas. Sólo se cambia el tipo y las notas. */
export function SellersSection() {
  const sellersQ = useSellers();
  const [editing, setEditing] = useState<Seller | null>(null);

  const columns = useMemo<ColumnDef<Seller, unknown>[]>(() => [
    {
      id: 'name', header: 'Vendedor', accessorFn: (s) => s.name,
      cell: ({ row: { original: s } }) => (
        <div>
          <span className="block font-medium text-forest-900">{s.name}</span>
          {!s.is_active && <span className="cf-table__sub">inactivo, con ventas</span>}
        </div>
      ),
      meta: { type: 'text' },
    },
    {
      id: 'kind', header: 'Tipo', accessorFn: (s) => SELLER_KIND_LABELS[s.kind],
      cell: ({ row: { original: s } }) => <span>{SELLER_KIND_LABELS[s.kind]}{!s.has_profile && <span className="cf-table__sub">sin ficha</span>}</span>,
      meta: { type: 'text' },
    },
    { id: 'active_sales', header: 'Ventas vigentes', accessorFn: (s) => s.active_sales, cell: ({ row }) => <span className="cf-mono">{row.original.active_sales}</span>, meta: { type: 'num' } },
    { id: 'notes', header: 'Notas', accessorFn: (s) => s.notes, cell: ({ row }) => <span>{row.original.notes}</span>, meta: { type: 'text' } },
    {
      id: 'actions', header: '', meta: { sortable: false },
      cell: ({ row: { original: s } }) => (
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Editar ${s.name}`} onClick={() => setEditing(s)}>Editar</button>
      ),
    },
  ], []);

  return (
    <SettingsSection
      id="cs-vendedores" eyebrow="07 · Comisiones" title="Vendedores"
      description="Dice si cada vendedor es de la oficina o externo; el reporte de comisiones los separa."
    >
      {sellersQ.error ? (
        <p className="cf-error" role="alert">{forbiddenMessage(sellersQ.error, 'constructora.sales.view', 'los vendedores') ?? 'No se pudo cargar la lista de vendedores.'}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <DataTable columns={columns} data={sellersQ.data ?? []} initialSort={{ id: 'name', desc: false }} empty={<span className="text-sage-600">{sellersQ.isLoading ? 'Cargando…' : 'No hay vendedores.'}</span>} />
        </div>
      )}
      {editing && <SellerDialog key={editing.id} seller={editing} onClose={() => setEditing(null)} />}
    </SettingsSection>
  );
}
