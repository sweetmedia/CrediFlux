import { useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { DataTable } from '@/components/ui/data-table';
import { ErrorState } from '@/components/ui/error-state';
import { Field } from '@/components/ui/field';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan, usePermissionCatalog } from '@/lib/permissions';
import { apiFieldErrors } from '@/lib/api/errors';
import { usersAPI, type UpdateUserData, type User } from '@/lib/api/users';
import { rolesAPI } from '@/lib/api/roles';
import { auditAPI, type AuditLog } from '@/lib/api/audit';
import { loansAPI } from '@/lib/api/loans';
import { fechaCelda, iniciales } from '@/app/customers/format';
import { haceTiempo, nombreDe } from '../format';
import { resumenModulos, type FilaModulo } from '../permisos';
import RestablecerClave from './RestablecerClave';

type Tab = 'perfil' | 'rol' | 'actividad';

const LABELS: Record<string, string> = {
  first_name: 'Nombre',
  last_name: 'Apellido',
  phone: 'Teléfono',
  job_title: 'Cargo',
  department: 'Departamento',
  role: 'Rol',
};

const CAMPOS = ['first_name', 'last_name', 'phone', 'job_title', 'department'] as const;
type Campo = (typeof CAMPOS)[number];
type Perfil = Record<Campo, string>;

const aPerfil = (u: User): Perfil => ({
  first_name: u.first_name ?? '',
  last_name: u.last_name ?? '',
  phone: u.phone ?? '',
  job_title: u.job_title ?? '',
  department: u.department ?? '',
});

/** Campos de la bitácora que no dicen nada al leerla. */
const RUIDO = new Set(['password', 'updated_at', 'last_login_at', 'last_login']);

function hora(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' });
}

function CambiosDe({ log, nombreRol }: { log: AuditLog; nombreRol: (key: string) => string }) {
  const filas = Object.entries(log.changes ?? {}).filter(([campo]) => !RUIDO.has(campo));
  if (!filas.length) return null;
  const valor = (campo: string, v: string | null) => (v === null || v === '' ? '—' : campo === 'role' ? nombreRol(v) : v);
  return (
    <ul className="mt-1 space-y-0.5 text-[12px] text-sage-600">
      {filas.map(([campo, c]) => (
        <li key={campo}>
          {LABELS[campo] ?? campo}: {valor(campo, c.old)} → {valor(campo, c.new)}
        </li>
      ))}
    </ul>
  );
}

/** El backend responde `{error: «…»}` en 403/404: ese texto va tal cual, sin el «Dato:» del resumen. */
function mensajeDe(err: unknown, fallback: string): string {
  const { fields, summary } = apiFieldErrors(err, LABELS);
  return fields.error ?? summary ?? fallback;
}

