import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

const getLoan = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: { getLoan: (...a: unknown[]) => getLoan(...a), getLoans: vi.fn() },
  collectionsAPI: { createContact: vi.fn() },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import NewCollectionContactPage from './page';

// jsdom no implementa lo que Radix Select usa al abrir la lista.
Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};

describe('Registrar gestión sobre un préstamo en US$', () => {
  it('el monto prometido lleva el prefijo US$ y el balance se ve en US$', async () => {
    getLoan.mockResolvedValue({
      id: 'abc',
      loan_number: 'LN-2025-0072',
      customer: 'cus-1',
      customer_name: 'Manuel Jiménez',
      outstanding_balance: '18450.00',
      currency: 'USD',
    });
    const router = createMemoryRouter([{ path: '/collections/contacts/new', element: <NewCollectionContactPage /> }], {
      initialEntries: ['/collections/contacts/new?loan=abc'],
    });
    render(<RouterProvider router={router} />);
    expect((await screen.findAllByText(/US\$ 18,450\.00/)).length).toBeGreaterThan(0);

    await userEvent.click(screen.getByLabelText('Resultado'));
    await userEvent.click(await screen.findByRole('option', { name: 'Promesa de pago' }));
    const campo = await screen.findByLabelText('Monto prometido');
    expect(campo.parentElement).toHaveTextContent('US$');
  });
});
