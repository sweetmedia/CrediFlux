import { describe, expect, it } from 'vitest';
import { canonItems } from './fixtures';
import { checkTramos, compareRows, cuotaBase, entriesFromItems, formatDiff, linesBody, linesFromItems, pendingCuotas, pendingTotalCents, replanBlockReason } from '@/lib/constructora/replan';

describe('checkTramos', () => {
  it('3 × 300.00 y el resto: cuerpo con el último sin monto', () => {
    const r = checkTramos([{ count: '3', amount: '300' }, { count: '', amount: '' }], 35, 1791430);
    expect(r.error).toBeNull();
    expect(r.body).toEqual({ tramos: [{ count: 3, amount: '300.00' }, { count: 32, amount: null }] });
    expect(r.counts).toEqual([3, 32]);
  });

  it.each([
    [[{ count: '', amount: '300' }, { count: '', amount: '' }], /número de cuotas/],
    [[{ count: '3', amount: '' }, { count: '', amount: '' }], /necesita su cuota/],
    [[{ count: '3', amount: '300.001' }, { count: '', amount: '' }], /necesita su cuota/],
    [[{ count: '35', amount: '300' }, { count: '', amount: '' }], /pasan de las 35 cuotas/],
    [[{ count: '34', amount: '600' }, { count: '', amount: '' }], /cubren todo lo pendiente/],
  ])('rechaza %j', (rows, error) => {
    const r = checkTramos(rows, 35, 1791430);
    expect(r.body).toBeNull();
    expect(r.error).toMatch(error);
  });
});

describe('plan de la venta', () => {
  it('lo pendiente excluye la entrega y las cuotas van por fecha', () => {
    const items = canonItems();
    expect(pendingTotalCents(items)).toBe(1791430);
    expect(pendingCuotas(items)).toHaveLength(35);
    expect(linesFromItems(items)).toHaveLength(35);
    expect(linesFromItems(items)[0]).toEqual({ kind: 'cuota', due_date: '2026-03-30', amount: '511.84' });
  });

  it('un ítem parcial entra por lo que le falta', () => {
    const items = canonItems().map((i) => (i.order === 9 ? { ...i, paid_amount: '200.00', pending: '311.84', status: 'parcial' as const } : i));
    expect(linesFromItems(items)[0].amount).toBe('311.84');
    expect(pendingTotalCents(items)).toBe(1791430 - 20000);
  });

  it('linesBody sólo con un plan que cuadra', () => {
    const lines = linesFromItems(canonItems());
    expect(linesBody(lines, '17914.30')?.lines).toHaveLength(35);
    expect(linesBody(lines, '17914.31')).toBeNull();
  });

  it('replanBlockReason por estado', () => {
    const items = canonItems();
    expect(replanBlockReason({ status: 'activa', items })).toBeNull();
    expect(replanBlockReason({ status: 'entregada', items })).toMatch(/entregada/);
    expect(replanBlockReason({ status: 'activa', items: items.map((i) => ({ ...i, pending: '0.00' })) })).toMatch(/saldado/);
  });
});

describe('compareRows', () => {
  it('agrupa por tandas del mismo monto y numera las cuotas', () => {
    const items = canonItems();
    const before = entriesFromItems(items);
    expect(cuotaBase(items)).toEqual({ before: 5, after: 5 });
    const rows = compareRows(before, before, cuotaBase(items));
    expect(rows).toEqual([{ slot: 'Cuotas', before: ['Cuotas 6 a 39 · 34 × 511.84', 'Cuota 40 · 511.74'], after: ['Cuotas 6 a 39 · 34 × 511.84', 'Cuota 40 · 511.74'] }]);
    // Con formato de moneda, cada monto lleva su símbolo.
    const usd = compareRows(before, before, cuotaBase(items), (a) => `US$ ${a}`);
    expect(usd[0].before).toEqual(['Cuotas 6 a 39 · 34 × US$ 511.84', 'Cuota 40 · US$ 511.74']);
  });

  it('formatDiff lleva signo y moneda', () => {
    const fmt = (a: string) => `US$ ${a}`;
    expect([formatDiff(0, fmt), formatDiff(1000, fmt), formatDiff(-1000, fmt)]).toEqual(['0.00', '+US$ 10.00', 'US$ -10.00']);
  });
});
