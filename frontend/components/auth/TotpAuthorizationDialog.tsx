import { useEffect, useId, useState } from 'react';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { getApiErrorMessage } from '@/lib/api/client';
import { paymentsAPI, type ReverseAuthorizer } from '@/lib/api/loans';

interface TotpAuthorizationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel: string;
  /**
   * Hace la acción con la autorización. Si rechaza, el diálogo sigue abierto, muestra el error
   * y borra el código; si resuelve, se cierra solo.
   */
  onSubmit: (reason: string, authorizerId: number, code: string) => Promise<void>;
  /** Tras una acción correcta, ya reiniciado el formulario (p. ej. refrescar la pantalla). */
  onSuccess?: () => void | Promise<void>;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  /** Motivo con el que arranca el campo (editable); al cerrar vuelve a él. */
  initialReason?: string;
  /** Sin campo de motivo (la acción no lo usa): sólo autorizador y código; `onSubmit` recibe ''. */
  hideReason?: boolean;
  /** Mensaje si el error no trae nada que mostrar. */
  errorFallback?: string;
  /** Resumen de lo afectado que muestra el diálogo (cliente y monto). */
  customer?: string | null;
  amount?: number | string | null;
  variant?: 'default' | 'destructive';
}

/** Primer mensaje de un campo de error de DRF (`{"code": ["..."]}`). */
function fieldMessage(data: unknown, field: string): string | null {
  if (!data || typeof data !== 'object') return null;
  const value = (data as Record<string, unknown>)[field];
  if (Array.isArray(value) && value.length) return String(value[0]);
  // `code` como texto es un código de máquina («sin_turno»), no un mensaje: lo explica `detail`.
  if (typeof value === 'string' && value && field !== 'code') return value;
  return null;
}

/**
 * Error de la autorización. `code` (intentos que quedan) y `authorizer_id` se leen aquí porque
 * `getApiErrorMessage` ignora la clave `code`; el resto (`detail` del 429 o del 403, red,
 * 5xx) lo resuelve y traduce `getApiErrorMessage`.
 */
function authorizationError(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
  return (
    fieldMessage(data, 'code') ||
    fieldMessage(data, 'authorizer_id') ||
    getApiErrorMessage(err, fallback)
  );
}

/**
 * Diálogo para una acción que autoriza el dueño o un administrador con 2FA: motivo, autorizador
 * y su código de 6 dígitos. Lo usan el reverso de pagos de préstamos y la anulación de pagos de
 * ventas; la acción misma llega por `onSubmit`.
 */
export function TotpAuthorizationDialog({
  open,
  onOpenChange,
  title,
  description = 'Lo autoriza el dueño o un administrador con su código de verificación.',
  confirmLabel,
  onSubmit,
  onSuccess,
  reasonLabel = 'Motivo',
  reasonPlaceholder,
  initialReason = '',
  hideReason = false,
  errorFallback = 'No se pudo completar la acción',
  customer,
  amount,
  variant = 'destructive',
}: TotpAuthorizationDialogProps) {
  const uid = useId();
  const [reason, setReason] = useState(initialReason);
  const [authorizerId, setAuthorizerId] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [authorizers, setAuthorizers] = useState<ReverseAuthorizer[] | null>(null);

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
        setError(getApiErrorMessage(err, 'No se pudieron cargar los autorizadores'));
      });
    return () => {
      active = false;
    };
  }, [open]);

  const reset = () => {
    setReason(initialReason);
    setAuthorizerId('');
    setCode('');
    setError('');
  };

  const handleConfirm = async () => {
    setError('');
    try {
      await onSubmit(reason.trim(), Number(authorizerId), code);
    } catch (err) {
      setError(authorizationError(err, errorFallback));
      setCode('');
      return false; // el diálogo sigue abierto para reintentar
    }
    reset();
    await onSuccess?.();
  };

  const ready = (hideReason || !!reason.trim()) && !!authorizerId && /^\d{6}$/.test(code);
  const sinAutorizadores = authorizers !== null && authorizers.length === 0;
  const ids = { reason: `${uid}-reason`, authorizer: `${uid}-authorizer`, code: `${uid}-code`, error: `${uid}-error` };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
      title={title}
      description={description}
      customer={customer}
      amount={amount}
      confirmLabel={confirmLabel}
      variant={variant}
      confirmDisabled={!ready}
      onConfirm={handleConfirm}
    >
      <div className="space-y-4">
        {!hideReason && (
          <div className="space-y-2">
            <Label htmlFor={ids.reason}>
              {reasonLabel} <span className="font-normal text-fg-muted">(obligatorio)</span>
            </Label>
            <Textarea
              id={ids.reason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              placeholder={reasonPlaceholder}
            />
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor={ids.authorizer}>Autoriza</Label>
          <NativeSelect
            id={ids.authorizer}
            value={authorizerId}
            onChange={(e) => setAuthorizerId(e.target.value)}
            disabled={!authorizers || sinAutorizadores}
          >
            <option value="">{authorizers === null ? 'Cargando…' : 'Elige quién autoriza'}</option>
            {(authorizers || []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.full_name} · {a.role_label}
              </option>
            ))}
          </NativeSelect>
          {sinAutorizadores && !error && (
            <p className="text-sm text-fg-muted">
              Nadie puede autorizar todavía: el dueño o un administrador debe activar la verificación en dos pasos.
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor={ids.code}>Código de verificación del autorizador</Label>
          <Input
            id={ids.code}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="000000"
            className="font-mono tracking-widest"
            aria-describedby={error ? ids.error : undefined}
          />
        </div>

        {error && (
          <p id={ids.error} role="alert" className="text-sm text-danger-fg">
            {error}
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}
