import { useMemo, useState } from 'react';
import { useActiveCashSessions, useBankAccounts, useTodayRate } from '@/hooks/useConstructora';
import { localIsoDate } from '@/lib/constructora/dates';
import { convertPreview, fromCents, toCents } from '@/lib/constructora/money';
import {
  normalizeRate, paymentShortcuts, parseAmount, prefilledRate, previewAllocation, validateVoucher,
} from '@/lib/constructora/payment';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import type {
  ConstructoraRules, Currency, PaymentDestination, PaymentMethod, RegisterPaymentBody, SaleDetail,
} from '@/types/constructora';

export interface PaymentDraft {
  currency: Currency;
  amount: string;
  /** Lo que escribió el usuario en la tasa; `null` = la precargada del día. */
  rateInput: string | null;
  method: PaymentMethod;
  bankAccount: string;
  reference: string;
  date: string;
  mode: 'oldest' | 'manual';
  /** Ítems elegidos a mano, en el orden de elección. */
  chosen: string[];
  voucher: File | null;
}

/**
 * Estado del formulario de pago y todo lo que se deduce de él (moneda del pago, tasa, equivalente,
 * reparto, qué impide registrar). Es vista previa en centavos enteros: lo que vale lo devuelve el servidor.
 */
export function usePaymentModel(sale: SaleDetail, rules: ConstructoraRules) {
  const can = useCan();
  const { user } = useAuth();
  const [todayIso] = useState(() => localIsoDate(Date.now()));

  // Monedas que se ofrecen: la de la venta siempre, más las que el tenant acepta.
  const offered = useMemo<Currency[]>(
    () => (['USD', 'DOP'] as Currency[]).filter((c) => c === sale.currency || rules.accepted_currencies.includes(c)),
    [sale.currency, rules.accepted_currencies],
  );
  const cashAvailable = offered.includes('DOP');

  const [draft, setDraftState] = useState<PaymentDraft>({
    currency: sale.currency, amount: '', rateInput: null, method: 'transfer', bankAccount: '', reference: '',
    date: todayIso, mode: rules.allocate_oldest_first ? 'oldest' : 'manual', chosen: [], voucher: null,
  });
  const set = (patch: Partial<PaymentDraft>) => setDraftState((d) => ({ ...d, ...patch }));

  const cash = draft.method === 'cash';
  const currency: Currency = cash ? 'DOP' : draft.currency;
  const destination: PaymentDestination = cash ? 'caja' : 'banco';
  const sameCurrency = currency === sale.currency;
  const mode = rules.allocate_oldest_first ? draft.mode : 'manual';

  const setCurrency = (next: Currency) => set({ currency: next, rateInput: null, bankAccount: '' });
  const setMethod = (method: PaymentMethod) =>
    set(method === 'cash' ? { method, currency: 'DOP', rateInput: null, bankAccount: '' } : { method });

  // --- Tasa (F4/F5) ---
  // La tasa de referencia es la de la fecha del pago (el servidor compara con `rate_for(date)`); sin cambiar la fecha, la de hoy.
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(draft.date) && draft.date <= todayIso;
  const todayQ = useTodayRate(dateValid && draft.date !== todayIso ? draft.date : undefined);
  const todayRate = todayQ.data?.rate ?? null;
  const side = todayRate?.side ?? rules.rate_side;
  const prefill = prefilledRate(todayRate, currency, rules.rate_side);
  const rateText = draft.rateInput ?? prefill ?? '';
  const rateValue = normalizeRate(rateText);
  const canOverride = can('constructora.rate.override');
  const rateInvalid = draft.rateInput !== null && draft.rateInput.trim() !== '' && !rateValue;
  const rateEdited = draft.rateInput !== null && rateValue !== (prefill ? normalizeRate(prefill) : null);
  const manualMissing = !sameCurrency && side === 'manual' && !todayQ.isLoading && !todayRate;
  const rateMissing = !sameCurrency && !todayQ.isLoading && !prefill && !(canOverride && !manualMissing);
  const rateReadOnly = !canOverride;
  const rateLoading = !sameCurrency && todayQ.isLoading;
  // El crédito lo decide el servidor en `today/` (sólo viene con la tasa de Divisa); una tasa escrita a mano no se le atribuye.
  const credit = !sameCurrency && todayRate?.credit && !rateEdited ? todayRate.credit : null;

  // --- Monto ---
  const amount = parseAmount(draft.amount);
  const amountCents = amount ? toCents(amount) : 0;
  const convertedText = amount && !sameCurrency && rateValue ? convertPreview(amount, currency, sale.currency, rateValue) : '';
  const convertedCents = amount ? (sameCurrency ? amountCents : toCents(convertedText)) : 0;
  const pendingCents = toCents(sale.pending_total);
  const excess = convertedCents > pendingCents;

  const shortcuts = useMemo(() => paymentShortcuts(sale.items, sale.pending_total, todayIso), [sale.items, sale.pending_total, todayIso]);
  const shortcutAmount = (cents: number): string | null => {
    if (sameCurrency) return fromCents(cents);
    return rateValue ? convertPreview(fromCents(cents), sale.currency, currency, rateValue) : null;
  };

  // --- Reparto ---
  const allocation = useMemo(
    () => previewAllocation(sale.items, convertedCents, mode === 'manual' ? draft.chosen : []),
    [sale.items, convertedCents, mode, draft.chosen],
  );
  const toggleItem = (id: string) =>
    set({ chosen: draft.chosen.includes(id) ? draft.chosen.filter((c) => c !== id) : [...draft.chosen, id] });

  // --- Dónde entra ---
  const accounts = useBankAccounts({ active: true }, { enabled: !cash });
  const sessions = useActiveCashSessions({ enabled: cash });
  const ownId = user?.id;
  const open = sessions.data ?? [];
  // Igual que `find_open_session`: el turno propio, o el único abierto.
  const hasSession = open.some((s) => String(s.cashier) === String(ownId)) || open.length === 1;
  // Sin poder ver los turnos (403) o con un error de red no se bloquea: decide el servidor (`sin_turno`).
  const sessionMissing = cash && !sessions.isLoading && !sessions.error && !hasSession;

  const dateError = !draft.date ? 'Indica la fecha del pago.' : draft.date > todayIso ? 'La fecha del pago no puede ser futura.' : '';
  const voucherError = draft.voucher ? validateVoucher(draft.voucher) : null;

  const blockers: string[] = [];
  if (!amount) blockers.push('amount');
  if (excess) blockers.push('excess');
  if (!sameCurrency && (rateLoading || !rateValue || manualMissing || rateMissing)) blockers.push('rate');
  if (cash && (sessionMissing || sessions.isLoading)) blockers.push('session');
  if (!cash && !draft.bankAccount) blockers.push('account');
  if (dateError) blockers.push('date');
  if (voucherError) blockers.push('voucher');
  if (mode === 'manual' && draft.chosen.length === 0) blockers.push('items');

  function buildBody(): RegisterPaymentBody {
    return {
      amount: amount as string,
      currency,
      method: draft.method,
      destination,
      ...(draft.date !== todayIso ? { date: draft.date } : {}),
      ...(!cash && draft.bankAccount ? { bank_account: draft.bankAccount } : {}),
      ...(draft.reference.trim() ? { reference: draft.reference.trim() } : {}),
      ...(!sameCurrency && rateValue ? { rate: rateValue } : {}),
      ...(mode === 'manual' ? { item_ids: draft.chosen } : {}),
    };
  }

  return {
    sale, rules, draft, set, todayIso, offered, cashAvailable, cash, currency, destination, sameCurrency, mode,
    setCurrency, setMethod,
    rate: { text: rateText, value: rateValue, prefill, today: todayRate, side, edited: rateEdited, invalid: rateInvalid, readOnly: rateReadOnly, canOverride, manualMissing, missing: rateMissing, loading: rateLoading, credit, error: todayQ.error },
    amount, amountCents, convertedText, convertedCents, pendingCents, excess, shortcuts, shortcutAmount,
    allocation, toggleItem,
    accounts, sessions, sessionMissing, dateError, voucherError, blockers,
    canSubmit: blockers.length === 0,
    buildBody,
  };
}

export type PaymentModel = ReturnType<typeof usePaymentModel>;
