import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import Link from '@/lib/navigation/link';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import { authAPI } from '@/lib/api/auth';
import { usersAPI, type User as Miembro } from '@/lib/api/users';
import { getApiErrorMessage } from '@/lib/api/client';
import { PageHeader } from '@/components/cf/PageHeader';
import { ErrorState } from '@/components/ui/error-state';
import { Field } from '@/components/ui/field';
import { PasswordRequirements, passwordChecks } from '@/components/auth/PasswordRequirements';
import { DosPasos } from './DosPasos';

type CampoClave = 'current_password' | 'new_password' | 'confirm_password';
type ErroresClave = Partial<Record<CampoClave | 'general', string>>;

const VACIO: Record<CampoClave, string> = { current_password: '', new_password: '', confirm_password: '' };

/** Errores del 400 de change-password: por campo o, si no, el general. */
function leerErroresClave(err: unknown): ErroresClave {
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  if (!data) return { general: getApiErrorMessage(err, 'No se pudo cambiar la contraseña.') };
  const primero = (v: unknown) => (Array.isArray(v) ? String(v[0]) : v ? String(v) : undefined);
  const out: ErroresClave = {
    current_password: primero(data.current_password),
    new_password: primero(data.new_password),
    confirm_password: primero(data.confirm_password),
  };
  if (!out.current_password && !out.new_password && !out.confirm_password) {
    out.general = primero(data.error) ?? primero(data.non_field_errors) ?? getApiErrorMessage(err, 'No se pudo cambiar la contraseña.');
  }
  return out;
}

function Contrasena() {
  const { logout } = useAuth();
  const [valores, setValores] = useState(VACIO);
  const [errores, setErrores] = useState<ErroresClave>({});
  const [guardando, setGuardando] = useState(false);

  const set = (campo: CampoClave, v: string) => {
    setValores((s) => ({ ...s, [campo]: v }));
    setErrores((e) => ({ ...e, [campo]: undefined, general: undefined }));
  };

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    const faltan: ErroresClave = {};
    if (!valores.current_password) faltan.current_password = 'Escribe tu contraseña actual.';
    if (!passwordChecks(valores.new_password).every((c) => c.ok)) faltan.new_password = 'La contraseña nueva no cumple las reglas.';
    else if (valores.new_password !== valores.confirm_password) faltan.confirm_password = 'Las contraseñas no coinciden.';
    if (Object.keys(faltan).length) {
      setErrores(faltan);
      return;
    }
    setGuardando(true);
    try {
      await authAPI.changePassword({ ...valores });
    } catch (err) {
      setErrores(leerErroresClave(err));
      setGuardando(false);
      return;
    }
    // El backend revoca todos los tokens al cambiarla (pwd_ts + lista negra de refresh):
    // esta sesión también queda cerrada, así que se sale y se vuelve a entrar.
    toast.success('Contraseña cambiada. Vuelve a entrar con la nueva contraseña.');
    await logout();
  };

  const clave = (campo: CampoClave, etiqueta: string, autoComplete: string, extra?: { describedBy?: string }) => (
    <Field label={etiqueta} error={errores[campo]}>
      <input
        id={`sg-${campo}`}
        type="password"
        autoComplete={autoComplete}
        className="cf-input"
        value={valores[campo]}
        aria-describedby={extra?.describedBy}
        onChange={(e) => set(campo, e.target.value)}
      />
    </Field>
  );

  return (
    <section id="sg-clave" className="cf-sec" style={{ paddingTop: 0 }} aria-labelledby="sg-clave-t">
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">01</div>
        <h2 id="sg-clave-t" className="cf-sec__title">Contraseña</h2>
        <p className="cf-sec__desc">Cámbiala si crees que alguien más la sabe. Al cambiarla se cierran todas tus sesiones, también esta.</p>
      </div>
      <form onSubmit={(e) => void enviar(e)} noValidate>
        <fieldset disabled={guardando} className="m-0 grid min-w-0 grid-cols-1 gap-x-6 gap-y-5 border-0 p-0 sm:grid-cols-2">
          <div className="sm:col-span-2 sm:max-w-[calc(50%-12px)]">{clave('current_password', 'Contraseña actual', 'current-password')}</div>
          <div>
            {clave('new_password', 'Contraseña nueva', 'new-password', { describedBy: 'sg-reglas' })}
            <PasswordRequirements password={valores.new_password} id="sg-reglas" />
          </div>
          {clave('confirm_password', 'Confirmar la contraseña nueva', 'new-password')}
        </fieldset>
        {errores.general ? (
          <p role="alert" className="mt-3 text-[13px] font-medium text-flame-700">
            {errores.general}
          </p>
        ) : null}
        <div className="mt-5">
          <button type="submit" className="cf-btn cf-btn--primary cf-btn--sm" disabled={guardando}>
            {guardando ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
            Cambiar contraseña
          </button>
        </div>
      </form>
    </section>
  );
}

