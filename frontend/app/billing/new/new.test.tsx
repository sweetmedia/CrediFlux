import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createInvoice = vi.fn();
vi.mock('@/lib/api/billing', () => ({ billingAPI: { createInvoice: (...a: unknown[]) => createInvoice(...a) } }));
const getPayment = vi.fn();
vi.mock('@/lib/api/loans', () => ({ paymentsAPI: { getPayment: (...a: unknown[]) => getPayment(...a) } }));
vi.mock('@/lib/api/client', () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({
      results: [{ id: 'c-8', full_name: 'Ana Pérez', id_number: '00112345678', id_type: 'cedula' }],
    }),
  },
}));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, isLoading: false }) }));

import NewInvoicePage from '@/app/billing/new/page';

function montar(url: string) {
  const router = createMemoryRouter(
    [
      { path: '/billing/new', element: <NewInvoicePage /> },
      { path: '/billing/:id', element: <p>Detalle</p> },
    ],
    { initialEntries: [url] },
  );
  render(<RouterProvider router={router} />);
}

async function llenarLinea(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByPlaceholderText('Descripción del servicio o bien'), 'Intereses a mano');
  const precio = screen.getAllByRole('spinbutton')[1];
  await user.clear(precio);
  await user.type(precio, '120');
}

beforeEach(() => {
  vi.clearAllMocks();
  createInvoice.mockResolvedValue({ id: 'inv-1' });
  getPayment.mockResolvedValue({
    id: 'p-8', payment_number: 'PAG-0008', loan: 'l-8', loan_number: 'LN-8', customer_id: 'c-8', currency: 'USD',
  });
});

describe('/billing/new', () => {
  it('con ?payment= enlaza la factura al cobro y a su préstamo y toma el cliente del cobro', async () => {
    const user = userEvent.setup();
    montar('/billing/new?payment=p-8');

    expect(await screen.findByText(/PAG-0008/)).toBeInTheDocument();
    await waitFor(() => expect(getPayment).toHaveBeenCalledWith('p-8'));
    await llenarLinea(user);
    await user.click(screen.getByRole('button', { name: /Crear Factura/ }));

    await waitFor(() => expect(createInvoice).toHaveBeenCalled());
    expect(createInvoice.mock.calls[0][0]).toMatchObject({ payment: 'p-8', loan: 'l-8', customer: 'c-8' });
  });

  it('sin ?payment= no manda cobro ni préstamo', async () => {
    const user = userEvent.setup();
    montar('/billing/new');

    await screen.findByRole('option', { name: /Ana Pérez/ });
    await user.selectOptions(screen.getAllByRole('combobox')[1], 'c-8');
    await llenarLinea(user);
    await user.click(screen.getByRole('button', { name: /Crear Factura/ }));

    await waitFor(() => expect(createInvoice).toHaveBeenCalled());
    const cuerpo = createInvoice.mock.calls[0][0];
    expect(cuerpo.payment).toBeUndefined();
    expect(cuerpo.loan).toBeUndefined();
    expect(getPayment).not.toHaveBeenCalled();
  });
});
