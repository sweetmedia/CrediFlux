/** Cifras de la pantalla de comisiones. */
import type { KpiItem } from '@/components/constructora/KpiStrip';
import { currencySymbol, sumAmounts } from '@/lib/constructora/money';
import type { Commission, CommissionSummaryRow, Currency, SellerKind } from '@/types/constructora';

const CURRENCIES: Currency[] = ['USD', 'DOP'];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Cifras del resumen: un juego por moneda (nunca se suman US$ y RD$) y el conteo de vendedores. */
export function kpiSets(rows: CommissionSummaryRow[]): KpiItem[][] {
  const sellers = new Map<number, SellerKind>();
  for (const r of rows) sellers.set(r.seller, r.seller_kind);
  const externos = [...sellers.values()].filter((k) => k === 'externo').length;
  const oficina = sellers.size - externos;
  const vendors: KpiItem = {
    label: 'Vendedores',
    value: sellers.size,
    hint: `${plural(externos, 'externo', 'externos')} · ${oficina} de oficina`,
  };
  const present = CURRENCIES.filter((c) => rows.some((r) => r.currency === c));
  if (present.length === 0) {
    return [[
      { label: 'Ganadas por pagar', value: 0, hint: 'sin comisiones' },
      { label: 'Pendientes', value: 0, hint: 'sin comisiones' },
      { label: 'Pagadas', value: 0, hint: 'sin comisiones' },
      vendors,
    ]];
  }
  const several = present.length > 1;
  const sets: KpiItem[][] = present.map((currency): KpiItem[] => {
    const mine = rows.filter((r) => r.currency === currency);
    const total = (key: 'pendiente' | 'ganada' | 'pagada') => sumAmounts(mine.map((r) => r[key].amount));
    const count = (key: 'pendiente' | 'ganada' | 'pagada') => mine.reduce((n, r) => n + r[key].count, 0);
    const who = (key: 'pendiente' | 'ganada' | 'pagada') => mine.filter((r) => r[key].count > 0).length;
    const suffix = several ? ` · ${currencySymbol(currency)}` : '';
    return [
      { label: `Ganadas por pagar${suffix}`, value: total('ganada'), currency, hint: `${plural(count('ganada'), 'comisión', 'comisiones')} · ${plural(who('ganada'), 'vendedor', 'vendedores')}` },
      { label: `Pendientes${suffix}`, value: total('pendiente'), currency, hint: `${plural(count('pendiente'), 'comisión', 'comisiones')} · aún no se ganan` },
      { label: `Pagadas${suffix}`, value: total('pagada'), currency, hint: plural(count('pagada'), 'comisión', 'comisiones') },
    ];
  });
  sets[sets.length - 1].push(vendors);
  return sets;
}

/** Monedas distintas entre las comisiones: un lote lleva una sola. */
export function currenciesOf(commissions: Pick<Commission, 'currency'>[]): Currency[] {
  const found = new Set(commissions.map((c) => c.currency));
  return CURRENCIES.filter((c) => found.has(c));
}

/** «2 %» o «fijo»: el valor llega como «2.00». */
export function ruleLabel(c: Pick<Commission, 'kind' | 'value'>): string {
  if (c.kind === 'fijo') return 'fijo';
  const value = c.value.includes('.') ? c.value.replace(/0+$/, '').replace(/\.$/, '') : c.value;
  return `${value} %`;
}
