import { useEffect, useMemo } from 'react';
import { ArrowLeft, Check } from 'lucide-react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import * as z from 'zod';
import { toast } from 'sonner';
import { useRouter } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { Field } from '@/components/ui/field';
import { PasswordRequirements } from '@/components/auth/PasswordRequirements';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan, usePermissionCatalog, type PermissionCatalogGroup } from '@/lib/permissions';
import { usersAPI, type CreateUserData } from '@/lib/api/users';
import { rolesAPI, type Role } from '@/lib/api/roles';
import { apiFieldErrors } from '@/lib/api/errors';
import { iniciales } from '@/app/customers/format';
import { cn } from '@/lib/utils';

const LABELS: Record<string, string> = {
  first_name: 'Nombre',
  last_name: 'Apellido',
  email: 'Correo',
  phone: 'Teléfono',
  username: 'Usuario',
  job_title: 'Cargo',
  department: 'Departamento',
  role: 'Rol',
  password: 'Contraseña',
};

function esquema(conRol: boolean) {
  return z
    .object({
      first_name: z.string().trim().min(1, 'Escribe el nombre.'),
      last_name: z.string().trim().min(1, 'Escribe el apellido.'),
      email: z.string().trim().min(1, 'Escribe el correo.').email('Escribe un correo válido.'),
      phone: z.string(),
      username: z.string(),
      job_title: z.string(),
      department: z.string(),
      role: conRol ? z.string().min(1, 'Elige un rol.') : z.string(),
      password: z
        .string()
        .min(8, 'La contraseña debe tener 8 o más caracteres.')
        .refine((v) => !/^\d+$/.test(v), 'La contraseña no puede ser sólo números.'),
      confirm_password: z.string().min(1, 'Repite la contraseña.'),
    })
    .refine((d) => d.password === d.confirm_password, {
      message: 'Las contraseñas no coinciden.',
      path: ['confirm_password'],
    });
}

type Datos = z.infer<ReturnType<typeof esquema>>;

const VACIO: Datos = {
  first_name: '',
  last_name: '',
  email: '',
  phone: '',
  username: '',
  job_title: '',
  department: '',
  role: '',
  password: '',
  confirm_password: '',
};

const plural = (n: number) => `${n} ${n === 1 ? 'usuario' : 'usuarios'}`;

/** Por módulo del catálogo: «Todo», las etiquetas de lo que tiene, o «—». */
function resumenModulos(role: Role, catalogo: PermissionCatalogGroup[]) {
  const tiene = new Set(role.permissions);
  let total = 0;
  let cuenta = 0;
  const filas = catalogo.map((g) => {
    const propios = g.permissions.filter((p) => tiene.has(p.code));
    total += g.permissions.length;
    cuenta += propios.length;
    const valor =
      propios.length === 0 ? '—' : propios.length === g.permissions.length ? 'Todo' : propios.map((p) => p.label).join(' · ');
    return { key: g.key, label: g.label, valor, tipo: propios.length === 0 ? 'nada' : propios.length === g.permissions.length ? 'todo' : 'algo' };
  });
  return { filas, total, cuenta };
}

