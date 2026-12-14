import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { rolesAPI, type Role } from '@/lib/api/roles';
import { mensajeDeRoles } from './errores';

interface Props {
  roles: Role[];
  /** Con valor (Duplicar) el rol de partida queda fijo. */
  baseFija?: string;
  onClose: () => void;
  onCreated: (rol: Role) => void;
}

/** «Nuevo rol» y «Duplicar»: nombre, descripción y «Partir de» (copia los permisos de otro rol). */
export default function NuevoRol({ roles, baseFija, onClose, onCreated }: Props) {
  const qc = useQueryClient();
  const [nombre, setNombre] = useState('');
  const [descripcion, setDescripcion] = useState('');
  const [baseKey, setBaseKey] = useState(baseFija ?? '');
  const [error, setError] = useState<string | null>(null);

  const base = roles.find((r) => r.key === baseKey);
  const crear = useMutation({
    mutationFn: () =>
      rolesAPI.create({ name: nombre.trim(), description: descripcion.trim(), permissions: base ? [...base.permissions] : [] }),
  });

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!nombre.trim()) {
      setError('Escribe el nombre del rol.');
      return;
    }
    setError(null);
    try {
      const nuevo = await crear.mutateAsync();
      await Promise.all([qc.invalidateQueries({ queryKey: ['roles'] }), qc.invalidateQueries({ queryKey: ['team'] })]);
      toast.success('Rol creado.');
      onCreated(nuevo);
    } catch (err) {
      toast.error(mensajeDeRoles(err, 'No se pudo crear el rol.'));
    }
  };

  return (
    <Dialog open onOpenChange={(abierto) => !abierto && !crear.isPending && onClose()}>
      <DialogContent className="max-w-[520px]">
        <form onSubmit={enviar} className="grid gap-6" noValidate>
          <DialogHeader>
            <p className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Roles y permisos</p>
            <DialogTitle className="font-display text-[22px] font-bold text-forest-900">{baseFija ? 'Duplicar rol' : 'Nuevo rol'}</DialogTitle>
            <DialogDescription className="text-[13px] text-sage-600">
              Un rol propio de tu financiera. Empieza con los permisos de otro rol y ajústalos después.
            </DialogDescription>
          </DialogHeader>
          <Field label="Nombre" required error={error}>
            <input type="text" className="cf-input" autoComplete="off" maxLength={60} value={nombre} onChange={(e) => setNombre(e.target.value)} />
          </Field>
          <Field label="Descripción">
            <input type="text" className="cf-input" autoComplete="off" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} />
          </Field>
          <Field
            label="Partir de"
            hint={base ? `Se copian los ${base.permissions.length} permisos de ${base.name}. ${base.name} no cambia.` : 'Sin partir de otro rol, el nuevo empieza sin permisos.'}
          >
            <select className="cf-select-line" value={baseKey} disabled={!!baseFija} onChange={(e) => setBaseKey(e.target.value)}>
              <option value="">Sin permisos</option>
              {roles.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.name} · {r.permissions.length} permisos
                </option>
              ))}
            </select>
          </Field>
          <div className="flex items-center justify-end gap-2">
            <button type="button" className="cf-btn cf-btn--secondary" disabled={crear.isPending} onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={crear.isPending}>
              Crear rol
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
