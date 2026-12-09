/**
 * Condonar mora (total o parcial, por cuota) y anular una condonación. Las dos piden motivo
 * y el código TOTP del dueño o un administrador (`AutorizacionTotp`, el mismo bloque del
 * reverso de pagos) y comparten su bloqueo de 15 minutos.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';

import { AutorizacionTotp, authError, fieldMessage, useAutorizacionTotp } from '@/components/payments/AutorizacionTotp';
import { fechaTabla, parseMoney } from '@/app/customers/new/schema';
import { loansAPI, type WaiveLateFeeResponse } from '@/lib/api/loans';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import { moraPendiente } from '@/lib/utils/late-fee';
import type { LateFeeWaiver } from '@/types';

/** Cuota con mora pendiente (= late_fee_amount − late_fee_paid − late_fee_waived). */
export interface CuotaConMora {
  schedule: string;
  numero: number;
  vence?: string | null;
  pendiente: number | string;
}

const centavos = (n: number) => Math.round(n * 100);
/** Decimales que escribió el usuario (sin comas ni espacios): «500.001» → 3. */
const decimales = (texto: string) => (texto.replace(/[,\s]/g, '').split('.')[1] ?? '').length;
/** Monto con el símbolo de la moneda del préstamo (DOP si no se conoce). */
const dinero = (n: number | string, moneda?: string | null) => formatMoney(n, `${simboloMoneda(moneda || 'DOP')} `);

/** Cuotas con mora pendiente > 0 a partir del cronograma del préstamo. */
export function cuotasConMora(
  schedules: { id: string; installment_number: number; status?: string; due_date?: string | null; late_fee_amount?: unknown; late_fee_paid?: unknown; late_fee_waived?: unknown }[],
): CuotaConMora[] {
  return schedules
    .filter((s) => s.status !== 'written_off')
    .sort((a, b) => a.installment_number - b.installment_number)
    .map((s) => {
      return { schedule: s.id, numero: s.installment_number, vence: s.due_date ?? null, pendiente: moraPendiente(s) };
    })
    .filter((c) => Number(c.pendiente) > 0);
}

function Motivo({
  id,
  value,
  onChange,
  error,
  placeholder,
  hint,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  placeholder: string;
  hint: string;
}) {
  const describedBy = [error ? `${id}-error` : null, `${id}-hint`].filter(Boolean).join(' ');
  return (
    <div className="cf-field mt-6">
      <label className="cf-label" htmlFor={id}>
        Motivo (obligatorio)
      </label>
      <textarea
        id={id}
        className="cf-input"
        rows={2}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        required
      />
      {error ? (
        <p id={`${id}-error`} className="cf-error">
          {error}
        </p>
      ) : null}
      <div id={`${id}-hint`} className="cf-hint">
        {hint}
      </div>
    </div>
  );
}

