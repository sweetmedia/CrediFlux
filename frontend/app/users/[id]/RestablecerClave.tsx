import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PasswordRequirements, passwordChecks } from '@/components/auth/PasswordRequirements';
import { apiFieldErrors } from '@/lib/api/errors';
import { usersAPI } from '@/lib/api/users';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: number;
  nombre: string;
}

/** Fija una contraseña temporal para otro usuario; el servidor cierra sus sesiones abiertas. */
export default function RestablecerClave({ open, onOpenChange, userId, nombre }: Props) {
  const [clave, setClave] = useState('');
  const cumple = passwordChecks(clave).every((c) => c.ok);

  const enviar = useMutation({
    mutationFn: () => usersAPI.setTeamMemberPassword(userId, clave),
    onSuccess: () => {
      toast.success('Contraseña restablecida. Sus sesiones se cerraron.');
      setClave('');
      onOpenChange(false);
    },
  });

  const cerrar = (abierto: boolean) => {
    if (!abierto) {
      setClave('');
      enviar.reset();
    }
    onOpenChange(abierto);
  };

  const error = enviar.isError
    ? (() => {
        const { fields, summary } = apiFieldErrors(enviar.error, { password: 'Contraseña' });
        return fields.password ?? fields.error ?? summary ?? 'No se pudo restablecer la contraseña.';
      })()
    : null;

  return (
    <Dialog open={open} onOpenChange={cerrar}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Restablecer contraseña</DialogTitle>
          <DialogDescription>Fija una contraseña temporal para {nombre}.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (cumple && !enviar.isPending) enviar.mutate();
          }}
        >
          <p className="text-[13px] text-flame-700">Se cerrarán sus sesiones abiertas.</p>
          <div className="cf-field">
            <label className="cf-label" htmlFor="clave-nueva">Contraseña nueva</label>
            <input
              id="clave-nueva"
              type="password"
              autoComplete="new-password"
              className="cf-input"
              value={clave}
              onChange={(e) => setClave(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'clave-nueva-error' : undefined}
            />
            <PasswordRequirements password={clave} />
            {error ? (
              <p id="clave-nueva-error" role="alert" className="cf-error mt-2">
                {error}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={() => cerrar(false)} disabled={enviar.isPending}>
              Cancelar
            </button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={!cumple || enviar.isPending}>
              {enviar.isPending ? 'Restableciendo…' : 'Restablecer contraseña'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