export default function UserDetailPage() {
  const params = useParams();
  const id = String(params?.id ?? '');
  const qc = useQueryClient();
  const { user: yo } = useAuth();
  const can = useCan();
  const [askConfirm, confirmDialog] = useConfirm();

  const [tab, setTab] = useState<Tab>('perfil');
  const [form, setForm] = useState<Perfil | null>(null);
  const [errores, setErrores] = useState<Partial<Record<Campo, string>>>({});
  const [rolElegido, setRolElegido] = useState<string | null>(null);
  const [reiniciando, setReiniciando] = useState(false);

  const miembro = useQuery({ queryKey: ['team-member', id], queryFn: () => usersAPI.getTeamMember(id), enabled: !!id });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => rolesAPI.list() });
  const catalogo = usePermissionCatalog();
  const u = miembro.data;

  const puedeVerBitacora = can('settings.audit');
  const bitacora = useQuery({
    queryKey: ['audit', 'User', id],
    queryFn: () => auditAPI.getLogs({ model_name: 'User', object_id: id, ordering: '-timestamp', page_size: 30 }),
    enabled: !!u && puedeVerBitacora && tab === 'actividad',
  });

  const rolActual = roles.data?.find((r) => r.key === u?.role);
  const esCobrador = !!u && (u.is_tenant_owner || !!rolActual?.permissions.includes('collections.mobile'));
  const asignados = useQuery({
    queryKey: ['loans', 'asignados', id],
    queryFn: () => loansAPI.getLoans({ collector: id, page_size: 1 }),
    enabled: !!u && esCobrador && can('loans.view'),
  });

  const guardar = useMutation({
    mutationFn: (data: UpdateUserData) => usersAPI.updateTeamMember(id, data),
    onSuccess: async (nuevo, data) => {
      qc.setQueryData(['team-member', id], nuevo);
      await qc.invalidateQueries({ queryKey: ['team'] });
      if ('role' in data) await qc.invalidateQueries({ queryKey: ['roles'] });
    },
  });

  const permisos = useMemo(
    () => (u && catalogo.data ? resumenModulos(rolActual ?? { permissions: [] }, catalogo.data, u.is_tenant_owner) : null),
    [u, rolActual, catalogo.data],
  );

  const columnas = useMemo<ColumnDef<FilaModulo, any>[]>(
    () => [
      { id: 'modulo', header: 'Módulo', accessorFn: (f) => f.label, meta: { type: 'text' } },
      {
        id: 'puede',
        header: 'Puede',
        accessorFn: (f) => f.valor,
        cell: ({ row }) => <span className={row.original.tipo === 'nada' ? 'text-sage-500' : 'text-forest-900'}>{row.original.valor}</span>,
        meta: { type: 'text' },
      },
      {
        id: 'no_puede',
        header: 'No puede',
        accessorFn: (f) => f.falta,
        cell: ({ row }) => <span className="text-sage-500">{row.original.falta}</span>,
        meta: { type: 'text' },
      },
      {
        id: 'permisos',
        header: 'Permisos',
        accessorFn: (f) => f.tiene,
        cell: ({ row }) => <span className="cf-mono">{`${row.original.tiene} / ${row.original.total}`}</span>,
        meta: { type: 'num' },
      },
    ],
    [],
  );

  if (miembro.isLoading) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <p className="text-[13px] text-sage-600" role="status">Cargando usuario…</p>
      </main>
    );
  }
  if (miembro.isError || !u) {
    const mensaje = mensajeDe(miembro.error, 'No se pudo cargar el usuario.');
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          <ErrorState variant="page" message={mensaje} onRetry={() => void miembro.refetch()} />
        </div>
      </main>
    );
  }

  const nombre = nombreDe(u);
  const esYo = yo?.id === u.id;
  const actorDueno = !!yo?.is_tenant_owner;
  const actorSuper = !!yo?.is_superuser;
  // `can_manage` es la regla del servidor (puede_gestionar): sin él, todo esto daría 403.
  const gestiona = u.can_manage;
  const puedeActuar = !esYo && gestiona;
  const puedeReiniciar = puedeActuar && can('team.edit');
  // Al dueño no se le desactiva nunca; desactivar es DELETE (team.delete) y activar, PATCH (team.edit).
  const puedeAlternar = puedeActuar && !u.is_tenant_owner && can(u.is_active ? 'team.delete' : 'team.edit');
  const puedeEditar = gestiona && can('team.edit');
  const puedeCambiarRol = gestiona && can('team.assign_roles') && !esYo && !u.is_tenant_owner;

  const nombreRol = (key: string) => roles.data?.find((r) => r.key === key)?.name ?? key;

  // Perfil: sólo viaja lo que cambió.
  const original = aPerfil(u);
  const actual = form ?? original;
  const cambiados = CAMPOS.filter((c) => actual[c].trim() !== original[c].trim());
  const guardarPerfil = async () => {
    const nuevos: Partial<Record<Campo, string>> = {};
    const faltan: Partial<Record<Campo, string>> = {};
    for (const c of cambiados) nuevos[c] = actual[c].trim();
    if ('first_name' in nuevos && !nuevos.first_name) faltan.first_name = 'Escribe el nombre.';
    if ('last_name' in nuevos && !nuevos.last_name) faltan.last_name = 'Escribe el apellido.';
    setErrores(faltan);
    if (Object.keys(faltan).length) return;
    try {
      await guardar.mutateAsync(nuevos);
      setForm(null);
      toast.success('Cambios guardados.');
    } catch (err) {
      const { fields, summary } = apiFieldErrors(err, LABELS);
      const conLugar = Object.fromEntries(Object.entries(fields).filter(([k]) => (CAMPOS as readonly string[]).includes(k)));
      setErrores(conLugar);
      if (!Object.keys(conLugar).length) toast.error(fields.error ?? summary ?? 'No se pudieron guardar los cambios.');
    }
  };

  const guardarRol = async () => {
    if (!rolElegido || rolElegido === u.role) return;
    try {
      await guardar.mutateAsync({ role: rolElegido });
      setRolElegido(null);
      toast.success('Rol actualizado.');
    } catch (err) {
      toast.error(mensajeDe(err, 'No se pudo cambiar el rol.'));
    }
  };

  const alternarActivo = async () => {
    const desactivar = u.is_active;
    const ok = await askConfirm({
      title: desactivar ? `¿Desactivar a ${nombre}?` : `¿Activar a ${nombre}?`,
      description: desactivar
        ? 'No podrá iniciar sesión mientras esté desactivado. Su historial se conserva.'
        : 'Podrá volver a iniciar sesión con su contraseña. Cuenta para el cupo de usuarios de tu plan.',
      confirmLabel: desactivar ? 'Desactivar usuario' : 'Activar usuario',
      variant: desactivar ? 'destructive' : 'default',
    });
    if (!ok) return;
    try {
      if (desactivar) {
        await usersAPI.deleteTeamMember(id);
        qc.setQueryData<User>(['team-member', id], { ...u, is_active: false });
      } else {
        const nuevo = await usersAPI.updateTeamMember(id, { is_active: true });
        qc.setQueryData<User>(['team-member', id], nuevo);
      }
      await qc.invalidateQueries({ queryKey: ['team'] });
      toast.success(desactivar ? 'Usuario desactivado.' : 'Usuario activado.');
    } catch (err) {
      toast.error(mensajeDe(err, 'No se pudo cambiar el estado del usuario.'));
    }
  };

  const kpis: KpiItem[] = [
    {
      label: 'Rol',
      value: u.role_name ?? nombreRol(u.role),
      hint: permisos ? `${permisos.cuenta} de ${permisos.total} permisos` : undefined,
    },
    { label: 'Último acceso', value: haceTiempo(u.last_login_at), hint: u.last_login_at ? fechaCelda(u.last_login_at) : undefined },
    { label: 'Verificación 2FA', value: u.is_2fa_enabled ? 'Activa' : 'Sin 2FA' },
  ];
  if (esCobrador && can('loans.view')) {
    kpis.push({
      label: 'Préstamos asignados',
      value: asignados.data ? asignados.data.count : '—',
      hint: can('collections.view') ? (
        <Link href={`/loans/overdue?collector=${u.id}`} className="underline underline-offset-4">
          Ver en mora →
        </Link>
      ) : undefined,
    });
  }

  const tabs = [
    { id: 'perfil', label: 'Perfil' },
    { id: 'rol', label: 'Rol y permisos' },
    ...(puedeVerBitacora ? [{ id: 'actividad', label: 'Actividad' }] : []),
  ];

  const campo = (c: Campo, label: string, mono = false): ReactNode => (
    <Field id={`perfil-${c}`} label={label} error={errores[c] ?? null}>
      <input
        type="text"
        className={mono ? 'cf-input cf-input--mono' : 'cf-input'}
        autoComplete="off"
        value={actual[c]}
        readOnly={!puedeEditar}
        onChange={(e) => setForm({ ...actual, [c]: e.target.value })}
      />
    </Field>
  );

  // Como el backend: `admin` sólo lo da el dueño o el superusuario, y nadie da un rol con
  // permisos que él no tiene. El rol actual siempre sale (es el valor del select).
  const opciones = (roles.data ?? []).filter(
    (r) => r.key === u.role || actorDueno || actorSuper || (r.key !== 'admin' && r.permissions.every((c) => can(c))),
  );
  const elegido = rolElegido ?? u.role;

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <Link href="/users" className="inline-flex items-center gap-1.5 text-[12px] text-sage-600 hover:text-forest-900 transition-colors mb-5">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Equipo
        </Link>

        <header className="cf-page-header">
          <div className="flex items-start gap-5 min-w-0">
            <span className="cf-avatar cf-avatar--lg cf-avatar--forest" style={{ width: 64, height: 64, fontSize: 18 }}>
              {iniciales(nombre)}
            </span>
            <div className="min-w-0">
              <div className="cf-page-header__eyebrow">Equipo — usuario desde {fechaCelda(u.created_at)}</div>
              <h1 className="cf-page-header__title">{nombre}</h1>
              <p className="cf-page-header__desc flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className={u.is_active ? 'cf-badge cf-badge--activo' : 'cf-badge cf-badge--inactivo'}>{u.is_active ? 'Activo' : 'Desactivado'}</span>
                <span className="cf-mono break-all">{`${u.role_name ?? nombreRol(u.role)} · ${u.email}`}</span>
              </p>
            </div>
          </div>
          <div className="cf-page-header__actions">
            {puedeReiniciar ? (
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setReiniciando(true)}>
                Restablecer contraseña
              </button>
            ) : null}
            {puedeAlternar ? (
              <button
                type="button"
                className={u.is_active ? 'cf-btn cf-btn--secondary text-flame-700' : 'cf-btn cf-btn--secondary'}
                onClick={() => void alternarActivo()}
              >
                {u.is_active ? 'Desactivar' : 'Activar'}
              </button>
            ) : null}
          </div>
        </header>

        <KpiStrip items={kpis} />

        <div className="mt-8">
          <StatusTabs label="Secciones del usuario" tabs={tabs} value={tab} onChange={(t) => setTab(t as Tab)} />
        </div>

        {tab === 'perfil' ? (
          <section aria-label="Perfil" className="mt-8 max-w-3xl">
            <div className="grid sm:grid-cols-2 gap-x-8 gap-y-7">
              {campo('first_name', 'Nombre')}
              {campo('last_name', 'Apellido')}
              <Field id="perfil-email" label="Correo" hint="Es con lo que entra; no se cambia aquí.">
                <input type="email" className="cf-input cf-input--mono" value={u.email} readOnly />
              </Field>
              {campo('phone', 'Teléfono', true)}
              {campo('job_title', 'Cargo')}
              {campo('department', 'Departamento')}
            </div>
          </section>
        ) : null}

        {tab === 'rol' ? (
          <section aria-label="Rol y permisos" className="mt-8 max-w-5xl">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div className="cf-field" style={{ width: 320, maxWidth: '100%' }}>
                {puedeCambiarRol ? (
                  <>
                    <label className="cf-label" htmlFor="detalle-rol">Rol</label>
                    <select id="detalle-rol" className="cf-select-line" value={elegido} onChange={(e) => setRolElegido(e.target.value)} disabled={roles.isLoading}>
                      {opciones.map((r) => (
                        <option key={r.key} value={r.key}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    <div className="cf-hint">El cambio vale desde su próxima acción, sin cerrar su sesión.</div>
                  </>
                ) : (
                  <>
                    <span className="cf-label">Rol</span>
                    <div className="text-[14px] text-forest-900">{u.role_name ?? nombreRol(u.role)}</div>
                  </>
                )}
              </div>
              <div className="flex items-center gap-4">
                {puedeCambiarRol && elegido !== u.role ? (
                  <button type="button" className="cf-btn cf-btn--primary cf-btn--sm" disabled={guardar.isPending} onClick={() => void guardarRol()}>
                    Guardar rol
                  </button>
                ) : null}
                {rolActual && can('team.assign_roles') ? (
                  <Link
                    href={`/settings/roles?rol=${encodeURIComponent(rolActual.key)}`}
                    className="text-[13px] text-forest-900 underline decoration-forest-900/25 underline-offset-4 whitespace-nowrap"
                  >
                    Editar el rol {rolActual.name} →
                  </Link>
                ) : null}
              </div>
            </div>

            <div className="mt-8 rounded border border-forest-900/10 bg-white">
              <div className="flex items-center justify-between px-5 py-3 border-b border-forest-900/[0.06]">
                <span id="permisos-titulo" className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Permisos que tiene por su rol</span>
                <span className="cf-mono text-[11px] text-sage-500">
                  {permisos ? `${permisos.cuenta} de ${permisos.total} permisos · ` : ''}sólo lectura
                </span>
              </div>
              {permisos ? (
                <DataTable className="cf-table--dense" columns={columnas} data={permisos.filas} labelledBy="permisos-titulo" initialSort={{ id: 'modulo', desc: false }} />
              ) : (
                <p className="px-5 py-4 text-[13px] text-sage-600">
                  {roles.isError || catalogo.isError ? 'No se pudieron cargar los permisos del rol.' : 'Cargando permisos…'}
                </p>
              )}
            </div>
          </section>
        ) : null}

        {tab === 'actividad' && puedeVerBitacora ? (
          <section aria-label="Actividad" className="mt-8 max-w-3xl">
            {bitacora.isLoading ? (
              <p className="text-[13px] text-sage-600" role="status">Cargando actividad…</p>
            ) : bitacora.isError ? (
              <ErrorState message={mensajeDe(bitacora.error, 'No se pudo cargar la actividad.')} onRetry={() => void bitacora.refetch()} />
            ) : !bitacora.data?.results.length ? (
              <p className="text-[13px] text-sage-600">Sin actividad registrada para este usuario.</p>
            ) : (
              <>
                <ol className="cf-tl">
                  {bitacora.data.results.map((log) => (
                    <li key={log.id} className="cf-tl__item">
                      <div className="text-forest-900">{log.action_display}</div>
                      <CambiosDe log={log} nombreRol={nombreRol} />
                      <div className="cf-mono text-[11px] text-sage-500 mt-0.5">
                        {fechaCelda(log.timestamp)} {hora(log.timestamp)} · {log.user_name || log.user_email || 'Sistema'}
                      </div>
                    </li>
                  ))}
                </ol>
                {bitacora.data.count > bitacora.data.results.length ? (
                  <p className="mt-4 text-[12px] text-sage-600">
                    Se muestran los últimos {bitacora.data.results.length} de {bitacora.data.count} movimientos.
                  </p>
                ) : null}
              </>
            )}
          </section>
        ) : null}

        {tab === 'perfil' && puedeEditar && cambiados.length ? (
          <div className="cf-save-bar cf-edit-savebar" role="region" aria-label="Cambios sin guardar">
            <span className="cf-save-bar__status">
              <span className="h-2 w-2 shrink-0 rounded-full bg-sun-500" aria-hidden="true" />
              <span className="truncate">
                {cambiados.length} {cambiados.length === 1 ? 'cambio sin guardar' : 'cambios sin guardar'} · {cambiados.map((c) => LABELS[c]).join(', ')}
              </span>
            </span>
            <span className="cf-save-bar__actions">
              <button
                type="button"
                className="cf-btn cf-btn--ghost cf-btn--sm"
                disabled={guardar.isPending}
                onClick={() => {
                  setForm(null);
                  setErrores({});
                }}
              >
                Descartar
              </button>
              <button type="button" className="cf-btn cf-btn--sun cf-btn--sm" disabled={guardar.isPending} onClick={() => void guardarPerfil()}>
                Guardar cambios
              </button>
            </span>
          </div>
        ) : null}
      </div>

      {puedeReiniciar ? <RestablecerClave open={reiniciando} onOpenChange={setReiniciando} userId={u.id} nombre={nombre} /> : null}
      {confirmDialog}
    </main>
  );
}
