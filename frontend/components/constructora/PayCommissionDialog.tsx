import { useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { TotpAuthorizationDialog } from '@/components/auth/TotpAuthorizationDialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { BankAccountSelect } from '@/components/constructora/BankAccountSelect';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { useBankAccounts, useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { currenciesOf } from '@/lib/constructora/commissions';
import { localIsoDate } from '@/lib/constructora/dates';
import { constructoraError, forbiddenMessage } from '@/lib/constructora/errors';
import { currencySymbol, formatMoneyIn, sumAmounts } from '@/lib/constructora/money';
import type {
  Commission, PayCommissionBody, PayCommissionsBatchResult, PaymentDestination, TotpAuthorization,
} from '@/types/constructora';

/** Lo que el servidor confirma de un pago (el de una comisión se arma con la fila). */
export type CommissionPayResult = Pick<PayCommissionsBatchResult, 'paid' | 'total' | 'currency'>;

interface PayCommissionDialogProps {
  /** Una comisión (pago individual) o varias de una misma moneda (lote). Todas `ganada`. */
  commissions: Commission[];
  /** `commission_pay_requires_totp`: tras llenar el pago pide quién autoriza y su código. */
  requiresTotp: boolean;
  /** Las reglas están cargadas ahora mismo: sin ellas no se confirma (el diálogo ya abierto no se cierra). */
  rulesReady: boolean;
  onPaid: (result: CommissionPayResult) => void;
  /** El lote ya no se puede pagar tal cual (alguna comisión dejó de estar ganada o no existe): cuántas, si el servidor lo dice. */
  onStale: (count: number | null) => void;
  onClose: () => void;
}

const STALE_BATCH = new Set(['no_ganada', 'no_existe']);

const dataOf = (err: unknown) => (err as { response?: { data?: Record<string, unknown> } } | null)?.response?.data ?? {};

/** Errores del paso del código (código mal escrito o errado, autorizador, bloqueo): se quedan en ese paso. */
function isAuthorizationError(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  const data = dataOf(err);
  return status === 429 || Array.isArray(data.code) || 'authorizer_id' in data;
}

const FIELDS = ['bank_account', 'date', 'reference', 'destination'] as const;

/**
 * Pagar una comisión o un lote: destino (caja sólo en RD$; US$ sólo por banco), cuenta de la moneda,
 * referencia y fecha. Con `commission_pay_requires_totp` el servidor pide `authorizer_id` + `code`: la
 * interfaz abre `TotpAuthorizationDialog` antes de mandar nada. El total se suma en centavos enteros.
 */
export function PayCommissionDialog({ commissions, requiresTotp, rulesReady, onPaid, onStale, onClose }: PayCommissionDialogProps) {
  const currencies = currenciesOf(commissions);
  const currency = currencies[0] ?? 'DOP';
  const mixed = currencies.length > 1;
  const batch = commissions.length > 1;
  const total = sumAmounts(commissions.map((c) => c.amount));
  const totalText = formatMoneyIn(total, currency);
  const cashAllowed = currency === 'DOP';

  const [destination, setDestination] = useState<PaymentDestination>(cashAllowed ? 'caja' : 'banco');
  const [account, setAccount] = useState('');
  const [reference, setReference] = useState('');
  const [today] = useState(() => localIsoDate(Date.now()));
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<(typeof FIELDS)[number], string>>>({});
  const [authorizing, setAuthorizing] = useState(false);
  const inFlight = useRef(false);
  // Al volver del paso del código al formulario, el cierre del diálogo del código no cierra todo.
  const keepOpen = useRef(false);

  const bank = destination === 'banco';
  const accounts = useBankAccounts({ active: true }, { enabled: bank });
  const pay = useConstructoraMutation(async (vars: { body: PayCommissionBody; authorization?: TotpAuthorization }) => {
    const body = { ...vars.body, ...vars.authorization };
    if (!batch) {
      const done = await constructoraAPI.payCommission(commissions[0].id, body);
      return { paid: 1, total: done.amount, currency: done.currency } satisfies CommissionPayResult;
    }
    const done = await constructoraAPI.payCommissionsBatch({ ...body, ids: commissions.map((c) => c.id) });
    return { paid: done.paid, total: done.total, currency: done.currency } satisfies CommissionPayResult;
  });

  const dateError = !date ? 'Indica la fecha del pago.' : date > today ? 'La fecha del pago no puede ser futura.' : '';
  const accountError = bank && !account ? 'Elige la cuenta de banco.' : '';
  const blocked = mixed || !!dateError || !!accountError;

  const body = (): PayCommissionBody => ({
    destination,
    ...(bank ? { bank_account: account } : {}),
    reference: reference.trim(),
    // Hoy y sin tocar: la fecha la pone el servidor (la del tenant), como en el pago de una venta.
    ...(date !== today ? { date } : {}),
  });

  /** Un error del pago: en el formulario, por el mismo camino con o sin código. */
  function showError(err: unknown) {
    const fields = fieldErrorsFrom(err, FIELDS);
    setFieldErrors(fields);
    if (Object.keys(fields).length === 0) setError(constructoraError(err, 'No se pudo pagar la comisión.'));
  }

  /** Devuelve normal cuando el paso del código ya no tiene nada que hacer (pagó, o el error se muestra en otro lado). */
  async function run(authorization?: TotpAuthorization) {
    try {
      const result = await pay.mutateAsync({ body: body(), authorization });
      onPaid(result);
    } catch (err) {
      const code = dataOf(err).code;
      if (batch && typeof code === 'string' && STALE_BATCH.has(code)) {
        const ids = dataOf(err).ids;
        onStale(Array.isArray(ids) ? ids.length : null);
        onClose();
        return;
      }
      if (authorization && !isAuthorizationError(err)) {
        // No es del código: se vuelve al formulario con el error y el diálogo del código se va sin cerrar todo.
        keepOpen.current = true;
        showError(err);
        setAuthorizing(false);
        return;
      }
      throw err;
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (blocked || !rulesReady || pay.isPending || inFlight.current) return;
    setError(null);
    setFieldErrors({});
    if (requiresTotp) {
      setAuthorizing(true);
      return;
    }
    inFlight.current = true;
    try {
      await run();
      onClose();
    } catch (err) {
      showError(err);
    } finally {
      inFlight.current = false;
    }
  }

  const title = batch ? `Pagar ${commissions.length} comisiones` : 'Pagar comisión';
  const who = batch
    ? [...new Set(commissions.map((c) => c.seller_name))].join(', ')
    : `${commissions[0].seller_name} · venta ${commissions[0].sale_number}`;

  if (authorizing) {
    return (
      <TotpAuthorizationDialog
        open
        onOpenChange={(open) => {
          if (open) return;
          if (keepOpen.current) keepOpen.current = false;
          else onClose();
        }}
        title={title}
        description={`${who}. Sale ${totalText} ${bank ? 'de la cuenta de banco' : 'de la caja'}. Lo autoriza el dueño o un administrador con su código de verificación.`}
        confirmLabel={batch ? 'Pagar las comisiones' : 'Pagar'}
        hideReason
        errorFallback="No se pudo pagar la comisión."
        variant="default"
        onSubmit={(_reason, authorizerId, code) => run({ authorizer_id: authorizerId, code })}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pay.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{who}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {mixed && (
            <Alert variant="destructive" role="alert"><AlertDescription>La selección mezcla US$ y RD$: un lote lleva una sola moneda. Paga cada moneda por separado.</AlertDescription></Alert>
          )}
          <dl className="grid gap-2 rounded border border-forest-900/10 px-4 py-3 text-[14px]">
            <div className="flex justify-between gap-4"><dt className="text-sage-600">Comisiones</dt><dd data-testid="pay-count">{commissions.length}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-sage-600">Total a pagar</dt><dd className="font-mono font-medium tabular-nums" data-testid="pay-total">{mixed ? '—' : totalText}</dd></div>
          </dl>

          <div className="cf-field">
            <span className="cf-label" id="cp-dest-label">Sale de</span>
            <div className="flex flex-wrap gap-6" role="radiogroup" aria-labelledby="cp-dest-label">
              {cashAllowed && (
                <label className="flex items-center gap-2 text-[14px]">
                  <input type="radio" name="cp-dest" checked={destination === 'caja'} onChange={() => setDestination('caja')} /> Caja
                </label>
              )}
              <label className="flex items-center gap-2 text-[14px]">
                <input type="radio" name="cp-dest" checked={destination === 'banco'} onChange={() => setDestination('banco')} /> Banco
              </label>
            </div>
            <div className="cf-hint">
              {cashAllowed
                ? 'La caja entrega efectivo en RD$ del turno abierto; el banco, desde una cuenta en RD$.'
                : `Una comisión en ${currencySymbol(currency)} sólo sale de una cuenta de banco en ${currencySymbol(currency)}.`}
            </div>
            {fieldErrors.destination && <p className="cf-error" role="alert">{fieldErrors.destination}</p>}
          </div>

          {bank && (
            <BankAccountSelect
              id="cp-account"
              accounts={accounts.data}
              loading={accounts.isLoading}
              loadError={accounts.error ? (forbiddenMessage(accounts.error, 'cashbox.view', 'las cuentas de banco') ?? 'No se pudieron cargar las cuentas de banco.') : undefined}
              currency={currency}
              value={account}
              onChange={setAccount}
              error={fieldErrors.bank_account}
            />
          )}

          <FieldRow id="cp-reference" label="Referencia" hint="Opcional: número de transferencia, cheque o recibo." error={fieldErrors.reference}>
            {(p) => <input {...p} className="cf-input" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />}
          </FieldRow>
          <FieldRow id="cp-date" label="Fecha del pago" error={fieldErrors.date ?? (dateError || undefined)}>
            {(p) => <input {...p} type="date" className="cf-input" max={today} value={date} onChange={(e) => setDate(e.target.value)} />}
          </FieldRow>

          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={pay.isPending}>Cancelar</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={pay.isPending || blocked || !rulesReady}>
              {pay.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {requiresTotp ? 'Continuar' : batch ? `Pagar ${totalText}` : 'Pagar'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
