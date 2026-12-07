import { BankAccountSelect } from '@/components/constructora/BankAccountSelect';
import { FieldRow } from '@/components/constructora/FieldRow';
import { METHOD_LABELS } from '@/lib/constructora/labels';
import { forbiddenMessage } from '@/lib/constructora/errors';
import { currencySymbol } from '@/lib/constructora/money';
import Link from '@/lib/navigation/link';
import type { PaymentMethod } from '@/types/constructora';
import { VoucherField } from './VoucherField';
import type { PaymentModel } from './usePaymentModel';

const METHODS: { value: PaymentMethod; hint: string }[] = [
  { value: 'cash', hint: 'en oficina' },
  { value: 'transfer', hint: 'depósito o ACH' },
  { value: 'deposit', hint: 'a la cuenta' },
  { value: 'zelle', hint: 'desde EE.UU.' },
  { value: 'check', hint: 'se confirma al cobrar' },
  { value: 'card', hint: 'tarjeta' },
];

/** Bloque 2: método, destino (caja o banco), cuenta, referencia, fecha y comprobante. */
export function MethodBlock({ m, fieldErrors }: { m: PaymentModel; fieldErrors: Partial<Record<'bank_account' | 'reference' | 'date' | 'voucher', string>> }) {
  const { draft } = m;
  const accountsError = m.accounts.error ? (forbiddenMessage(m.accounts.error, 'cashbox.view', 'las cuentas de banco') ?? 'No se pudieron cargar las cuentas de banco.') : undefined;
  return (
    <section className="cf-sec" aria-labelledby="pay-b2">
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">02</div><h2 id="pay-b2" className="cf-sec__title">Cómo entró y a dónde</h2>
        <p className="cf-sec__desc">El efectivo entra a la caja abierta. Transferencia, depósito, Zelle y cheque entran a una cuenta de banco.</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Método">
        {METHODS.map(({ value, hint }) => {
          const disabled = value === 'cash' && !m.cashAvailable;
          const on = draft.method === value;
          return (
            <label key={value} className={`cf-card flex cursor-pointer flex-col gap-1 ${on ? 'on' : ''} ${disabled ? 'opacity-50' : ''}`}>
              <input type="radio" name="pay-method" className="sr-only" value={value} checked={on} disabled={disabled} onChange={() => m.setMethod(value)} />
              <span className="text-[13px] font-medium text-forest-900">{METHOD_LABELS[value]}</span>
              <span className="text-[11px] text-sage-600">{disabled ? 'esta constructora no recibe RD$' : hint}</span>
            </label>
          );
        })}
      </div>

      <div className="mt-6 cf-field">
        <span className="cf-label">Entra a</span>
        {m.cash ? (
          <p className="text-[13px] text-forest-900" data-testid="destination">
            Caja <span className="text-sage-600">· el efectivo entra al turno de caja abierto</span>
          </p>
        ) : (
          <p className="text-[13px] text-forest-900" data-testid="destination">
            Cuenta de banco <span className="text-sage-600">· queda «por confirmar» hasta verlo en el banco</span>
          </p>
        )}
        {m.cash && m.sessionMissing && (
          <p className="mt-2 text-[13px] text-flame-700" role="alert">
            No hay un turno de caja abierto para recibir el efectivo. <Link href="/cashbox" className="underline">Abrir turno en Caja</Link>
          </p>
        )}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-x-8 gap-y-6 sm:grid-cols-3">
        {!m.cash && (
          <BankAccountSelect
            accounts={m.accounts.data} loading={m.accounts.isLoading} loadError={accountsError} currency={m.currency}
            value={draft.bankAccount} onChange={(id) => m.set({ bankAccount: id })} error={fieldErrors.bank_account}
          />
        )}
        <FieldRow id="pay-ref" label="Referencia" error={fieldErrors.reference}>
          {(p) => <input {...p} className="cf-input cf-input--mono" maxLength={100} value={draft.reference} onChange={(e) => m.set({ reference: e.target.value })} placeholder={m.cash ? 'Opcional' : 'Ej.: TRF 8840215537'} />}
        </FieldRow>
        <FieldRow id="pay-date" label="Fecha del pago" error={m.dateError || fieldErrors.date} hint={m.cash ? undefined : 'La fecha en el banco'}>
          {(p) => <input {...p} type="date" className="cf-input cf-input--mono" max={m.todayIso} value={draft.date} onChange={(e) => m.set({ date: e.target.value })} />}
        </FieldRow>
      </div>

      <VoucherField file={draft.voucher} onChange={(voucher) => m.set({ voucher })} error={m.voucherError ?? fieldErrors.voucher} hint={`Foto o PDF del comprobante (${currencySymbol(m.currency)})`} />
    </section>
  );
}
