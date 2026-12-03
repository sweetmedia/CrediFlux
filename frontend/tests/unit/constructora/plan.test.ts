import { describe, expect, it } from 'vitest';
import { daysOverdue, isOverdue, itemLabel, nextDue, overdueOf } from '@/lib/constructora/plan';
import type { PlanItem } from '@/types/constructora';
import { CANON_TODAY, canonItems } from './fixtures';

const byKind = (items: PlanItem[], kind: string) => items.filter((i) => i.kind === kind);

describe('itemLabel', () => {
  it('numera las cuotas por posición entre las cuotas, no por `order`', () => {
    const items = canonItems();
    const cuota6 = byKind(items, 'cuota')[5];
    expect(cuota6.order).toBe(9); // detrás de separación, firma y el pago extra
    expect(itemLabel(cuota6, 40, items)).toBe('Cuota 6 / 40');
    expect(itemLabel(byKind(items, 'cuota')[39], 40, items)).toBe('Cuota 40 / 40');
  });

  it('con sólo separación y firma delante, la cuota de order 8 es la 6', () => {
    const items = [
      { kind: 'separacion', order: 1 },
      { kind: 'firma', order: 2 },
      ...[3, 4, 5, 6, 7, 8, 9].map((order) => ({ kind: 'cuota', order })),
    ].map((i) => ({ ...i, id: `i${i.order}`, due_date: '2026-01-01', amount: '1.00', paid_amount: '0.00', pending: '1.00', status: 'pendiente' })) as PlanItem[];
    expect(itemLabel(items[7], 40, items)).toBe('Cuota 6 / 40');
  });

  it('nombra los demás tipos', () => {
    const items = canonItems();
    expect(itemLabel(byKind(items, 'separacion')[0], 40, items)).toBe('Separación');
    expect(itemLabel(byKind(items, 'firma')[0], 40, items)).toBe('Firma');
    expect(itemLabel(byKind(items, 'adicional')[0], 40, items)).toBe('Pago extra · nov 2025');
    expect(itemLabel(byKind(items, 'entrega')[0], 40, items)).toBe('Saldo a la entrega');
  });
});

describe('atrasos', () => {
  const items = canonItems();
  const cuota6 = byKind(items, 'cuota')[5];

  it('la cuota 6 está atrasada 11 días con hoy = 2026-04-10', () => {
    expect(isOverdue(cuota6, CANON_TODAY)).toBe(true);
    expect(daysOverdue(cuota6, CANON_TODAY)).toBe(11);
  });

  it('el día del vencimiento todavía no está atrasada', () => {
    expect(isOverdue(cuota6, '2026-03-30')).toBe(false);
    expect(daysOverdue(cuota6, '2026-03-30')).toBe(0);
  });

  it('una cuota pagada o parcial se evalúa por lo que falta', () => {
    expect(isOverdue(byKind(items, 'cuota')[0], CANON_TODAY)).toBe(false);
    const parcial = { ...cuota6, paid_amount: '500.00', pending: '11.84', status: 'parcial' as const };
    expect(isOverdue(parcial, CANON_TODAY)).toBe(true);
  });

  it('overdueOf cuenta y suma lo vencido', () => {
    expect(overdueOf(items, CANON_TODAY)).toEqual({ count: 1, amount: '511.84' });
    expect(overdueOf(items, '2026-03-01')).toEqual({ count: 0, amount: '0.00' });
  });

  it('un ítem `entrega` nunca cuenta como atrasado', () => {
    const entrega = byKind(items, 'entrega')[0];
    expect(isOverdue(entrega, '2030-01-01')).toBe(false);
    expect(overdueOf([entrega], '2030-01-01')).toEqual({ count: 0, amount: '0.00' });
    expect(nextDue([entrega], '2030-01-01')).toBeNull();
  });
});

describe('nextDue', () => {
  it('es el ítem cobrable pendiente más antiguo, aunque ya haya vencido', () => {
    const next = nextDue(canonItems(), CANON_TODAY);
    expect(next?.due_date).toBe('2026-03-30');
    expect(next?.kind).toBe('cuota');
  });

  it('sin pendientes cobrables es null', () => {
    const pagados = canonItems().map((i) => ({ ...i, paid_amount: i.amount, pending: '0.00', status: 'pagado' as const }));
    expect(nextDue(pagados, CANON_TODAY)).toBeNull();
  });
});
