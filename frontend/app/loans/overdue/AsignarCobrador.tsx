import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorState } from '@/components/ui/error-state';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { apiFieldErrors } from '@/lib/api/errors';
import { loansAPI } from '@/lib/api/loans';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loanIds: string[];
  /** Tras guardar: la pantalla limpia la selección. */
  onDone: () => void;
}

/** Asigna (o quita) el cobrador de los préstamos elegidos; todo o nada en el servidor. */
export default function AsignarCobrador({ open, onOpenChange, loanIds, onDone }: Props) {
  const qc = useQueryClient();
  const [elegido, setElegido] = useState('');
  const [askConfirm, confirmDialog] = useConfirm();
  const cobradores = useQuery({ queryKey: ['collectors'], queryFn: () => loansAPI.getCollectors(), enabled: open });

  const guardar = useMutation({
    mutationFn: (collectorId: number | null) => loansAPI.assignCollector(loanIds, collectorId),
    onSuccess: async (_res, collectorId) => {
      const n = loanIds.length;
      const prestamos = n === 1 ? '1 préstamo' : `${n} préstamos`;
      toast.success(collectorId === null ? `Cobrador quitado de ${prestamos}.` : `Cobrador asignado a ${prestamos}.`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['overdue-board'] }),
        qc.invalidateQueries({ queryKey: ['collectors'] }),
        // La lista de préstamos (?collector=) y el detalle del préstamo también muestran el cobrador.
        qc.invalidateQueries({ queryKey: ['loans'] }),
      ]);
      setElegido('');
      onOpenChange(false);
      onDone();
    },
  });

  const quitar = async () => {
    const n = loanIds.length;
    const ok = await askConfirm({
      title: n === 1 ? '¿Quitar el cobrador de 1 préstamo?' : `¿Quitar el cobrador de ${n} préstamos?`,
      description: 'Quedarán sin cobrador asignado hasta que les asignes otro.',
      confirmLabel: 'Quitar cobrador',
      variant: 'destructive',
    });
    if (ok) guardar.mutate(null);
  };

  const cerrar = (abierto: boolean) => {
    if (!abierto) {
      setElegido('');
      guardar.reset();
    }
    onOpenChange(abierto);
  };

  return (
    <Dialog open={open} onOpenChange={cerrar}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Asignar cobrador</DialogTitle>
          <DialogDescription>
            {loanIds.length === 1 ? '1 préstamo seleccionado.' : `${loanIds.length} préstamos seleccionados.`}
          </DialogDescription>
        </DialogHeader>
        <div className="cf-overdue-dialog">
          <div className="cf-field">
            <label className="cf-label" htmlFor="asignar-cobrador">Cobrador</label>
            <select
              id="asignar-cobrador"
              className="cf-select"
              value={elegido}
              onChange={(e) => setElegido(e.target.value)}
              disabled={cobradores.isLoading}
            >
              <option value="">{cobradores.isLoading ? 'Cargando…' : 'Elija un cobrador'}</option>
              {(cobradores.data ?? []).map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.nombre} ({c.prestamos_asignados})
                </option>
              ))}
            </select>
          </div>
          {cobradores.isError ? <ErrorState message="No se pudo cargar la lista de cobradores." onRetry={() => void cobradores.refetch()} /> : null}
          {guardar.isError ? (
            <ErrorState message={apiFieldErrors(guardar.error, {}).summary ?? 'No se pudo asignar el cobrador.'} />
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="cf-btn cf-btn--ghost" disabled={guardar.isPending} onClick={() => void quitar()}>
              Quitar cobrador
            </button>
            <div className="flex gap-2">
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => cerrar(false)}>
                Cancelar
              </button>
              <button
                type="button"
                className="cf-btn cf-btn--primary"
                disabled={!elegido || guardar.isPending}
                onClick={() => guardar.mutate(Number(elegido))}
              >
                Asignar
              </button>
            </div>
          </div>
        </div>
        {confirmDialog}
      </DialogContent>
    </Dialog>
  );
}
