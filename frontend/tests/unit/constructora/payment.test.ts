import { describe, expect, it } from 'vitest';
import {
  normalizeRate, parseAmount, paymentFormData, paymentShortcuts, prefilledRate, previewAllocation, validateVoucher,
} from '@/lib/constructora/payment';
import { fromCents, toCents } from '@/lib/constructora/money';
import { canonItems, CANON_TODAY } from './fixtures';
import type { TodayRate } from '@/types/constructora';

const rate = (over: Partial<NonNullable<TodayRate['rate']>> = {}): NonNullable<TodayRate['rate']> => ({
  buy: '61.1000', sell: '62.8500', date: '2026-04-09', source: 'bcrd', is_fallback: false, ...over,
});

describe('prefilledRate (F4: el lado lo manda la moneda del pago, o el ajuste del tenant)', () => {
  it('auto: RD$ usa la venta y US$ la compra', () => {
    expect(prefilledRate(rate(), 'DOP', 'auto')).toBe('62.8500');
    expect(prefilledRate(rate(), 'USD', 'auto')).toBe('61.1000');
  });
  it('sell/buy fijan el lado sea cual sea la moneda; `side` de la respuesta manda sobre el ajuste', () => {
    expect(prefilledRate(rate({ side: 'buy' }), 'DOP', 'auto')).toBe('61.1000');
    expect(prefilledRate(rate(), 'USD', 'sell')).toBe('62.8500');
  });
  it('manual se comporta como auto (sólo cambia de dónde sale la tasa)', () => {
    expect(prefilledRate(rate({ source: 'manual', side: 'manual' }), 'DOP', 'manual')).toBe('62.8500');
  });
  it('sin tasa del día es null', () => {
    expect(prefilledRate(null, 'DOP', 'auto')).toBeNull();
  });
});

describe('normalizeRate y parseAmount', () => {
  it('la tasa se manda con 4 decimales; inválida o con más de 4 es null', () => {
    expect(normalizeRate('62.85')).toBe('62.8500');
    expect(normalizeRate(' 62 ')).toBe('62.0000');
    expect(normalizeRate('62.85001')).toBeNull();
    expect(normalizeRate('0')).toBeNull();
    expect(normalizeRate('abc')).toBeNull();
    expect(normalizeRate('')).toBeNull();
  });
  it('la tasa del pago sigue la misma regla que la de Configuración (parseRate): coma decimal y tope de dígitos', () => {
    expect(normalizeRate('62,85')).toBe('62.8500');
    expect(normalizeRate('062.85')).toBe('62.8500');
    expect(normalizeRate('1,062.85')).toBeNull();
    expect(normalizeRate('62,8,5')).toBeNull();
    expect(normalizeRate('12345678')).toBe('12345678.0000');
    expect(normalizeRate('123456789')).toBeNull();
    expect(normalizeRate('0.0000')).toBeNull();
  });
  it('el monto acepta miles con coma, exige > 0 y 2 decimales como máximo', () => {
    expect(parseAmount('32,169.14')).toBe('32169.14');
    expect(parseAmount('600')).toBe('600.00');
    expect(parseAmount('0')).toBeNull();
    expect(parseAmount('10.123')).toBeNull();
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('-5')).toBeNull();
  });
  it('la coma sólo vale como separador de miles bien puesto: «100,50» no se registra como 10,050.00', () => {
    expect(parseAmount('100,50')).toBeNull();
    expect(parseAmount('1,00')).toBeNull();
    expect(parseAmount('1,000.50')).toBe('1000.50');
    expect(toCents(parseAmount('1,000.50') as string)).toBe(100050);
    expect(parseAmount('10,000')).toBe('10000.00');
    expect(toCents(parseAmount('10,000') as string)).toBe(1000000);
    expect(parseAmount('1,234,567.8')).toBe('1234567.80');
    expect(parseAmount('1234,567')).toBeNull();
    expect(parseAmount(',500')).toBeNull();
    expect(parseAmount('1,000,50')).toBeNull();
    expect(parseAmount('1000.50')).toBe('1000.50');
    expect(parseAmount(' 600. ')).toBe('600.00');
  });
});

