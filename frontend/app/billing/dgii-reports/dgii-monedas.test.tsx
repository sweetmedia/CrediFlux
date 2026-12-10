import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('@/lib/api/client', () => ({ apiClient: { get: (...a: unknown[]) => get(...a) } }));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 9 } }),
}));

import DGIIReportsPage from './page';

const RESUMEN = {
  periodo: '2026-11', total_registros: 1, total_facturado: 500, total_efectivo: 500, total_cheque_transferencia: 0,
  total_tarjeta: 0, total_interes_cobrado: 0, total_capital_cobrado: 0, total_mora_cobrada: 0, total_itbis: 0,
};

const respuesta = (excluidos: { cantidad: number; montos: Record<string, string> }) => ({
  tipo: '607', descripcion: 'Ventas', resumen: RESUMEN, detalle: [], excluidos_otra_moneda: excluidos,
});

beforeEach(() => vi.clearAllMocks());

async function generar() {
  const router = createMemoryRouter([{ path: '/billing/dgii-reports', element: <DGIIReportsPage /> }], {
    initialEntries: ['/billing/dgii-reports'],
  });
  render(<RouterProvider router={router} />);
  await userEvent.setup().click(await screen.findByRole('button', { name: /generar/i }));
  await screen.findAllByText('RD$500.00');
}

describe('607: pagos en otra moneda', () => {
  it('avisa cuántos pagos en otra moneda quedan fuera', async () => {
    get.mockResolvedValue(respuesta({ cantidad: 2, montos: { USD: '150.00' } }));
    await generar();
    expect(screen.getByText(/2 pagos en otra moneda no se incluyen; requieren conversión a DOP/)).toBeInTheDocument();
    expect(screen.getByText(/US\$ 150\.00/)).toBeInTheDocument();
  });

  it('con un solo pago en otra moneda el aviso va en singular', async () => {
    get.mockResolvedValue(respuesta({ cantidad: 1, montos: { USD: '100.00' } }));
    await generar();
    expect(
      screen.getByText('1 pago en otra moneda no se incluye; requiere conversión a DOP (US$ 100.00).'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/pagos en otra moneda/)).not.toBeInTheDocument();
  });

  it('un período sólo en pesos no muestra aviso', async () => {
    get.mockResolvedValue(respuesta({ cantidad: 0, montos: {} }));
    await generar();
    expect(screen.queryByText(/otra moneda/)).not.toBeInTheDocument();
  });
});

describe('607: aviso del e-CF', () => {
  it('avisa que el reporte incluye capital, no lleva NCF y que se confirme con el contador', async () => {
    get.mockResolvedValue(respuesta({ cantidad: 0, montos: {} }));
    await generar();
    expect(
      screen.getByText(
        'Este reporte incluye el capital cobrado y no lleva NCF. Si toda su facturación sale por e-CF, la DGII no requiere el envío del 607; confírmelo con su contador.',
      ),
    ).toBeInTheDocument();
  });
});
