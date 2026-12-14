/**
 * Autorización del dueño o un administrador con su código TOTP: select «Autoriza», las 6
 * cajas del código y los avisos de código rechazado (400 `code`), bloqueo (429) y «nadie
 * tiene 2FA». La usan revertir un pago y condonar o anular mora; el estado vive en
 * `useAutorizacionTotp` para que cada diálogo arme su envío.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Lock } from 'lucide-react';

import { OtpInput } from '@/components/auth/OtpInput';
import { getApiErrorMessage } from '@/lib/api/client';
import { paymentsAPI, type ReverseAuthorizer } from '@/lib/api/loans';
import Link from '@/lib/navigation/link';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';

/** Primer mensaje de un campo de error de DRF (`{"code": ["..."]}`). */
export function fieldMessage(data: unknown, field: string): string | null {
  if (!data || typeof data !== 'object') return null;
  const value = (data as Record<string, unknown>)[field];
  if (Array.isArray(value) && value.length && typeof value[0] !== 'object') return String(value[0]);
  if (typeof value === 'string' && value) return value;
  return null;
}

export type AuthError = { kind: 'code' | 'lock' | 'other'; message: string };

/**
 * Error de una acción autorizada: el código rechazado (400 `code`, con los intentos que
 * quedan) va bajo las cajas; el 429 es el bloqueo de 15 minutos del autorizador; el resto
 * (`authorizer_id`, `error`, red, 5xx) lo resuelve y traduce `getApiErrorMessage`.
 */
export function authError(err: unknown, fallback: string): AuthError {
  const response = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (response?.status === 429) {
    return { kind: 'lock', message: getApiErrorMessage(err, 'La autorización está bloqueada por intentos fallidos.') };
  }
  const code = fieldMessage(response?.data, 'code');
  if (code) return { kind: 'code', message: code };
  return { kind: 'other', message: fieldMessage(response?.data, 'authorizer_id') || getApiErrorMessage(err, fallback) };
}

export interface AutorizacionState {
  authorizers: ReverseAuthorizer[] | null;
  authorizerId: string;
  setAuthorizerId: (id: string) => void;
  code: string;
  setCode: (code: string) => void;
  error: AuthError | null;
  setError: (error: AuthError | null) => void;
  /** Autorizador elegido y 6 dígitos escritos. */
  completa: boolean;
  /** Vacía autorizador, código y error (al cerrar o tras un envío correcto). */
  reset: () => void;
}

/** Carga los autorizadores cada vez que el diálogo se abre; elige solo si hay uno. */
export function useAutorizacionTotp(open: boolean): AutorizacionState {
  const [authorizers, setAuthorizers] = useState<ReverseAuthorizer[] | null>(null);
  const [authorizerId, setAuthorizerId] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<AuthError | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setAuthorizers(null);
    paymentsAPI
      .getReverseAuthorizers()
      .then((list) => {
        if (!active) return;
        setAuthorizers(list);
        if (list.length === 1) setAuthorizerId(String(list[0].id));
      })
      .catch((err) => {
        if (!active) return;
        setAuthorizers([]);
        setError({ kind: 'other', message: getApiErrorMessage(err, 'No se pudieron cargar los autorizadores.') });
      });
    return () => {
      active = false;
    };
  }, [open]);

  const reset = useCallback(() => {
    setAuthorizerId('');
    setCode('');
    setError(null);
  }, []);

  return {
    authorizers,
    authorizerId,
    setAuthorizerId,
    code,
    setCode,
    error,
    setError,
    completa: !!authorizerId && /^\d{6}$/.test(code),
    reset,
  };
}

interface AutorizacionTotpProps {
  auth: AutorizacionState;
  /** Prefijo de los id (`reverse` → `reverse-code-error`, `reverse-lock`…). */
  idPrefix: string;
  disabled?: boolean;
  /** Explicación bajo el título («Revertir siempre pide su código…»). */
  children: ReactNode;
}

/** Bloque `cf-pay-auth` del prototipo. El error «other» lo pinta el diálogo, fuera del bloque. */
export function AutorizacionTotp({ auth, idPrefix, disabled, children }: AutorizacionTotpProps) {
  const can = useCan();
  const { user } = useAuth();
  const { authorizers, authorizerId, code, error } = auth;
  const codeErrorId = `${idPrefix}-code-error`;
  const lockId = `${idPrefix}-lock`;
  const sinAutorizadores = authorizers !== null && authorizers.length === 0 && !error;
  const nombreAutoriza = authorizers?.find((a) => String(a.id) === authorizerId)?.full_name;

  return (
    <div className="cf-pay-auth">
      <div className="cf-pay-auth__title">
        <Lock aria-hidden="true" />
        Autorización del dueño o un administrador
      </div>
      <p className="cf-pay-auth__text">{children}</p>

      <div className="cf-field mt-5">
        <label className="cf-label" htmlFor={`${idPrefix}-authorizer`}>
          Autoriza
        </label>
        <select
          id={`${idPrefix}-authorizer`}
          className="cf-select-line"
          value={authorizerId}
          onChange={(e) => {
            auth.setAuthorizerId(e.target.value);
            if (error?.kind === 'lock') auth.setError(null);
          }}
          disabled={!authorizers || authorizers.length === 0}
        >
          <option value="">{authorizers === null ? 'Cargando…' : 'Elige quién autoriza'}</option>
          {(authorizers || []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.full_name} · {a.role_label}
            </option>
          ))}
        </select>
        {sinAutorizadores ? (
          <p className="cf-hint">
            {user && !user.is_tenant_owner ? (
              'Pide el código al dueño o a otro administrador con 2FA activa.'
            ) : (
              <>
                Ningún dueño o administrador tiene la verificación en dos pasos activa.{' '}
                {can('team.view') ? (
                  <Link href="/users" className="cf-pay-auth__link">
                    Actívala desde Equipo
                  </Link>
                ) : (
                  'Pídele al dueño que la active.'
                )}
              </>
            )}
          </p>
        ) : null}
      </div>

      <div className="cf-field cf-pay-otp mt-5">
        <span className="cf-label" id={`${idPrefix}-code-label`}>
          Código de 6 dígitos
        </span>
        <div
          role="group"
          aria-labelledby={`${idPrefix}-code-label`}
          aria-describedby={error?.kind === 'code' ? codeErrorId : error?.kind === 'lock' ? lockId : undefined}
        >
          <OtpInput value={code} onChange={auth.setCode} disabled={disabled} invalid={error?.kind === 'code'} />
        </div>
      </div>

      {error?.kind === 'code' ? (
        <p id={codeErrorId} role="alert" className="cf-alert-flame mt-4">
          <span>
            {error.message}
            {nombreAutoriza ? ` Si se acaban, la autorización de ${nombreAutoriza} se bloquea 15 minutos.` : ''}
          </span>
        </p>
      ) : null}
      {error?.kind === 'lock' ? (
        <div id={lockId} role="alert" className="cf-alert-flame mt-4">
          <Lock aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            <strong className="font-medium">Autorización bloqueada.</strong> {error.message}
          </span>
        </div>
      ) : null}
    </div>
  );
}