describe('previewAllocation (centavos enteros; la cifra que vale es la del servidor)', () => {
  const items = canonItems();
  const row = (rows: ReturnType<typeof previewAllocation>['rows'], order: number) => rows.find((r) => r.item.order === order);

  it('1,023.68 cubre la cuota 6 y la 7', () => {
    const { rows, excess } = previewAllocation(items, toCents('1023.68'));
    expect(fromCents(row(rows, 9)!.applies)).toBe('511.84');
    expect(fromCents(row(rows, 10)!.applies)).toBe('511.84');
    expect(row(rows, 11)!.applies).toBe(0);
    expect(excess).toBe(0);
  });

  it('600.00 cubre la 6 y abona 88.16 a la 7 (queda 423.68)', () => {
    const { rows } = previewAllocation(items, toCents('600.00'));
    expect(fromCents(row(rows, 9)!.applies)).toBe('511.84');
    expect(fromCents(row(rows, 10)!.applies)).toBe('88.16');
    expect(fromCents(row(rows, 10)!.remaining)).toBe('423.68');
  });

  it('nunca toca la entrega ni lo ya pagado; el orden es fecha y luego plan', () => {
    const { rows } = previewAllocation(items, toCents('1.00'));
    expect(rows.some((r) => r.item.kind === 'entrega')).toBe(false);
    expect(rows[0].item.order).toBe(9);
  });

  it('lo elegido va primero, en el orden elegido, y lo que sobra sigue por fecha', () => {
    const { rows } = previewAllocation(items, toCents('700.00'), ['item-12', 'item-10']);
    expect(rows[0].item.id).toBe('item-12');
    expect(rows[1].item.id).toBe('item-10');
    expect(fromCents(rows[0].applies)).toBe('511.84');
    expect(fromCents(rows[1].applies)).toBe('188.16');
  });

  it('un monto mayor que lo pendiente deja un sobrante (el servidor lo rechaza con «excede»)', () => {
    const open = items.filter((i) => i.kind !== 'entrega').reduce((t, i) => t + toCents(i.pending), 0);
    expect(previewAllocation(items, open + 150).excess).toBe(150);
  });
});

describe('paymentShortcuts', () => {
  it('cuota atrasada, atrasada + próxima y todo el inicial, en la moneda de la venta', () => {
    const list = paymentShortcuts(canonItems(), '17914.30', CANON_TODAY);
    expect(list.map((s) => [s.label, fromCents(s.cents)])).toEqual([
      ['Cuota atrasada', '511.84'],
      ['Atrasada + próxima', '1023.68'],
      ['Todo el inicial', '17914.30'],
    ]);
  });
  it('sin atraso sólo ofrece el inicial; sin pendiente no ofrece nada', () => {
    const list = paymentShortcuts(canonItems(), '17914.30', '2026-03-01');
    expect(list.map((s) => s.label)).toEqual(['Todo el inicial']);
    expect(paymentShortcuts([], '0.00', CANON_TODAY)).toEqual([]);
  });
});

describe('validateVoucher (cliente: pdf/png/jpg/jpeg/webp, hasta 10 MB)', () => {
  const file = (name: string, size = 100) => {
    const f = new File(['x'], name);
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };
  it('acepta las extensiones del servidor', () => {
    for (const n of ['a.pdf', 'a.PNG', 'a.jpg', 'a.jpeg', 'a.webp']) expect(validateVoucher(file(n)), n).toBeNull();
  });
  it('rechaza otra extensión y lo que pasa de 10 MB', () => {
    expect(validateVoucher(file('a.docx'))).toMatch(/pdf, png, jpg, jpeg, webp/);
    expect(validateVoucher(file('a'))).toMatch(/pdf, png, jpg, jpeg, webp/);
    expect(validateVoucher(file('a.pdf', 10 * 1024 * 1024 + 1))).toMatch(/10 MB/);
    expect(validateVoucher(file('a.pdf', 10 * 1024 * 1024))).toBeNull();
  });
});

describe('paymentFormData (multipart: el servidor lee los campos como texto de formulario)', () => {
  it('cada campo es un texto, item_ids repite la clave y lo vacío no se manda', () => {
    const pdf = new File(['%PDF'], 'voucher.pdf', { type: 'application/pdf' });
    const form = paymentFormData({
      amount: '32169.14', currency: 'DOP', rate: '62.8500', method: 'transfer', destination: 'banco',
      bank_account: 'acc-1', reference: 'TRF 1', date: '2026-04-09', item_ids: ['i-2', 'i-1'],
    }, pdf);
    expect(form.get('amount')).toBe('32169.14');
    expect(form.get('rate')).toBe('62.8500');
    expect(form.get('bank_account')).toBe('acc-1');
    expect(form.getAll('item_ids')).toEqual(['i-2', 'i-1']);
    expect(form.get('voucher')).toBe(pdf);
    const sparse = paymentFormData({ amount: '1.00', currency: 'USD', method: 'cash', destination: 'caja', rate: null, bank_account: null, reference: '' }, pdf);
    expect([...sparse.keys()].sort()).toEqual(['amount', 'currency', 'destination', 'method', 'voucher']);
  });
});
