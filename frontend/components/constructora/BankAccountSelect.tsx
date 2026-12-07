import { useEffect } from 'react';
import { FieldRow } from '@/components/constructora/FieldRow';
import { currencySymbol } from '@/lib/constructora/money';
import type { BankAccount, Currency } from '@/types/constructora';

interface BankAccountSelectProps {
  id?: string;
  /** Cuentas activas (todas las monedas); aquí se filtran por la moneda del pago. */
  accounts: BankAccount[] | undefined;
  loading?: boolean;
  /** Mensaje si no se pudieron leer las cuentas (p. ej. falta un permiso). */
  loadError?: string;
  currency: Currency;
  value: string;
  onChange: (id: string) => void;
  error?: string;
}

const label = (a: BankAccount) => `${a.bank_name}${a.name ? ` · ${a.name}` : ''} (${currencySymbol(a.currency)} ···${a.number_last4})`;

/** Cuenta de banco del pago: sólo las activas en la moneda del pago; con una sola, queda elegida. */
export function BankAccountSelect({ id = 'pay-account', accounts, loading, loadError, currency, value, onChange, error }: BankAccountSelectProps) {
  const matching = (accounts ?? []).filter((a) => a.is_active && a.currency === currency);
  const only = matching.length === 1 ? matching[0].id : null;
  const valid = matching.some((a) => a.id === value);

  useEffect(() => {
    if (loading || !accounts) return;
    if (!valid && value) onChange(only ?? '');
    else if (!value && only) onChange(only);
  }, [loading, accounts, valid, value, only, onChange]);

  const empty = !loading && !loadError && !!accounts && matching.length === 0;
  return (
    <FieldRow
      id={id} label="Cuenta"
      error={error ?? loadError}
      hint={empty ? `No hay cuentas en ${currencySymbol(currency)} — créala en Configuración` : 'Sólo cuentas en la moneda del pago'}
    >
      {(p) => (
        <select {...p} className="cf-select-line" value={valid ? value : ''} disabled={loading || matching.length === 0} onChange={(e) => onChange(e.target.value)}>
          <option value="">{loading ? 'Cargando…' : 'Elige la cuenta'}</option>
          {matching.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
        </select>
      )}
    </FieldRow>
  );
}
