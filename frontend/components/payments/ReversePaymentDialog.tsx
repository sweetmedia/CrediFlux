import { useEffect, useState, type ReactNode } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { Lock } from 'lucide-react';

import { OtpInput } from '@/components/auth/OtpInput';
import { getApiErrorMessage } from '@/lib/api/client';
import { paymentsAPI, type ReverseAuthorizer } from '@/lib/api/loans';
import Link from '@/lib/navigation/link';
import { useCan } from '@/lib/permissions';
import { formatMoney } from '@/lib/utils/currency';

interface ReversePaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  paymentId: string;
  customer?: string | null;
  amount?: number | string | null;
  /** Tras un reverso correcto (el diálogo ya se cierra solo). */
  onReversed: () => void | Promise<void>;
  /** Recibo del pago, para el título («¿Revertir RC-04418?»). */
  paymentNumber?: string | null;
  /** Balance de capital antes y después del pago: al revertir vuelve al de antes. */
  balanceAntes?: number | string | null;
  balanceDespues?: number | string | null;
  /** «cuotas 3–4», «abono a capital»…: lo que vuelve a quedar pendiente. */
  cuotasLabel?: string | null;
}

const CODE_ERROR_ID = 'reverse-code-error';
const LOCK_ID = 'reverse-lock';

/** Primer mensaje de un campo de error de DRF (`{"code": ["..."]}`). */
function fieldMessage(data: unknown, field: string): string | null {
  if (!data || typeof data !== 'object') return null;
  const value = (data as Record<string, unknown>)[field];
  if (Array.isArray(value) && value.length) return String(value[0]);
  if (typeof value === 'string' && value) return value;
  return null;
}

type ReverseError = { kind: 'code' | 'lock' | 'other'; message: string };

/**
 * Error del reverso: el código rechazado (400 `code`, con los intentos que quedan) va bajo
 * las cajas; el 429 es el bloqueo de 15 minutos del autorizador; el resto (`authorizer_id`,
 * `error`, red, 5xx) lo resuelve y traduce `getApiErrorMessage`.
 */
function reverseError(err: unknown): ReverseError {
  const response = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (response?.status === 429) {
    return { kind: 'lock', message: getApiErrorMessage(err, 'La autorización está bloqueada por intentos fallidos.') };
  }
  const code = fieldMessage(response?.data, 'code');
  if (code) return { kind: 'code', message: code };
  return {
    kind: 'other',
    message: fieldMessage(response?.data, 'authorizer_id') || getApiErrorMessage(err, 'No se pudo revertir el pago.'),
  };
}