/** 03 «2FA en el equipo» (sólo con `team.view`): cuántos activos la tienen y quiénes no. */
function DosPasosEquipo({ requerida }: { requerida: boolean | undefined }) {
  const [miembros, setMiembros] = useState<Miembro[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  const cargar = useCallback(async () => {
    setError(null);
    try {
      const r = await usersAPI.getTeamMembers({ is_active: true, page_size: 100 });
      setMiembros(r.results);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const sin = miembros?.filter((m) => !m.is_2fa_enabled) ?? [];
  const con = miembros ? miembros.length - sin.length : 0;

  return (
    <section id="sg-equipo" className="cf-sec" style={{ borderBottom: 0 }} aria-labelledby="sg-equipo-t">
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">03</div>
        <h2 id="sg-equipo-t" className="cf-sec__title">2FA en el equipo</h2>
        <p className="cf-sec__desc">Usuarios activos de la financiera con la verificación en dos pasos.</p>
      </div>

      {requerida !== undefined ? (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-[13px] text-forest-900">
          <span className={`cf-badge ${requerida ? 'cf-badge--activo' : 'cf-badge--pendiente'}`}>
            {requerida ? 'Obligatoria para dueño y administradores' : 'No obligatoria en esta financiera'}
          </span>
          <span className="text-[12px] text-sage-600">La cambia la plataforma, no la financiera.</span>
        </p>
      ) : null}

      {error && !miembros ? (
        <ErrorState message={getApiErrorMessage(error)} onRetry={() => void cargar()} />
      ) : !miembros ? (
        <p className="text-[13px] text-sage-600" aria-busy="true">
          Cargando el equipo…
        </p>
      ) : (
        <>
          <p className="font-display text-[22px] font-semibold text-forest-900">
            <span className="cf-mono">{`${con} de ${miembros.length} usuarios`}</span>
          </p>
          {sin.length ? (
            <>
              <p className="mb-2 mt-4 font-mono text-[10px] uppercase tracking-widest text-sage-600">Sin verificación en dos pasos</p>
              <ul className="divide-y divide-forest-900/10 rounded border border-forest-900/10">
                {sin.map((m) => (
                  <li key={m.id}>
                    <Link href={`/users/${m.id}`} className="flex items-center justify-between gap-3 px-4 py-3 text-[13px] hover:bg-forest-900/[0.03]">
                      <span className="truncate font-medium text-forest-900">{m.full_name || m.email}</span>
                      <span className="shrink-0 text-[12px] text-sage-600">{m.role_name ?? m.role}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="mt-3 text-[13px] text-sage-600">Todo el equipo la tiene activa.</p>
          )}
        </>
      )}
    </section>
  );
}

export default function SecurityPage() {
  const { tenant } = useAuth();
  const can = useCan();
  const verEquipo = can('team.view');

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 pt-8 sm:px-8">
      <div className="mx-auto max-w-[960px] pb-8">
        {can('settings.view') ? (
          <Link href="/settings" className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-sage-600 hover:text-forest-900">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Configuración
          </Link>
        ) : null}
        <PageHeader
          eyebrow={<>Tu cuenta &nbsp;—&nbsp; sólo tú la cambias</>}
          title="Seguridad"
          subtitle="Tu contraseña y la verificación en dos pasos para entrar a CrediFlux."
        />
        <Contrasena />
        <DosPasos ultima={!verEquipo} />
        {verEquipo ? <DosPasosEquipo requerida={tenant?.require_2fa} /> : null}
      </div>
    </main>
  );
}
