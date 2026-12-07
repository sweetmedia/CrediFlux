import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldRow, fieldErrorsFrom } from '@/components/constructora/FieldRow';
import { SettingsSection } from '@/components/constructora/settings/SettingsParts';
import { useBankAccounts, useConstructoraMutation } from '@/hooks/useConstructora';
import { bankAccountsAPI } from '@/lib/api/cashbox';
import { constructoraError, forbiddenMessage } from '@/lib/constructora/errors';
import { currencySymbol } from '@/lib/constructora/money';
import type { BankAccount, Currency } from '@/types/constructora';

const FIELDS = ['bank_name', 'name', 'number_last4', 'currency', 'is_active'] as const;
type Field = (typeof FIELDS)[number];
const accountLabel = (a: BankAccount) => `${a.bank_name}${a.name ? ` · ${a.name}` : ''}`;

/** Alta o edición de una cuenta; al editar sólo se manda lo que cambió. */
function AccountDialog({ account, onClose }: { account: BankAccount | null; onClose: () => void }) {
  const [values, setValues] = useState({
    bank_name: account?.bank_name ?? '', name: account?.name ?? '', number_last4: account?.number_last4 ?? '',
    currency: (account?.currency ?? 'DOP') as Currency, is_active: account?.is_active ?? true,
  });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const busy = useRef(false);
  const save = useConstructoraMutation((body: Partial<typeof values>) =>
    account ? bankAccountsAPI.update(account.id, body) : bankAccountsAPI.create(body as typeof values),
  );
  const set = <K extends Field>(key: K, value: (typeof values)[K]) => setValues((v) => ({ ...v, [key]: value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    const missing: typeof errors = {};
    if (!values.bank_name.trim()) missing.bank_name = 'Indica el banco.';
    if (!values.name.trim()) missing.name = 'Indica un nombre para reconocer la cuenta.';
    if (!/^\d{4}$/.test(values.number_last4)) missing.number_last4 = 'Deben ser exactamente 4 dígitos.';
    setErrors(missing);
    setGeneral(null);
    if (Object.keys(missing).length) return;
    const clean = { ...values, bank_name: values.bank_name.trim(), name: values.name.trim() };
    const body = account
      ? Object.fromEntries(FIELDS.filter((f) => clean[f] !== account[f]).map((f) => [f, clean[f]]))
      : clean;
    if (account && Object.keys(body).length === 0) { onClose(); return; }
    busy.current = true;
    save.mutate(body, {
      onSuccess: () => { toast.success(account ? 'Cuenta actualizada' : 'Cuenta creada'); onClose(); },
      onError: (err) => {
        const byField = fieldErrorsFrom(err, FIELDS);
        setErrors(byField);
        if (Object.keys(byField).length === 0) setGeneral(constructoraError(err, 'No se pudo guardar la cuenta.'));
      },
      onSettled: () => { busy.current = false; },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{account ? 'Editar cuenta' : 'Nueva cuenta'}</DialogTitle>
          <DialogDescription>Las cuentas reciben depósitos, transferencias y cheques. Una cuenta con movimientos no se borra: se desactiva.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-5">
          {general && <Alert variant="destructive" role="alert"><AlertDescription>{general}</AlertDescription></Alert>}
          <FieldRow id="bank-name" label="Banco" error={errors.bank_name}>
            {(p) => <input {...p} className="cf-input" value={values.bank_name} onChange={(e) => set('bank_name', e.target.value)} />}
          </FieldRow>
          <FieldRow id="bank-alias" label="Nombre de la cuenta" error={errors.name}>
            {(p) => <input {...p} className="cf-input" value={values.name} onChange={(e) => set('name', e.target.value)} />}
          </FieldRow>
          <div className="grid grid-cols-2 gap-4">
            <FieldRow id="bank-last4" label="Últimos 4 dígitos" error={errors.number_last4}>
              {(p) => <input {...p} inputMode="numeric" maxLength={4} className="cf-input cf-input--mono" value={values.number_last4} onChange={(e) => set('number_last4', e.target.value)} />}
            </FieldRow>
            <FieldRow id="bank-currency" label="Moneda" error={errors.currency}>
              {(p) => (
                <select {...p} className="cf-select-line" value={values.currency} onChange={(e) => set('currency', e.target.value as Currency)}>
                  <option value="DOP">RD$</option>
                  <option value="USD">US$</option>
                </select>
              )}
            </FieldRow>
          </div>
          <label className="cf-check-label">
            <input type="checkbox" className="cf-checkbox" checked={values.is_active} onChange={(e) => set('is_active', e.target.checked)} />
            Cuenta activa
          </label>
          {errors.is_active && <p className="cf-error" role="alert">{errors.is_active}</p>}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onClose} disabled={save.isPending}>Cancelar</button>
            <button type="submit" className="cf-btn cf-btn--primary" disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Guardar cuenta
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Cuentas de banco de la caja (`cashbox.registers`): donde entran los depósitos y transferencias de los compradores. */
export function BankAccountsSection() {
  const accountsQ = useBankAccounts();
  const [dialog, setDialog] = useState<{ account: BankAccount | null } | null>(null);

  const columns = useMemo<ColumnDef<BankAccount, unknown>[]>(() => [
    { id: 'bank', header: 'Banco', accessorFn: accountLabel, cell: ({ row: { original: a } }) => (
      <div><span className="block font-medium text-forest-900">{a.bank_name}</span>{a.name && <span className="cf-table__sub">{a.name}</span>}</div>
    ), meta: { type: 'text' } },
    { id: 'last4', header: 'Cuenta', accessorFn: (a) => a.number_last4, cell: ({ row }) => <span className="cf-mono">{`···${row.original.number_last4}`}</span>, meta: { type: 'text' } },
    { id: 'currency', header: 'Moneda', accessorFn: (a) => currencySymbol(a.currency), cell: ({ row }) => <span>{currencySymbol(row.original.currency)}</span>, meta: { type: 'text' } },
    { id: 'active', header: 'Estado', accessorFn: (a) => (a.is_active ? 'Activa' : 'Inactiva'), cell: ({ row }) => <span className={`cf-badge ${row.original.is_active ? 'cf-badge--activo' : 'cf-badge--inactivo'}`}>{row.original.is_active ? 'Activa' : 'Inactiva'}</span>, meta: { type: 'text' } },
    { id: 'actions', header: '', meta: { sortable: false }, cell: ({ row: { original: a } }) => (
      <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" aria-label={`Editar ${accountLabel(a)}`} onClick={() => setDialog({ account: a })}>Editar</button>
    ) },
  ], []);

  return (
    <SettingsSection
      id="cs-bancos" eyebrow="08 · Caja" title="Cuentas de banco"
      description="Donde se depositan los pagos de los compradores. Los dólares en billete entran como depósito a una cuenta en US$."
    >
      {!accountsQ.error && (
        <div className="mb-4 flex justify-end">
          <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setDialog({ account: null })}>Nueva cuenta</button>
        </div>
      )}
      {accountsQ.error ? (
        <p className="cf-error" role="alert">{forbiddenMessage(accountsQ.error, 'cashbox.view', 'las cuentas de banco') ?? 'No se pudieron cargar las cuentas.'}</p>
      ) : (
        <div className="relative overflow-x-auto">
          <DataTable columns={columns} data={accountsQ.data ?? []} initialSort={{ id: 'bank', desc: false }} empty={<span className="text-sage-600">{accountsQ.isLoading ? 'Cargando…' : 'Todavía no hay cuentas de banco.'}</span>} />
        </div>
      )}
      {dialog && <AccountDialog key={dialog.account?.id ?? 'new'} account={dialog.account} onClose={() => setDialog(null)} />}
    </SettingsSection>
  );
}
