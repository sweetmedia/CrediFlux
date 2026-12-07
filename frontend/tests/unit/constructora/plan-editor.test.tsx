import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PlanEditor } from '@/components/constructora/PlanEditor';
import { initialAmount, planBalance, type EditableLine } from '@/lib/constructora/sale-wizard';

const LINES: EditableLine[] = [
  { kind: 'separacion', due_date: '2026-04-10', amount: '1000.00' },
  { kind: 'firma', due_date: '2026-04-10', amount: '2000.00' },
  { kind: 'cuota', due_date: '2026-05-10', amount: '15236.75' },
  { kind: 'cuota', due_date: '2026-06-10', amount: '15236.75' },
];

function Harness({ initial = '33473.50', start = LINES }: { initial?: string; start?: EditableLine[] }) {
  const [lines, setLines] = useState(start);
  return <PlanEditor currency="USD" initial={initial} lines={lines} onChange={setLines} />;
}

describe('planBalance', () => {
  it('compara la suma con el inicial en centavos y pide fechas y montos completos', () => {
    expect(planBalance(LINES, '33473.50')).toMatchObject({ sumCents: 3347350, diffCents: 0, isBalanced: true });
    expect(planBalance(LINES, '33473.51')).toMatchObject({ diffCents: 1, isBalanced: false });
    const sinFecha = [...LINES.slice(0, 3), { kind: 'cuota', due_date: '', amount: '15236.75' }];
    expect(planBalance(sinFecha, '33473.50').isBalanced).toBe(false);
    expect(planBalance([{ kind: 'adicional', due_date: '2026-05-01', amount: '0.1' }, { kind: 'adicional', due_date: '2026-05-01', amount: '0.2' }], '0.30').isBalanced).toBe(true);
  });

  it('el inicial sale del precio y el porcentaje, medio hacia arriba a centavos', () => {
    expect(initialAmount('133894.00', '25.00')).toBe('33473.50');
    expect(initialAmount('100.05', '10.00')).toBe('10.01');
    expect(initialAmount('abc', '25')).toBe('0.00');
  });
});

describe('PlanEditor', () => {
  it('numera las cuotas entre sí y muestra Suma, Inicial y que cuadra', () => {
    render(<Harness />);
    expect(screen.getByText('Cuota 1 / 2')).toBeInTheDocument();
    expect(screen.getByText('Cuota 2 / 2')).toBeInTheDocument();
    expect(screen.getByText('Suma').nextSibling).toHaveTextContent('US$ 33,473.50');
    expect(screen.getByText('Inicial').nextSibling).toHaveTextContent('US$ 33,473.50');
    expect(screen.getByRole('status')).toHaveTextContent('Cuadra');
  });

  it('un monto distinto muestra la diferencia, y un pago extra se agrega y se quita', () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('Monto de Cuota 2 / 2'), { target: { value: '15236.70' } });
    expect(screen.getByRole('status')).toHaveTextContent('Faltan US$ 0.05');
    fireEvent.change(screen.getByLabelText('Monto de Cuota 2 / 2'), { target: { value: '15236.80' } });
    expect(screen.getByRole('status')).toHaveTextContent('Sobran US$ 0.05');

    fireEvent.click(screen.getByRole('button', { name: '+ Pago extra' }));
    expect(screen.getByLabelText('Monto de Pago extra')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar Pago extra' }));
    expect(screen.queryByLabelText('Monto de Pago extra')).not.toBeInTheDocument();
  });

  it('sólo los pagos extra se pueden quitar', () => {
    render(<Harness />);
    expect(screen.queryByRole('button', { name: /Quitar/ })).not.toBeInTheDocument();
  });
});
