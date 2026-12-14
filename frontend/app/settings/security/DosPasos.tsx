/**
 * 02 «Verificación en dos pasos» de Seguridad. Misma lógica que tenía General
 * (setup con QR + código en `TwoFactorSetup`, estado y regeneración de códigos
 * de respaldo, desactivar con contraseña + código), en el diseño del DS.
 */
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/lib/contexts/AuthContext';
import { authAPI } from '@/lib/api/auth';
import { Field } from '@/components/ui/field';
import { TwoFactorSetup, BackupCodesDisplay } from '@/components/auth';
import type { TwoFactorBackupCodesStatus } from '@/types';

type Errores = { password?: string; code?: string; general?: string };

/** Errores de disable/backup-codes: `password`, `code`, `error`, `non_field_errors` o `detail`. */
function leerErrores(err: unknown, fallback: string): Errores {
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  if (!data) return { general: 'No se pudo conectar con el servidor.' };
  const primero = (v: unknown) => (Array.isArray(v) ? String(v[0]) : v ? String(v) : undefined);
  const out: Errores = { password: primero(data.password), code: primero(data.code) };
  if (!out.password && !out.code) out.general = primero(data.error) ?? primero(data.non_field_errors) ?? primero(data.detail) ?? fallback;
  return out;
}

const SOLO_DIGITOS = (v: string) => v.replace(/\D/g, '').slice(0, 6);

