import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SelectorMoneda } from '@/components/cf/SelectorMoneda';

describe('SelectorMoneda', () => {
  it('con una sola moneda (o ninguna) no renderiza nada', () => {
    const { container, rerender } = render(<SelectorMoneda monedas={['DOP']} value="DOP" onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<SelectorMoneda monedas={[]} value="DOP" onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('con dos monedas muestra pestañas y cambia con clic', async () => {
    const onChange = vi.fn();
    render(<SelectorMoneda monedas={['DOP', 'USD']} value="DOP" onChange={onChange} />);
    expect(screen.getByRole('tablist', { name: 'Moneda' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'RD$' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.setup().click(screen.getByRole('tab', { name: 'US$' }));
    expect(onChange).toHaveBeenCalledWith('USD');
  });
});