function Modal({
  open,
  onOpenChange,
  enviando,
  eyebrow,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  enviando: boolean;
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="cf-pay-modal__overlay" />
        <AlertDialog.Content className="cf-root cf-pay-modal" onEscapeKeyDown={(e) => enviando && e.preventDefault()}>
          <div className="cf-pay-modal__head">
            <div className="cf-pay-modal__eyebrow">{eyebrow}</div>
            <AlertDialog.Title className="cf-pay-modal__title">{title}</AlertDialog.Title>
            <AlertDialog.Description className="cf-pay-modal__desc">{description}</AlertDialog.Description>
          </div>
          {children}
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

// ------------------------------------------------------------------- condonar

interface WaiveLateFeeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loanId: string;
  loanNumber?: string | null;
  cuotas: CuotaConMora[];
  /** Moneda del préstamo (código ISO); DOP si no viene. */
  currency?: string | null;
  /** Tras condonar (el diálogo ya se cierra solo): refrescar préstamo, cronograma o vista previa. */
  onDone: (result: WaiveLateFeeResponse) => void | Promise<void>;
}

type Fila = { marcada: boolean; monto: string };
type ErrorCuota = { amount?: string; schedule?: string };

export function WaiveLateFeeDialog({ open, onOpenChange, loanId, loanNumber, cuotas, currency, onDone }: WaiveLateFeeDialogProps) {
  const rd = (n: number | string) => dinero(n, currency);
  const [filas, setFilas] = useState<Record<string, Fila>>({});
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [server, setServer] = useState<Record<string, ErrorCuota>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const auth = useAutorizacionTotp(open);

  // Al abrir: todas marcadas y por toda su mora pendiente.
  useEffect(() => {
    if (!open) return;
    setFilas(Object.fromEntries(cuotas.map((c) => [c.schedule, { marcada: true, monto: formatMoney(c.pendiente, '', 2) }])));
    // Sólo al abrir: un cronograma que se refresca no pisa lo que se está editando.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const local = useMemo(() => {
    const errores: Record<string, string> = {};
    let total = 0;
    let marcadas = 0;
    for (const c of cuotas) {
      const f = filas[c.schedule];
      if (!f?.marcada) continue;
      marcadas += 1;
      const n = parseMoney(f.monto);
      if (n !== undefined && decimales(f.monto) > 2) errores[c.schedule] = 'El monto admite hasta 2 decimales.';
      else if (n === undefined || n <= 0) errores[c.schedule] = 'Escribe un monto mayor que cero.';
      else if (centavos(n) > centavos(Number(c.pendiente))) errores[c.schedule] = `La mora pendiente de la cuota ${c.numero} es ${rd(c.pendiente)}.`;
      else total += centavos(n);
    }
    return { errores, total: total / 100, marcadas };
  }, [cuotas, filas]);

  const reset = () => {
    setReason('');
    setReasonError(null);
    setServer({});
    setGeneral(null);
    auth.reset();
  };

  const cambiarAbierto = (next: boolean) => {
    if (enviando) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const editar = (schedule: string, cambio: Partial<Fila>) => {
    setFilas((fs) => ({ ...fs, [schedule]: { ...fs[schedule], ...cambio } }));
    setServer((s) => {
      if (!s[schedule]) return s;
      const out = { ...s };
      delete out[schedule];
      return out;
    });
  };

  const ready =
    local.marcadas > 0 && Object.keys(local.errores).length === 0 && !!reason.trim() && auth.completa && !enviando;

  const confirmar = async () => {
    if (!ready) return;
    const enviadas = cuotas.filter((c) => filas[c.schedule]?.marcada);
    const items = enviadas.map((c) => ({ schedule: c.schedule, amount: parseMoney(filas[c.schedule].monto)!.toFixed(2) }));
    auth.setError(null);
    setGeneral(null);
    setReasonError(null);
    setServer({});
    setEnviando(true);
    let result: WaiveLateFeeResponse;
    try {
      result = await loansAPI.waiveLateFee(loanId, { items, reason: reason.trim(), authorizer_id: Number(auth.authorizerId), code: auth.code });
    } catch (err) {
      setEnviando(false);
      const data = (err as { response?: { data?: unknown } } | null)?.response?.data as Record<string, unknown> | undefined;
      // Montos y motivo se validan antes del código: el código sigue sirviendo.
      if (data && (data.items !== undefined || data.reason !== undefined)) {
        setReasonError(fieldMessage(data, 'reason'));
        if (Array.isArray(data.items)) {
          const porCuota: Record<string, ErrorCuota> = {};
          data.items.forEach((e, i) => {
            const c = enviadas[i];
            if (!c || !e || typeof e !== 'object') return;
            const amount = fieldMessage(e, 'amount');
            const schedule = fieldMessage(e, 'schedule');
            if (amount || schedule) porCuota[c.schedule] = { amount: amount ?? undefined, schedule: schedule ?? undefined };
          });
          setServer(porCuota);
          const suelto = data.items.find((e) => typeof e === 'string');
          if (suelto) setGeneral(String(suelto));
        }
        return;
      }
      auth.setError(authError(err, 'No se pudo condonar la mora.'));
      auth.setCode('');
      return; // sigue abierto para reintentar
    }
    setEnviando(false);
    reset();
    onOpenChange(false);
    await onDone(result);
  };

  return (
    <Modal
      open={open}
      onOpenChange={cambiarAbierto}
      enviando={enviando}
      eyebrow="Condonar mora"
      title={loanNumber ? `¿Condonar mora de ${loanNumber}?` : '¿Condonar mora?'}
      description="La mora condonada deja de cobrarse. Queda en la bitácora y se puede anular con la misma autorización."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void confirmar();
        }}
      >
        <div className="cf-pay-modal__body">
          <ul className="cf-waive-list" aria-label="Cuotas con mora pendiente">
            {cuotas.map((c) => {
              const f = filas[c.schedule] ?? { marcada: true, monto: '' };
              const error = f.marcada ? local.errores[c.schedule] ?? server[c.schedule]?.amount ?? server[c.schedule]?.schedule : undefined;
              const errorId = `waive-amount-${c.numero}-error`;
              return (
                <li key={c.schedule} className="cf-waive-row">
                  <label className="cf-check-label cf-waive-row__cuota">
                    <input
                      type="checkbox"
                      className="cf-checkbox"
                      checked={f.marcada}
                      disabled={enviando}
                      onChange={(e) => editar(c.schedule, { marcada: e.target.checked })}
                    />
                    Cuota {c.numero}
                  </label>
                  <span className="cf-waive-row__meta">
                    {c.vence ? `vence ${fechaTabla(c.vence)} · ` : ''}pendiente {rd(c.pendiente)}
                  </span>
                  <div className="cf-input-group cf-waive-row__amount">
                    <span className="cf-prefix" aria-hidden="true">
                      {simboloMoneda(currency || 'DOP')}
                    </span>
                    <input
                      className="cf-input cf-input--mono"
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label={`Monto a condonar de la cuota ${c.numero}`}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? errorId : undefined}
                      value={f.monto}
                      disabled={!f.marcada || enviando}
                      onChange={(e) => editar(c.schedule, { monto: e.target.value })}
                    />
                  </div>
                  {error ? (
                    <p id={errorId} className="cf-error cf-waive-row__error">
                      {error}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="cf-waive-total">
            <span>Total a condonar</span>
            <span className="cf-mono font-medium" data-testid="waive-total">
              {rd(local.total)}
            </span>
          </div>
          {general ? (
            <p role="alert" className="cf-error">
              {general}
            </p>
          ) : null}

          <Motivo
            id="waive-reason"
            value={reason}
            onChange={(v) => {
              setReason(v);
              setReasonError(null);
            }}
            error={reasonError}
            placeholder="Ej.: acuerdo de pago con el cliente"
            hint="Queda en la bitácora del préstamo."
          />

          <AutorizacionTotp auth={auth} idPrefix="waive" disabled={enviando}>
            Condonar siempre pide su código, aunque quien condona sea administrador. Lo escribe la persona que autoriza,
            desde su app autenticadora.
          </AutorizacionTotp>

          {auth.error?.kind === 'other' ? (
            <p role="alert" className="cf-error">
              {auth.error.message}
            </p>
          ) : null}
        </div>

        <div className="cf-pay-modal__foot">
          <AlertDialog.Cancel className="cf-btn cf-btn--secondary" disabled={enviando}>
            Cancelar
          </AlertDialog.Cancel>
          <button type="submit" className="cf-btn cf-btn--primary" disabled={!ready}>
            {enviando ? 'Condonando…' : `Autorizar y condonar${local.total > 0 ? ` ${rd(local.total)}` : ''}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// --------------------------------------------------------------------- anular

interface VoidLateFeeWaiverDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loanId: string;
  waiver: LateFeeWaiver | null;
  /** Moneda del préstamo (código ISO); DOP si no viene. */
  currency?: string | null;
  onDone: () => void | Promise<void>;
}

export function VoidLateFeeWaiverDialog({ open, onOpenChange, loanId, waiver, currency, onDone }: VoidLateFeeWaiverDialogProps) {
  const rd = (n: number | string) => dinero(n, currency);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const auth = useAutorizacionTotp(open);

  const reset = () => {
    setReason('');
    setReasonError(null);
    auth.reset();
  };

  const cambiarAbierto = (next: boolean) => {
    if (enviando) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const ready = !!waiver && !!reason.trim() && auth.completa && !enviando;

  const confirmar = async () => {
    if (!ready || !waiver) return;
    auth.setError(null);
    setReasonError(null);
    setEnviando(true);
    try {
      await loansAPI.voidLateFeeWaiver(loanId, waiver.id, { reason: reason.trim(), authorizer_id: Number(auth.authorizerId), code: auth.code });
    } catch (err) {
      setEnviando(false);
      const data = (err as { response?: { data?: unknown } } | null)?.response?.data;
      const motivo = fieldMessage(data, 'reason');
      if (motivo) {
        setReasonError(motivo);
        return;
      }
      auth.setError(authError(err, 'No se pudo anular la condonación.'));
      auth.setCode('');
      return;
    }
    setEnviando(false);
    reset();
    onOpenChange(false);
    await onDone();
  };

  return (
    <Modal
      open={open}
      onOpenChange={cambiarAbierto}
      enviando={enviando}
      eyebrow="Anular condonación"
      title={waiver ? `¿Anular la condonación de la cuota ${waiver.installment_number}?` : '¿Anular la condonación?'}
      description="La mora vuelve a quedar pendiente en la cuota. La condonación y su anulación quedan en la bitácora."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void confirmar();
        }}
      >
        <div className="cf-pay-modal__body">
          {waiver ? (
            <dl className="cf-dl cf-pay-modal__rows">
              <div>
                <dt>Mora condonada</dt>
                <dd className="cf-mono">{rd(waiver.amount)}</dd>
              </div>
              <div>
                <dt>Motivo</dt>
                <dd>{waiver.reason}</dd>
              </div>
              {waiver.authorized_by ? (
                <div>
                  <dt>Autorizó</dt>
                  <dd>{waiver.authorized_by.name}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}

          <Motivo
            id="void-waiver-reason"
            value={reason}
            onChange={(v) => {
              setReason(v);
              setReasonError(null);
            }}
            error={reasonError}
            placeholder="Ej.: se condonó por error"
            hint="Queda en la bitácora del préstamo."
          />

          <AutorizacionTotp auth={auth} idPrefix="void-waiver" disabled={enviando}>
            Anular también pide el código del dueño o un administrador. Lo escribe la persona que autoriza, desde su app
            autenticadora.
          </AutorizacionTotp>

          {auth.error?.kind === 'other' ? (
            <p role="alert" className="cf-error">
              {auth.error.message}
            </p>
          ) : null}
        </div>

        <div className="cf-pay-modal__foot">
          <AlertDialog.Cancel className="cf-btn cf-btn--secondary" disabled={enviando}>
            Cancelar
          </AlertDialog.Cancel>
          <button type="submit" className="cf-btn cf-btn--destructive" disabled={!ready}>
            {enviando ? 'Anulando…' : 'Autorizar y anular'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
