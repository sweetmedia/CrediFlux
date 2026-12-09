import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MontosPorMoneda } from '@/components/cf/MontosPorMoneda';

const useConfig = vi.hoisted(() => vi.fn());
vi.mock('@/lib/contexts/ConfigContext', () => ({ useConfig }));

describe('MontosPorMoneda', () => {
  it('pinta cada moneda con su símbolo, la por defecto de la financiera primero', () => {
    useConfig.mockReturnValue({ config: { currency: 'DOP' } });
    render(<MontosPorMoneda montos={{ USD: '15000', DOP: '1200000' }} corto />);
    expect(screen.getByText('RD$ 1.2M · US$ 15K')).toBeInTheDocument();
  });

  it('vacío pinta cero en la moneda por defecto del tenant', () => {
    useConfig.mockReturnValue({ config: { currency: 'USD' } });
    render(<MontosPorMoneda montos={{}} />);
    expect(screen.getByText('US$ 0')).toBeInTheDocument();
  });
});
