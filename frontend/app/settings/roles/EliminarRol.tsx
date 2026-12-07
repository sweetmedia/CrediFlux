import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { rolesAPI, type Role } from '@/lib/api/roles';
import { usersAPI } from '@/lib/api/users';
import { iniciales } from '@/app/customers/format';
import { nombreDe } from '@/app/users/format';
import { mensajeDeRoles } from './errores';

interface Props {
  rol: Role;
  roles: Role[];
  onClose: () => void;
  onDeleted: () => void;
}

/** Eliminar un rol con usuarios: lista quiénes son y los pasa a otro rol antes de borrarlo. */
export default function EliminarRol({ rol, roles, onClose, onDeleted }: Props) {
  const qc = useQueryClient();
  const [destino, setDestino] = useState('');
  const usuarios = useQuery({
    queryKey: ['team', 'rol', rol.key],
    queryFn: () => usersAPI.getTeamMembers({ role: rol.key, page_size: 100 }),
  });
  const opciones = roles.filter((r) => r.key !== rol.key && r.key !== 'admin');
  const lista = usuarios.data?.results ?? [];

  const eliminar = useMutation({ mutationFn: () => rolesAPI.remove(rol.key, destino) });
  const confirmar = async () => {
    try {
      await eliminar.mutateAsync();
      await Promise.all([qc.invalidateQueries({ queryKey: ['roles'] }), qc.invalidateQueries({ queryKey: ['team'] })]);
      toast.success('Rol eliminado.');
      onDeleted();
    } catch (err) {
      toast.error(mensajeDeRoles(err, 'No se pudo eliminar el rol.'));
    }
  };

  return (
    <Dialog open onOpenChange={(abierto) => !abierto && !eliminar.isPending && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <p className="font-mono text-[10px] uppercase tracking-widest text-flame-700">Eliminar rol</p>
          <DialogTitle className="font-display text-[22px] font-bold text-forest-900">
            {rol.name} tiene {rol.user_count} {rol.user_count === 1 ? 'usuario' : 'usuarios'}
          </DialogTitle>
          <DialogDescription className="text-[13px] text-sage-600">Antes de borrarlo, pásalos a otro rol. Nadie se queda sin rol.</DialogDescription>
        </DialogHeader>
        <div>
          {usuarios.isLoading ? (
            <p className="text-[13px] text-sage-600" role="status">Cargando usuarios…</p>
          ) : usuarios.isError ? (
            <p className="text-[13px] text-sage-600">No se pudo cargar la lista de usuarios.</p>
          ) : (
            <ul className="border-t border-forest-900/[0.06]">
              {lista.map((u) => (
                <li key={u.id} className="flex items-center justify-between gap-3 border-b border-forest-900/[0.06] py-3">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="cf-avatar cf-avatar--md cf-avatar--sage">{iniciales(nombreDe(u))}</span>
                    <span className="truncate text-[13px] text-forest-900">{nombreDe(u)}</span>
                  </span>
                  <span className="cf-mono truncate text-[11px] text-sage-500">{u.email}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Field label="Pasarlos a">
          <select className="cf-select-line" value={destino} onChange={(e) => setDestino(e.target.value)}>
            <option value="">Elige un rol</option>
            {opciones.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex items-center justify-end gap-2">
          <button type="button" className="cf-btn cf-btn--secondary" disabled={eliminar.isPending} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="cf-btn cf-btn--destructive" disabled={!destino || eliminar.isPending} onClick={() => void confirmar()}>
            Reasignar y eliminar
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