function Fila({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function capitalizar(texto: string): string {
  return texto ? texto[0].toUpperCase() + texto.slice(1) : texto;
}

/**
 * Revertir un pago (modal `pay-modal` del prototipo): motivo obligatorio y el código de 6
 * dígitos del dueño o un administrador con verificación en dos pasos, aunque quien revierte
 * sea administrador.
 */
export function ReversePaymentDialog({
  open,
  onOpenChange,
  paymentId,
  customer,
  amount,
  onReversed,
  paymentNumber,
  balanceAntes,
  balanceDespues,
  cuotasLabel,
}: ReversePaymentDialogProps) {
  const can = useCan();
  const [reason, setReason] = useState('');
  const [authorizerId, setAuthorizerId] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<ReverseError | null>(null);
  const [authorizers, setAuthorizers] = useState<ReverseAuthorizer[] | null>(null);
  const [enviando, setEnviando] = useState(false);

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

  const reset = () => {
    setReason('');
    setAuthorizerId('');
    setCode('');
    setError(null);
  };

  const cambiarAbierto = (next: boolean) => {
    if (enviando) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const ready = !!reason.trim() && !!authorizerId && /^\d{6}$/.test(code) && !enviando;
  const sinAutorizadores = authorizers !== null && authorizers.length === 0 && !error;

  const confirmar = async () => {
    if (!ready) return;
    setError(null);
    setEnviando(true);
    try {
      await paymentsAPI.reversePayment(paymentId, reason.trim(), Number(authorizerId), code);
    } catch (err) {
      setError(reverseError(err));
      setCode('');
      setEnviando(false);
      return; // sigue abierto para reintentar
    }
    setEnviando(false);
    reset();
    onOpenChange(false);
    await onReversed();
  };

  const nombreAutoriza = authorizers?.find((a) => String(a.id) === authorizerId)?.full_name;
  const hayBalance = balanceAntes != null && balanceDespues != null;
  const hayMonto = amount !== undefined && amount !== null && amount !== '';

  return (
    <AlertDialog.Root open={open} onOpenChange={cambiarAbierto}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="cf-pay-modal__overlay" />
        <AlertDialog.Content className="cf-root cf-pay-modal" onEscapeKeyDown={(e) => enviando && e.preventDefault()}>
          <div className="cf-pay-modal__head">
            <div className="cf-pay-modal__eyebrow">Revertir pago</div>
            <AlertDialog.Title className="cf-pay-modal__title">
              {paymentNumber ? `¿Revertir ${paymentNumber}?` : '¿Revertir este pago?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="cf-pay-modal__desc">
              El pago se anulará y el balance del préstamo se recalculará. Esta acción no se puede deshacer.
            </AlertDialog.Description>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void confirmar();
            }}
          >
            <div className="cf-pay-modal__body">
              {hayBalance || cuotasLabel || hayMonto ? (
                <dl className="cf-dl cf-pay-modal__rows">
                  {hayMonto ? (
                    <Fila label={customer ? `Pago de ${customer}` : 'Monto del pago'}>
                      <span className="cf-mono">{formatMoney(amount, 'RD$ ')}</span>
                    </Fila>
                  ) : null}
                  {hayBalance ? (
                    <Fila label="Balance de capital tras este pago">
                      <span className="cf-mono">
                        <s className="pay-struck mr-2">{formatMoney(balanceDespues, '')}</s>
                        {formatMoney(balanceAntes, '')}
                      </span>
                    </Fila>
                  ) : null}
                  {cuotasLabel ? <Fila label={capitalizar(cuotasLabel)}>vuelve a quedar pendiente</Fila> : null}
                </dl>
              ) : null}

              <div className="cf-field mt-6">
                <label className="cf-label" htmlFor="reverse-reason">
                  Motivo (obligatorio)
                </label>
                <textarea
                  id="reverse-reason"
                  className="cf-input"
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Ej.: se registró en el préstamo equivocado"
                  aria-describedby="reverse-reason-hint"
                  required
                />
                <div id="reverse-reason-hint" className="cf-hint">
                  Queda en la bitácora del pago.
                </div>
              </div>

              <div className="cf-pay-auth">
                <div className="cf-pay-auth__title">
                  <Lock aria-hidden="true" />
                  Autorización del dueño o un administrador
                </div>
                <p className="cf-pay-auth__text">
                  Revertir siempre pide su código, aunque quien revierte sea administrador. Lo escribe la persona que
                  autoriza, desde su app autenticadora.
                </p>

                <div className="cf-field mt-5">
                  <label className="cf-label" htmlFor="reverse-authorizer">
                    Autoriza
                  </label>
                  <select
                    id="reverse-authorizer"
                    className="cf-select-line"
                    value={authorizerId}
                    onChange={(e) => {
                      setAuthorizerId(e.target.value);
                      if (error?.kind === 'lock') setError(null);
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
                      Ningún dueño o administrador tiene la verificación en dos pasos activa.{' '}
                      {can('team.view') ? (
                        <Link href="/users" className="cf-pay-auth__link">
                          Actívala desde Equipo
                        </Link>
                      ) : (
                        'Pídele al dueño que la active.'
                      )}
                    </p>
                  ) : null}
                </div>

                <div className="cf-field cf-pay-otp mt-5">
                  <span className="cf-label" id="reverse-code-label">
                    Código de 6 dígitos
                  </span>
                  <div
                    role="group"
                    aria-labelledby="reverse-code-label"
                    aria-describedby={error?.kind === 'code' ? CODE_ERROR_ID : error?.kind === 'lock' ? LOCK_ID : undefined}
                  >
                    <OtpInput value={code} onChange={setCode} disabled={enviando} invalid={error?.kind === 'code'} />
                  </div>
                </div>

                {error?.kind === 'code' ? (
                  <p id={CODE_ERROR_ID} role="alert" className="cf-alert-flame mt-4">
                    <span>
                      {error.message}
                      {nombreAutoriza ? ` Si se acaban, la autorización de ${nombreAutoriza} se bloquea 15 minutos.` : ''}
                    </span>
                  </p>
                ) : null}
                {error?.kind === 'lock' ? (
                  <div id={LOCK_ID} role="alert" className="cf-alert-flame mt-4">
                    <Lock aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      <strong className="font-medium">Autorización bloqueada.</strong> {error.message}
                    </span>
                  </div>
                ) : null}
              </div>

              {error?.kind === 'other' ? (
                <p role="alert" className="cf-error">
                  {error.message}
                </p>
              ) : null}
            </div>

            <div className="cf-pay-modal__foot">
              <AlertDialog.Cancel className="cf-btn cf-btn--secondary" disabled={enviando}>
                Cancelar
              </AlertDialog.Cancel>
              <button type="submit" className="cf-btn cf-btn--destructive" disabled={!ready}>
                {enviando ? 'Revirtiendo…' : 'Autorizar y revertir'}
              </button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
