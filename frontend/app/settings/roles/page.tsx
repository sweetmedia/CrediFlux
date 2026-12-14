import { useMemo, useState } from 'react';
import { ChevronDown, Plus } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useSearchParams } from '@/lib/navigation';
import { PageHeader } from '@/components/cf/PageHeader';
import { ErrorState } from '@/components/ui/error-state';
import { Field } from '@/components/ui/field';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { MChip, MChips } from '@/components/mobile';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { useCan, usePermissionCatalog, type PermissionCatalogGroup } from '@/lib/permissions';
import { useAuth } from '@/lib/contexts/AuthContext';
import { rolesAPI, type Role } from '@/lib/api/roles';
import NuevoRol from './NuevoRol';
import EliminarRol from './EliminarRol';
import { mensajeDeRoles } from './errores';

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** Códigos que están en un conjunto y no en el otro. */
function diferentes(a: Iterable<string>, b: Iterable<string>): Set<string> {
  const A = new Set(a);
  const B = new Set(b);
  return new Set([...A, ...B].filter((c) => A.has(c) !== B.has(c)));
}

function Pill({ rol }: { rol: Role }) {
  return <span className={rol.is_system ? 'cf-pill cf-pill--system' : 'cf-pill cf-pill--promise'}>{rol.is_system ? 'Sistema' : 'Propio'}</span>;
}

