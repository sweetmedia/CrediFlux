import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { KpiStrip, type KpiItem } from '@/components/constructora/KpiStrip';

const cifras = (n: number): KpiItem[] => Array.from({ length: n }, (_, i) => ({ label: `Cifra ${i + 1}`, value: i }));

describe('KpiStrip de Constructora', () => {
  it('hasta cuatro cifras van en una sola fila', () => {
    const { container } = render(<KpiStrip items={cifras(4)} />);
    expect(container.querySelector('.cf-kpi-strip')).toHaveAttribute('data-per-row', '4');
  });

  it('con más de cuatro parte en filas de tres para que los montos no se pisen', () => {
    const { container } = render(<KpiStrip items={cifras(6)} />);
    const strip = container.querySelector<HTMLElement>('.cf-kpi-strip')!;
    expect(strip).toHaveAttribute('data-per-row', '3');
    expect(strip.style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))');
  });
});
