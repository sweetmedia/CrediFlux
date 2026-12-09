import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/contexts/ConfigContext', () => ({
  useConfig: () => ({ config: { currency: 'USD', currency_symbol: 'US$', decimal_places: 2, company_name: 'X' }, isLoading: false }),
}));

import { Laboral } from './steps/Laboral';
import { Confirmar } from './steps/Confirmar';
import { emptyDraft } from './schema';

describe('Alta de cliente con la financiera en US$', () => {
  it('Laboral: el ingreso mensual lleva el prefijo US$', () => {
    render(<Laboral draft={emptyDraft()} set={vi.fn()} errors={{}} locked={new Set()} onBack={vi.fn()} onNext={vi.fn()} />);
    expect(screen.getByText('US$')).toBeInTheDocument();
    expect(screen.queryByText('RD$')).not.toBeInTheDocument();
  });

  it('Confirmar: el ingreso se resume en US$', () => {
    render(
      <Confirmar draft={{ ...emptyDraft(), monthly_income: '1500' }} saving={false} onEdit={vi.fn()} onBack={vi.fn()} onCreate={vi.fn()} />,
    );
    expect(screen.getByText(/US\$ 1,500\.00/)).toBeInTheDocument();
  });
});