function TarjetaRol({ rol, activo, onClick }: { rol: Role; activo: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={activo ? 'true' : undefined}
      className={`flex w-full items-center gap-3 rounded border px-3 py-2.5 text-left transition-colors ${
        activo ? 'border-forest-900/30 bg-forest-900/[0.04]' : 'border-transparent hover:bg-forest-900/[0.03]'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 font-display text-[13px] font-medium text-forest-900">
          <span className="truncate">{rol.name}</span>
          {rol.is_system && rol.is_modified ? (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sun-500" role="img" aria-label="Modificado" title="Distinto al de fábrica" />
          ) : null}
        </span>
        <span className="mt-0.5 block font-mono text-[10px] uppercase tracking-widest text-sage-500">
          {plural(rol.user_count, 'usuario', 'usuarios')}
          {rol.is_system ? ' · sistema' : ''}
        </span>
      </span>
    </button>
  );
}

function Modulo({
  grupo,
  actuales,
  referencia,
  editable,
  onToggle,
}: {
  grupo: PermissionCatalogGroup;
  actuales: Set<string>;
  referencia: Set<string>;
  editable: boolean;
  onToggle: (code: string) => void;
}) {
  const [abierto, setAbierto] = useState(true);
  const tiene = grupo.permissions.filter((p) => actuales.has(p.code)).length;
  const total = grupo.permissions.length;
  return (
    <section className="border-b border-forest-900/[0.06] px-5 last:border-b-0">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 py-3.5 text-left"
        aria-expanded={abierto}
        onClick={() => setAbierto(!abierto)}
      >
        <span className="font-display text-[13px] font-semibold text-forest-900">{grupo.label}</span>
        <span className="flex items-center gap-2">
          <span className={`cf-mono text-[11px] ${tiene === total ? 'text-forest-700' : tiene ? 'text-flame-700' : 'text-sage-500'}`}>
            {tiene}/{total}
          </span>
          <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 text-sage-500 transition-transform ${abierto ? '' : '-rotate-90'}`} />
        </span>
      </button>
      {abierto ? (
        <ul>
          {grupo.permissions.map((p) => {
            const distinto = actuales.has(p.code) !== referencia.has(p.code);
            return (
              <li key={p.code} className="flex items-center justify-between gap-4 border-t border-forest-900/[0.04] py-2.5 pl-4">
                <span className="relative min-w-0">
                  {distinto ? <span className="absolute -left-3.5 top-1.5 h-1.5 w-1.5 rounded-full bg-sun-500" data-testid="perm-distinto" aria-hidden="true" /> : null}
                  <span className="text-[13px] text-forest-900">{p.label}</span>
                  <span className="cf-mono ml-2 text-[10px] text-sage-500">{p.code}</span>
                </span>
                <label className="cf-toggle">
                  <input
                    type="checkbox"
                    aria-label={`${grupo.label}: ${p.label}`}
                    checked={actuales.has(p.code)}
                    disabled={!editable}
                    onChange={() => onToggle(p.code)}
                  />
                  <span className="cf-toggle__track" aria-hidden="true" />
                </label>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

export default function RolesPage() {
  const qc = useQueryClient();
  const can = useCan();
  const movil = useIsMobile();
  const params = useSearchParams();
  const [askConfirm, confirmDialog] = useConfirm();
  const puedeGestionar = can('team.assign_roles');
  const { user: yo } = useAuth();

  const roles = useQuery({ queryKey: ['roles'], queryFn: () => rolesAPI.list() });
  const catalogo = usePermissionCatalog();

  const [elegido, setElegido] = useState<string | null>(() => params.get('rol'));
  const [borrador, setBorrador] = useState<{ key: string; permisos: Set<string> } | null>(null);
  const [nuevo, setNuevo] = useState<{ base?: string } | null>(null);
  const [renombrando, setRenombrando] = useState(false);
  const [eliminando, setEliminando] = useState(false);

  const lista = roles.data ?? [];
  const rol = lista.find((r) => r.key === elegido) ?? lista[0];
  const propios = lista.filter((r) => !r.is_system);
  const sistema = lista.filter((r) => r.is_system);

  const esAdmin = rol?.key === 'admin';
  // Como el backend (ROL_PROPIO): quien no es dueño ni superusuario no edita, restablece,
  // renombra ni borra el rol que tiene (sería escalarse a sí mismo).
  const esPropio = !!rol && !!yo && !yo.is_tenant_owner && !yo.is_superuser && yo.role === rol.key;
  const puedeTocar = puedeGestionar && !esPropio;
  const editable = puedeTocar && !!rol && !esAdmin;
  const guardados = useMemo(() => new Set(rol?.permissions ?? []), [rol]);
  const actuales = borrador && rol && borrador.key === rol.key ? borrador.permisos : guardados;
  const cambios = diferentes(actuales, guardados).size;
  const referencia = useMemo(() => (rol?.default_permissions ? new Set(rol.default_permissions) : guardados), [rol, guardados]);
  const distintosDeFabrica = rol?.is_system && rol.default_permissions ? diferentes(guardados, rol.default_permissions).size : 0;

  const refrescar = () => Promise.all([qc.invalidateQueries({ queryKey: ['roles'] }), qc.invalidateQueries({ queryKey: ['team'] })]);

  const seleccionar = (key: string) => {
    setElegido(key);
    setBorrador(null);
  };

  const alternar = (code: string) => {
    if (!rol || !editable) return;
    const siguiente = new Set(actuales);
    if (siguiente.has(code)) siguiente.delete(code);
    else siguiente.add(code);
    setBorrador({ key: rol.key, permisos: siguiente });
  };

  const guardar = useMutation({
    mutationFn: (data: { key: string; permissions?: string[]; name?: string; description?: string }) => {
      const { key, ...resto } = data;
      return rolesAPI.update(key, resto);
    },
  });

  const guardarPermisos = async () => {
    if (!rol) return;
    try {
      await guardar.mutateAsync({ key: rol.key, permissions: [...actuales].sort() });
      await refrescar();
      setBorrador(null);
      toast.success('Permisos guardados.');
    } catch (err) {
      toast.error(mensajeDeRoles(err, 'No se pudieron guardar los permisos.'));
    }
  };

  const restablecer = async () => {
    if (!rol) return;
    const ok = await askConfirm({
      title: `¿Restablecer ${rol.name}?`,
      description: `${plural(distintosDeFabrica, 'permiso vuelve', 'permisos vuelven')} al de fábrica. Los usuarios con este rol lo notan en su siguiente solicitud.`,
      confirmLabel: 'Restablecer',
    });
    if (!ok) return;
    try {
      await rolesAPI.reset(rol.key);
      await refrescar();
      setBorrador(null);
      toast.success('Permisos de fábrica restablecidos.');
    } catch (err) {
      toast.error(mensajeDeRoles(err, 'No se pudo restablecer el rol.'));
    }
  };

  const eliminar = async () => {
    if (!rol) return;
    if (rol.user_count > 0) {
      setEliminando(true);
      return;
    }
    const ok = await askConfirm({
      title: `¿Eliminar ${rol.name}?`,
      description: 'El rol se borra y no se puede deshacer.',
      confirmLabel: 'Eliminar rol',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await rolesAPI.remove(rol.key);
      await refrescar();
      setElegido(null);
      toast.success('Rol eliminado.');
    } catch (err) {
      toast.error(mensajeDeRoles(err, 'No se pudo eliminar el rol.'));
    }
  };

  const encabezado = (
    <PageHeader
      eyebrow="Administración"
      title="Roles y permisos"
      subtitle="Qué puede hacer cada rol del equipo."
      actions={
        puedeGestionar ? (
          <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setNuevo({})}>
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            Nuevo rol
          </button>
        ) : null
      }
    />
  );

  if (roles.isError) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          {encabezado}
          <ErrorState message={mensajeDeRoles(roles.error, 'No se pudieron cargar los roles.')} onRetry={() => void roles.refetch()} />
        </div>
      </main>
    );
  }

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        {encabezado}

        {roles.isLoading || !rol ? (
          <p className="mt-8 text-[13px] text-sage-600" role="status">Cargando roles…</p>
        ) : (
          <div className="mt-6 grid gap-6 md:grid-cols-[300px_minmax(0,1fr)] md:gap-8">
            {movil ? (
              <MChips label="Roles">
                {lista.map((r) => (
                  <MChip key={r.key} activo={r.key === rol.key} contador={r.user_count} onClick={() => seleccionar(r.key)}>
                    {r.name}
                  </MChip>
                ))}
              </MChips>
            ) : (
              <nav aria-label="Roles" className="min-w-0">
                <h2 className="mb-3 font-display text-[15px] font-bold text-forest-900">Roles</h2>
                <div className="space-y-1">
                  {sistema.map((r) => (
                    <TarjetaRol key={r.key} rol={r} activo={r.key === rol.key} onClick={() => seleccionar(r.key)} />
                  ))}
                </div>
                {propios.length ? (
                  <>
                    <h3 className="mb-2 mt-5 font-mono text-[10px] uppercase tracking-widest text-sage-500">Roles propios</h3>
                    <div className="space-y-1">
                      {propios.map((r) => (
                        <TarjetaRol key={r.key} rol={r} activo={r.key === rol.key} onClick={() => seleccionar(r.key)} />
                      ))}
                    </div>
                  </>
                ) : null}
              </nav>
            )}

            <div className="min-w-0 pb-4">
              <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-3">
                    <h2 className="font-display text-[20px] font-bold text-forest-900">{rol.name}</h2>
                    <Pill rol={rol} />
                  </div>
                  {rol.description ? <p className="mt-1 text-[13px] text-sage-600">{rol.description}</p> : null}
                </div>
                {puedeGestionar ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {!rol.is_system && !esPropio ? (
                      <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setRenombrando(true)}>
                        Renombrar
                      </button>
                    ) : null}
                    <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setNuevo({ base: rol.key })}>
                      Duplicar
                    </button>
                    {!rol.is_system && !esPropio ? (
                      <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm text-flame-700" onClick={() => void eliminar()}>
                        Eliminar
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {esAdmin ? (
                <p className="mb-4 border-l-2 border-sun-500 bg-sun-500/10 px-3.5 py-2.5 text-[12px] text-forest-900" role="note">
                  Este rol tiene todos los permisos y no se puede modificar.
                </p>
              ) : null}
              {esPropio && !esAdmin ? (
                <p className="mb-4 border-l-2 border-sun-500 bg-sun-500/10 px-3.5 py-2.5 text-[12px] text-forest-900" role="note">
                  No puedes editar tu propio rol.
                </p>
              ) : null}
              {rol.is_system && !esAdmin && distintosDeFabrica > 0 ? (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-l-2 border-sun-500 bg-sun-500/10 px-3.5 py-2.5 text-[12px] text-forest-900">
                  <span>
                    Rol del sistema modificado: {distintosDeFabrica === 1 ? '1 permiso distinto al' : `${distintosDeFabrica} permisos distintos a los`} de fábrica.
                  </span>
                  {puedeTocar ? (
                    <button type="button" className="text-[12px] font-medium underline underline-offset-4" onClick={() => void restablecer()}>
                      Restablecer permisos de fábrica
                    </button>
                  ) : null}
                </div>
              ) : null}

              {catalogo.data ? (
                <div className="rounded border border-forest-900/10 bg-surface">
                  {catalogo.data.map((g) => (
                    <Modulo key={g.key} grupo={g} actuales={actuales} referencia={referencia} editable={editable} onToggle={alternar} />
                  ))}
                </div>
              ) : (
                <p className="text-[13px] text-sage-600">{catalogo.isError ? 'No se pudo cargar el catálogo de permisos.' : 'Cargando permisos…'}</p>
              )}
            </div>
          </div>
        )}

        {editable && cambios > 0 && rol ? (
          <div className="cf-save-bar cf-edit-savebar" role="region" aria-label="Cambios sin guardar">
            <span className="cf-save-bar__status">
              <span className="h-2 w-2 shrink-0 rounded-full bg-sun-500" aria-hidden="true" />
              <span className="truncate">
                {plural(cambios, 'cambio sin guardar', 'cambios sin guardar')} en {rol.name}
              </span>
            </span>
            <span className="cf-save-bar__actions">
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={guardar.isPending} onClick={() => setBorrador(null)}>
                Descartar
              </button>
              <button type="button" className="cf-btn cf-btn--sun cf-btn--sm" disabled={guardar.isPending} onClick={() => void guardarPermisos()}>
                Guardar cambios
              </button>
            </span>
          </div>
        ) : null}
      </div>

      {nuevo ? (
        <NuevoRol
          roles={lista}
          baseFija={nuevo.base}
          onClose={() => setNuevo(null)}
          onCreated={(creado) => {
            setNuevo(null);
            seleccionar(creado.key);
          }}
        />
      ) : null}
      {renombrando && rol ? (
        <Renombrar
          rol={rol}
          onClose={() => setRenombrando(false)}
          onSave={async (name, description) => {
            await guardar.mutateAsync({ key: rol.key, name, description });
            await refrescar();
            toast.success('Rol actualizado.');
            setRenombrando(false);
          }}
        />
      ) : null}
      {eliminando && rol ? (
        <EliminarRol
          rol={rol}
          roles={lista}
          onClose={() => setEliminando(false)}
          onDeleted={() => {
            setEliminando(false);
            setElegido(null);
          }}
        />
      ) : null}
      {confirmDialog}
    </main>
  );
}

function Renombrar({ rol, onClose, onSave }: { rol: Role; onClose: () => void; onSave: (name: string, description: string) => Promise<void> }) {
  const [nombre, setNombre] = useState(rol.name);
  const [descripcion, setDescripcion] = useState(rol.description);
  const [error, setError] = useState<string | null>(null);
  const [pendiente, setPendiente] = useState(false);

  const enviar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nombre.trim()) {
      setError('Escribe el nombre del rol.');
      return;
    }
    setPendiente(true);
    try {
      await onSave(nombre.trim(), descripcion.trim());
    } catch (err) {
      toast.error(mensajeDeRoles(err, 'No se pudo actualizar el rol.'));
      setPendiente(false);
    }
  };

  return (
    <Dialog open onOpenChange={(abierto) => !abierto && !pendiente && onClose()}>
      <DialogContent className="max-w-[480px]">
        <form onSubmit={enviar} className="grid gap-6" noValidate>
          <DialogHeader>
            <DialogTitle className="font-display text-[22px] font-bold text-forest-900">Renombrar rol</DialogTitle>
            <DialogDescription className="text-[13px] text-sage-600">El nombre y la descripción cambian; la clave y los usuarios siguen igual.</DialogDescription>
          </DialogHeader>
          <Field label="Nombre" required error={error}>
            <input type="text" className="cf-input" autoComplete="off" maxLength={60} value={nombre} onChange={(e) => setNombre(e.target.value)} />
          </Field>
          <Field label="Descripción">
            <input type="text" className="cf-input" autoComplete="off" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} />
          </Field>
          <div className="flex items-center justify-end gap-2">
            <button type="button" className="cf-btn cf-btn--secondary" disabled={pendiente} onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={pendiente}>
              Guardar
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
