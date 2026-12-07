import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { abbreviatePrice, UnitMap } from '@/components/constructora/UnitMap';
import type { Building, Unit, UnitStatus } from '@/types/constructora';

const building: Building = { id: 'b1', project: 'p1', name: 'Ed. 1', floors: 6, created_at: '', updated_at: '' };

function unit(floor: number, pos: number, status: UnitStatus = 'disponible', price = '155000.00'): Unit {
  const number = `${floor}0${pos}`;
  return {
    id: `u${number}`, project: 'p1', building: 'b1', building_name: 'Ed. 1', floor, number,
    unit_type: 't1', unit_type_name: '2 hab', area_m2: '96.40', list_price: price, currency: 'USD',
    photo: null, floor_plan: null, effective_floor_plan: null, status, created_at: '', updated_at: '',
  };
}

const units24: Unit[] = [];
for (let floor = 1; floor <= 6; floor += 1) for (let pos = 1; pos <= 4; pos += 1) units24.push(unit(floor, pos));

describe('abbreviatePrice', () => {
  it('miles con un decimal y millones con dos; nunca «1000.0k»', () => {
    expect(abbreviatePrice('138900.00')).toBe('138.9k');
    expect(abbreviatePrice('155000.00')).toBe('155.0k');
    expect(abbreviatePrice('999949.99')).toBe('999.9k');
    expect(abbreviatePrice('999950.00')).toBe('1.00M');
    expect(abbreviatePrice('999999.99')).toBe('1.00M');
    expect(abbreviatePrice('1000000.00')).toBe('1.00M');
    expect(abbreviatePrice('1250000.00')).toBe('1.25M');
  });
});

describe('UnitMap', () => {
  it('pinta una rejilla de 6 filas por 4 con el piso 6 arriba', () => {
    const { container } = render(<UnitMap units={units24} buildings={[building]} onSelect={() => {}} />);
    const rows = Array.from(container.querySelectorAll('[data-floor]'));
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.getAttribute('data-floor'))).toEqual(['6', '5', '4', '3', '2', '1']);
    for (const row of rows) expect(within(row as HTMLElement).getAllByRole('button')).toHaveLength(4);
  });

  it('cada celda dice edificio, número, estado y precio con texto, y muestra el precio abreviado', () => {
    render(<UnitMap units={units24} buildings={[building]} onSelect={() => {}} />);
    const cell = screen.getByRole('button', { name: 'Ed. 1 · 601 · Disponible · US$ 155,000.00' });
    expect(cell).toHaveTextContent('155.0k');
    expect(cell).toHaveTextContent('Libre');
  });

  it('showPrice=false oculta el precio de la celda', () => {
    render(<UnitMap units={units24} buildings={[building]} onSelect={() => {}} showPrice={false} />);
    expect(screen.queryByText('155.0k')).not.toBeInTheDocument();
  });

  it('una unidad que selectable excluye no se elige y lleva aria-disabled; las demás sí', () => {
    const onSelect = vi.fn();
    const units = [unit(1, 1, 'vendida'), unit(1, 2)];
    render(
      <UnitMap units={units} buildings={[building]} onSelect={onSelect} selectable={(u) => u.status === 'disponible'} />,
    );
    const sold = screen.getByRole('button', { name: /101 · Vendida/ });
    expect(sold).toHaveAttribute('aria-disabled', 'true');
    expect(sold).toHaveTextContent('Vend.');
    fireEvent.click(sold);
    expect(onSelect).not.toHaveBeenCalled();
    const free = screen.getByRole('button', { name: /102 · Disponible/ });
    expect(free).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(free);
    expect(onSelect).toHaveBeenCalledWith(units[1]);
  });

  it('marca la celda elegida con aria-pressed y las celdas son botones (teclado)', () => {
    render(<UnitMap units={[unit(1, 1), unit(1, 2, 'bloqueada')]} buildings={[building]} selectedId="u101" onSelect={() => {}} />);
    expect(screen.getByRole('button', { name: /101 ·/ })).toHaveAttribute('aria-pressed', 'true');
    const blocked = screen.getByRole('button', { name: /102 · Bloqueada/ });
    expect(blocked).toHaveAttribute('aria-pressed', 'false');
    expect(blocked.tagName).toBe('BUTTON');
    expect(blocked).toHaveTextContent('Bloq.');
  });

  it('resume por edificio cuántas vendidas y libres hay', () => {
    render(<UnitMap units={[unit(1, 1, 'vendida'), unit(1, 2), unit(1, 3)]} buildings={[building]} onSelect={() => {}} />);
    expect(screen.getByText('1 vendida · 2 libres')).toBeInTheDocument();
  });
});