export default function NewUserPage() {
  const router = useRouter();
  const { user } = useAuth();
  const can = useCan();
  const puedeAsignar = can('team.assign_roles');
  const puedeAdmin = !!(user?.is_tenant_owner || user?.is_superuser);

  const schema = useMemo(() => esquema(puedeAsignar), [puedeAsignar]);
  const {
    register,
    handleSubmit,
    setValue,
    setError,
    control,
    formState: { errors, isSubmitting },
  } = useForm<Datos>({ resolver: zodResolver(schema), defaultValues: VACIO });

  const v = useWatch({ control }) as Datos;

  const roles = useQuery({ queryKey: ['roles'], queryFn: () => rolesAPI.list(), enabled: puedeAsignar });
  const catalogo = usePermissionCatalog();
  const equipo = useQuery({ queryKey: ['team', { page_size: 1 }], queryFn: () => usersAPI.getTeamMembers({ page_size: 1 }) });

  const ofrecidos = useMemo(
    () => (roles.data ?? []).filter((r) => r.key !== 'admin' || puedeAdmin),
    [roles.data, puedeAdmin],
  );
  const elegido = ofrecidos.find((r) => r.key === v.role);

  const activos = equipo.data?.activos;
  const maximo = equipo.data?.max_users;

  // Sin rol elegido se propone «viewer» si existe; en otro caso el usuario elige.
  useEffect(() => {
    if (puedeAsignar && !v.role) {
      const base = ofrecidos.find((r) => r.key === 'viewer');
      if (base) setValue('role', base.key);
    }
  }, [puedeAsignar, ofrecidos, v.role, setValue]);

  const onSubmit = async (d: Datos) => {
    const { confirm_password: _omit, role, phone, username, job_title, department, ...base } = d;
    void _omit;
    const payload: CreateUserData = { ...base };
    if (phone.trim()) payload.phone = phone.trim();
    if (username.trim()) payload.username = username.trim();
    if (job_title.trim()) payload.job_title = job_title.trim();
    if (department.trim()) payload.department = department.trim();
    if (puedeAsignar) payload.role = role;
    try {
      const creado = await usersAPI.createTeamMember(payload);
      toast.success('Usuario creado.');
      router.push(`/users/${creado.id}`);
    } catch (err) {
      const { fields, summary } = apiFieldErrors(err, LABELS);
      const conLugar = Object.keys(fields).filter((k) => k in VACIO);
      conLugar.forEach((k, i) => setError(k as keyof Datos, { type: 'server', message: fields[k] }, { shouldFocus: i === 0 }));
      if (!conLugar.length) toast.error(summary ?? 'No se pudo crear el usuario.');
    }
  };

  const nombre = `${v.first_name ?? ''} ${v.last_name ?? ''}`.trim();
  const permisos = elegido && catalogo.data ? resumenModulos(elegido, catalogo.data) : null;

  const crear = (clase = '') => (
    <button type="submit" form="nuevo-usuario" className={cn('cf-btn cf-btn--primary', clase)} disabled={isSubmitting}>
      {isSubmitting ? 'Creando…' : 'Crear usuario'}
    </button>
  );

  const texto = (id: keyof Datos, label: string, opts: { mono?: boolean; hint?: string; type?: string; autoComplete?: string; required?: boolean } = {}) => (
    <Field id={id} label={label} hint={opts.hint} error={errors[id]?.message ?? null} required={opts.required}>
      <input
        type={opts.type ?? 'text'}
        autoComplete={opts.autoComplete ?? 'off'}
        className={cn('cf-input', opts.mono && 'cf-input--mono')}
        {...register(id)}
      />
    </Field>
  );

  let n = 0;
  const num = () => String(++n).padStart(2, '0');

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <Link href="/users" className="inline-flex items-center gap-1.5 text-[12px] text-sage-600 hover:text-forest-900 transition-colors mb-5">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Equipo
        </Link>
        <PageHeader
          eyebrow="Administración — equipo de la financiera"
          title="Nuevo usuario"
          subtitle="Crea la cuenta de alguien de tu equipo. Entra con este correo y la contraseña inicial que le des; lo que puede hacer lo decide su rol."
          actions={
            <>
              <Link href="/users" className="cf-btn cf-btn--secondary">
                Cancelar
              </Link>
              {crear()}
            </>
          }
        />

        <form id="nuevo-usuario" noValidate onSubmit={handleSubmit(onSubmit)} className="grid grid-cols-1 lg:grid-cols-3 gap-10 pt-8">
          <div className="lg:col-span-2 min-w-0 space-y-12">
            <section aria-labelledby="sec-datos">
              <div className="cf-sec__head" style={{ marginBottom: 20 }}>
                <div className="cf-sec__eyebrow">{num()}</div>
                <h2 id="sec-datos" className="cf-sec__title">Datos personales</h2>
              </div>
              <div className="grid sm:grid-cols-2 gap-x-8 gap-y-7">
                {texto('first_name', 'Nombre', { required: true, autoComplete: 'off' })}
                {texto('last_name', 'Apellido', { required: true })}
                {texto('email', 'Correo', { required: true, type: 'email', hint: 'Con este correo entra. Es único en CrediFlux.' })}
                {texto('phone', 'Teléfono', { mono: true })}
                {texto('username', 'Usuario (opcional)', { mono: true })}
              </div>
            </section>

            <section aria-labelledby="sec-trabajo">
              <div className="cf-sec__head" style={{ marginBottom: 20 }}>
                <div className="cf-sec__eyebrow">{num()}</div>
                <h2 id="sec-trabajo" className="cf-sec__title">Trabajo</h2>
              </div>
              <div className="grid sm:grid-cols-2 gap-x-8 gap-y-7">
                {texto('job_title', 'Cargo')}
                {texto('department', 'Departamento')}
              </div>
            </section>

            {puedeAsignar ? (
              <section aria-labelledby="sec-rol">
                <div className="cf-sec__head" style={{ marginBottom: 20 }}>
                  <div className="cf-sec__eyebrow">{num()}</div>
                  <h2 id="sec-rol" className="cf-sec__title">Rol</h2>
                  <p className="cf-sec__desc">El rol decide qué puede ver y hacer. Los permisos de cada rol se editan en Configuración › Roles y permisos.</p>
                </div>
                {roles.isLoading ? (
                  <p className="text-[13px] text-sage-600">Cargando roles…</p>
                ) : roles.isError ? (
                  <p role="alert" className="text-[13px] text-flame-700">No se pudieron cargar los roles.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" role="radiogroup" aria-label="Rol">
                    {ofrecidos.map((r) => {
                      const on = v.role === r.key;
                      return (
                        <label
                          key={r.key}
                          className={cn('cf-card cursor-pointer has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2', on && 'on')}
                        >
                          <input type="radio" value={r.key} className="sr-only" {...register('role')} />
                          <span className="flex items-center justify-between text-[13px] font-medium text-forest-900">
                            {r.name}
                            {on ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : null}
                          </span>
                          <span className={cn('cf-mono text-[10px]', r.is_system ? 'text-sage-500' : 'text-flame-600')}>
                            {plural(r.user_count)} · {r.is_system ? 'sistema' : 'propio'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {errors.role?.message ? <p className="cf-error mt-2">{errors.role.message}</p> : null}

                {elegido && permisos ? (
                  <div
                    role="region"
                    aria-label={`Lo que puede hacer un ${elegido.name}`}
                    className="mt-6 rounded border border-forest-900/10 bg-white"
                  >
                    <div className="flex items-center justify-between px-5 py-3 border-b border-forest-900/[0.06]">
                      <span className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Lo que puede hacer un {elegido.name}</span>
                      <span className="cf-mono text-[11px] text-sage-500">
                        {permisos.cuenta} de {permisos.total} permisos
                      </span>
                    </div>
                    <div className="grid sm:grid-cols-2">
                      {permisos.filas.map((f) => (
                        <div key={f.key} className="flex items-baseline justify-between gap-4 px-5 py-2.5 border-b border-forest-900/[0.05]">
                          <span className="text-[13px] text-forest-900">{f.label}</span>
                          <span className={cn('text-[12px] text-right', f.tipo === 'todo' ? 'text-forest-700' : f.tipo === 'nada' ? 'text-sage-500' : 'text-sage-600')}>
                            {f.valor}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </section>
            ) : null}

            <section aria-labelledby="sec-clave">
              <div className="cf-sec__head" style={{ marginBottom: 20 }}>
                <div className="cf-sec__eyebrow">{num()}</div>
                <h2 id="sec-clave" className="cf-sec__title">Contraseña inicial</h2>
                <p className="cf-sec__desc">Dásela en persona o por un canal seguro.</p>
              </div>
              <div className="grid sm:grid-cols-2 gap-x-8 gap-y-7">
                {texto('password', 'Contraseña', { type: 'password', autoComplete: 'new-password', required: true })}
                {texto('confirm_password', 'Repite la contraseña', { type: 'password', autoComplete: 'new-password', required: true })}
              </div>
              <p className="mt-5 text-[12px] text-flame-700">No la mandes por WhatsApp junto con el correo.</p>
              <PasswordRequirements password={v.password ?? ''} />
            </section>
          </div>

          <aside aria-label="Resumen" className="lg:sticky lg:top-20 self-start space-y-5 min-w-0">
            <div className="cf-card" style={{ padding: 22 }}>
              <div className="rail-h">
                <span>Resumen</span>
              </div>
              <div className="flex items-center gap-3 mt-4">
                <span className="cf-avatar cf-avatar--lg cf-avatar--sage">{nombre ? iniciales(nombre) : '··'}</span>
                <div className="min-w-0">
                  <div className="text-[15px] font-medium text-forest-900">{nombre || 'Sin nombre'}</div>
                  <div className="cf-mono text-[11px] text-sage-600 truncate">{v.email || 'Sin correo'}</div>
                </div>
              </div>
              <dl className="dl mt-5">
                {puedeAsignar ? (
                  <div>
                    <dt>Rol</dt>
                    <dd>{elegido?.name ?? '—'}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Cargo</dt>
                  <dd>{v.job_title?.trim() || '—'}</dd>
                </div>
                <div>
                  <dt>Usuarios activos</dt>
                  <dd className="cf-mono">
                    {activos === undefined ? '—' : `${activos} → ${activos + 1}`}
                    {activos !== undefined && maximo ? <span className="text-sage-500"> de {maximo}</span> : null}
                  </dd>
                </div>
              </dl>
              {crear('w-full justify-center mt-5')}
            </div>
            <p className="px-1 text-[12px] leading-relaxed text-sage-600">
              Crear el usuario y asignarle el rol queda en la bitácora de auditoría con tu nombre.
            </p>
          </aside>
        </form>
      </div>
    </main>
  );
}