/** Contraseña + código de 6 dígitos (desactivar y regenerar comparten el formulario). */
function ConfirmarConCodigo({
  id,
  texto,
  accion,
  destructiva,
  ocupado,
  errores,
  onConfirmar,
  onCancelar,
}: {
  id: string;
  texto: string;
  accion: string;
  destructiva?: boolean;
  ocupado: boolean;
  errores: Errores;
  onConfirmar: (password: string, code: string) => void;
  onCancelar: () => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <div className="mt-4 rounded border border-forest-900/10 px-5 py-4">
      <p className="mb-4 text-[13px] text-forest-900">{texto}</p>
      <fieldset disabled={ocupado} className="m-0 grid min-w-0 grid-cols-1 gap-4 border-0 p-0 sm:grid-cols-2">
        <Field label="Contraseña" error={errores.password}>
          <input id={`${id}-password`} type="password" autoComplete="current-password" className="cf-input" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Código de la aplicación" error={errores.code}>
          <input
            id={`${id}-code`}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="000000"
            className="cf-input cf-input--mono"
            value={code}
            onChange={(e) => setCode(SOLO_DIGITOS(e.target.value))}
          />
        </Field>
      </fieldset>
      {errores.general ? (
        <p role="alert" className="mt-3 text-[13px] font-medium text-flame-700">
          {errores.general}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          className={`cf-btn cf-btn--sm ${destructiva ? 'cf-btn--destructive' : 'cf-btn--primary'}`}
          disabled={ocupado}
          onClick={() => onConfirmar(password, code)}
        >
          {ocupado ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
          {accion}
        </button>
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={ocupado} onClick={onCancelar}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

/** `ultima`: sin la sección 03 (sin `team.view`) no lleva el borde de abajo. */
export function DosPasos({ ultima = false }: { ultima?: boolean }) {
  const { user, refreshUser } = useAuth();
  const activa = !!user?.is_2fa_enabled;
  const [configurando, setConfigurando] = useState(false);
  const [estado, setEstado] = useState<TwoFactorBackupCodesStatus | null>(null);
  const [abierto, setAbierto] = useState<'desactivar' | 'regenerar' | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [errores, setErrores] = useState<Errores>({});
  const [codigosNuevos, setCodigosNuevos] = useState<string[]>([]);

  const cargarEstado = async () => {
    try {
      setEstado(await authAPI.get2FAStatus());
    } catch (err) {
      console.error('Error loading 2FA status:', err);
    }
  };

  useEffect(() => {
    if (activa) void cargarEstado();
    else setEstado(null);
  }, [activa]);

  const abrir = (cual: 'desactivar' | 'regenerar' | null) => {
    setAbierto(cual);
    setErrores({});
  };

  const alActivar = async () => {
    toast.success('Verificación en dos pasos activada.');
    await refreshUser();
    await cargarEstado();
  };

  const validar = (password: string, code: string) => {
    if (!password || !/^\d{6}$/.test(code)) {
      setErrores({ general: 'Escribe la contraseña y el código de 6 dígitos.' });
      return false;
    }
    return true;
  };

  const desactivar = async (password: string, code: string) => {
    if (!validar(password, code)) return;
    setOcupado(true);
    setErrores({});
    try {
      await authAPI.disable2FA(password, code);
      abrir(null);
      setCodigosNuevos([]);
      toast.success('Verificación en dos pasos desactivada.');
      await refreshUser();
    } catch (err) {
      setErrores(leerErrores(err, 'No se pudo desactivar la verificación.'));
    } finally {
      setOcupado(false);
    }
  };

  const regenerar = async (password: string, code: string) => {
    if (!validar(password, code)) return;
    setOcupado(true);
    setErrores({});
    try {
      const r = await authAPI.regenerateBackupCodes(password, code);
      setCodigosNuevos(r.backup_codes);
      abrir(null);
      await cargarEstado();
      toast.success('Códigos de respaldo nuevos.');
    } catch (err) {
      setErrores(leerErrores(err, 'No se pudieron regenerar los códigos.'));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <section id="sg-2fa" className="cf-sec" style={ultima ? { borderBottom: 0 } : undefined} aria-labelledby="sg-2fa-t">
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">02</div>
        <h2 id="sg-2fa-t" className="cf-sec__title">Verificación en dos pasos</h2>
        <p className="cf-sec__desc">Al entrar, además de la contraseña, se pide un código de tu aplicación (Google Authenticator, Authy…).</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-forest-900/10 px-5 py-4">
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-2">
            <span className={`cf-badge ${activa ? 'cf-badge--activo' : 'cf-badge--pendiente'}`}>{activa ? 'Activa' : 'Desactivada'}</span>
          </span>
          {activa && estado ? (
            <span className="text-[12px] text-sage-600">
              {`${estado.backup_codes_remaining} ${estado.backup_codes_remaining === 1 ? 'código de respaldo sin usar' : 'códigos de respaldo sin usar'}`}
            </span>
          ) : !activa ? (
            <span className="text-[12px] text-sage-600">Sin ella, quien sepa tu contraseña puede entrar a tu cuenta.</span>
          ) : null}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {activa ? (
            <>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={ocupado} onClick={() => abrir('regenerar')}>
                Regenerar códigos
              </button>
              <button
                type="button"
                className="cf-btn cf-btn--secondary cf-btn--sm"
                style={{ color: 'var(--flame-700)' }}
                disabled={ocupado}
                onClick={() => abrir('desactivar')}
              >
                Desactivar
              </button>
            </>
          ) : (
            <button type="button" className="cf-btn cf-btn--primary cf-btn--sm" onClick={() => setConfigurando(true)}>
              Activar
            </button>
          )}
        </span>
      </div>

      {abierto === 'regenerar' ? (
        <ConfirmarConCodigo
          id="sg-regen"
          texto="Escribe tu contraseña y un código de tu aplicación. Los códigos de respaldo anteriores dejan de servir."
          accion="Regenerar los códigos"
          ocupado={ocupado}
          errores={errores}
          onConfirmar={(p, c) => void regenerar(p, c)}
          onCancelar={() => abrir(null)}
        />
      ) : null}
      {abierto === 'desactivar' ? (
        <ConfirmarConCodigo
          id="sg-off"
          texto="Para desactivarla, escribe tu contraseña y un código de tu aplicación."
          accion="Desactivar la verificación"
          destructiva
          ocupado={ocupado}
          errores={errores}
          onConfirmar={(p, c) => void desactivar(p, c)}
          onCancelar={() => abrir(null)}
        />
      ) : null}

      {codigosNuevos.length > 0 ? (
        <div className="mt-4 space-y-3">
          <p role="status" className="text-[13px] font-medium text-forest-900">
            Guarda estos códigos nuevos. Los anteriores ya no funcionan.
          </p>
          <BackupCodesDisplay codes={codigosNuevos} />
          <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setCodigosNuevos([])}>
            Listo, los guardé
          </button>
        </div>
      ) : null}

      <TwoFactorSetup isOpen={configurando} onClose={() => setConfigurando(false)} onSuccess={() => void alActivar()} />
    </section>
  );
}
