import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCustomers = vi.fn();
const getStats = vi.fn();
const getCustomer = vi.fn();
const getCustomerLoans = vi.fn();
const patchCustomer = vi.fn();
const listReferences = vi.fn();
vi.mock('@/lib/api/customers', () => ({
  customersAPI: {
    getCustomers: (...a: unknown[]) => getCustomers(...a),
    getStats: (...a: unknown[]) => getStats(...a),
    getCustomer: (...a: unknown[]) => getCustomer(...a),
    getCustomerLoans: (...a: unknown[]) => getCustomerLoans(...a),
    patchCustomer: (...a: unknown[]) => patchCustomer(...a),
    openStatement: vi.fn(),
  },
  referencesAPI: { list: (...a: unknown[]) => listReferences(...a) },
}));

const getPayments = vi.fn();
const getSchedules = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  paymentsAPI: { getPayments: (...a: unknown[]) => getPayments(...a) },
  schedulesAPI: { getSchedules: (...a: unknown[]) => getSchedules(...a) },
}));

vi.mock('@/lib/api/contracts', () => ({
  contractsAPI: { getContracts: vi.fn().mockResolvedValue({ results: [] }) },
}));
vi.mock('@/lib/api/audit', () => ({
  auditAPI: { getLogs: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [] }) },
}));
vi.mock('@/lib/api/documents', () => ({ documentsAPI: { uploadDocument: vi.fn() } }));

const validateCedula = vi.fn();
vi.mock('@/lib/api/cedula', () => ({
  cedulaAPI: { validate: (...a: unknown[]) => validateCedula(...a) },
}));

vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import CustomersListPage from '@/app/customers/page';
import CustomerDetailPage from '@/app/customers/[id]/page';
import EditCustomerPage from '@/app/customers/[id]/edit/page';

const STATS = { total: 2, active: 2, inactive: 0, in_arrears: 1, blacklisted: 0, new_this_month: 1 };

const fila = (over: Record<string, unknown>) => ({
  customer_id: 'C-0001',
  first_name: 'X',
  last_name: 'Y',
  id_type: 'cedula',
  status: 'active',
  phone: '+18095551234',
  total_loans: 1,
  active_loans: 1,
  last_payment_date: null,
  in_arrears: false,
  created_at: '2026-01-15T10:00:00Z',
  ...over,
});

const CLIENTE = {
  id: 'c-1',
  customer_id: 'C-0891',
  first_name: 'Ana',
  middle_name: 'María',
  last_name: 'Ramírez Guzmán',
  full_name: 'Ana María Ramírez Guzmán',
  nickname: '',
  date_of_birth: '1988-03-12',
  gender: 'F',
  marital_status: 'S',
  email: 'ana@correo.com',
  phone: '+18295558901',
  alternate_phone: null,
  address_line1: 'Calle Duarte #45',
  sector: 'Los Pepines',
  city: 'Santiago de los Caballeros',
  municipality: '',
  state: 'Santiago',
  country: 'DO',
  postal_code: '',
  id_type: 'cedula',
  id_number: '00156789014',
  employment_status: 'employed',
  employer_name: 'Grupo Ramos',
  occupation: 'Contadora',
  monthly_income: 65000,
  supervisor_name: '',
  supervisor_phone: '',
  credit_score: null,
  status: 'active',
  notes: '',
  total_loans: 0,
  active_loans: 0,
  documents: [],
  guarantor_of: [],
  created_at: '2025-01-15T10:00:00Z',
  updated_at: '2026-04-08T10:00:00Z',
};

function montar(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/customers', element: <CustomersListPage /> },
      { path: '/customers/:id', element: <CustomerDetailPage /> },
      { path: '/customers/:id/edit', element: <EditCustomerPage /> },
      { path: '/loans/new', element: <p>nuevo préstamo</p> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  vi.clearAllMocks();
  getStats.mockResolvedValue(STATS);
  getCustomers.mockResolvedValue({
    count: 2,
    next: null,
    previous: null,
    results: [
      fila({ id: 'c-1', full_name: 'Ana Ramírez', id_number: '00156789014', total_balance: 90000 }),
      fila({ id: 'c-2', full_name: 'Carlos Díaz', id_number: '00198765432', total_balance: 500, in_arrears: true }),
    ],
  });
  getCustomer.mockResolvedValue(CLIENTE);
  getCustomerLoans.mockResolvedValue([]);
  getPayments.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  getSchedules.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  listReferences.mockResolvedValue([]);
  patchCustomer.mockResolvedValue(CLIENTE);
});

describe('lista de clientes', () => {
  it('cada fila enlaza a la ficha del cliente', async () => {
    montar('/customers');
    const link = await screen.findByRole('link', { name: 'Ana Ramírez' });
    expect(link).toHaveAttribute('href', '/customers/c-1');
  });

  it('ordena por Balance al pulsar la cabecera', async () => {
    const usuario = userEvent.setup();
    montar('/customers');
    await screen.findByRole('link', { name: 'Ana Ramírez' });
    const tabla = screen.getByRole('table');
    const nombres = () =>
      within(tabla)
        .getAllByRole('row')
        .slice(1)
        .map((r) => within(r).getAllByRole('link')[0].textContent);
    expect(nombres()).toEqual(['Ana Ramírez', 'Carlos Díaz']);

    await usuario.click(within(tabla).getByRole('button', { name: /balance/i }));
    expect(nombres()).toEqual(['Carlos Díaz', 'Ana Ramírez']);
    await usuario.click(within(tabla).getByRole('button', { name: /balance/i }));
    expect(nombres()).toEqual(['Ana Ramírez', 'Carlos Díaz']);
  });

  it('las pestañas muestran los conteos y «En mora» filtra en el servidor', async () => {
    const usuario = userEvent.setup();
    montar('/customers');
    const tab = await screen.findByRole('tab', { name: /en mora/i });
    expect(tab).toHaveTextContent('1');
    await usuario.click(tab);
    await waitFor(() => expect(getCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ in_arrears: true })));
  });
});

describe('ficha del cliente', () => {
  it('«Nuevo préstamo» lleva el cliente en ?customer=', async () => {
    montar('/customers/c-1');
    const links = await screen.findAllByRole('link', { name: /nuevo préstamo/i });
    for (const link of links) expect(link).toHaveAttribute('href', '/loans/new?customer=c-1');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ana María Ramírez Guzmán');
  });

  it('sin score ni historial muestra «—» y no inventa números', async () => {
    montar('/customers/c-1');
    await screen.findAllByRole('link', { name: /nuevo préstamo/i });
    expect(screen.getByText('Score crediticio').closest('.cf-kpi')).toHaveTextContent('—');
    expect(screen.getByText('Puntualidad').closest('.cf-kpi')).toHaveTextContent('—');
  });
});

describe('editar cliente', () => {
  it('guarda con PATCH sólo lo que cambió y nunca envía la cédula', async () => {
    const usuario = userEvent.setup();
    const router = montar('/customers/c-1/edit');
    const apodo = await screen.findByLabelText('Apodo');
    expect(screen.queryByRole('textbox', { name: /número/i })).toBeNull(); // la cédula no es editable

    await usuario.type(apodo, 'Anita');
    expect(await screen.findByText(/1 cambio sin guardar/i)).toBeInTheDocument();
    await usuario.click(screen.getAllByRole('button', { name: /guardar cambios/i })[0]);

    await waitFor(() => expect(patchCustomer).toHaveBeenCalledTimes(1));
    const [id, body] = patchCustomer.mock.calls[0];
    expect(id).toBe('c-1');
    expect(body).toEqual({ nickname: 'Anita' });
    expect(body).not.toHaveProperty('id_number');
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers/c-1'));
  });

  it('re-consultar el padrón muestra las diferencias y permite usar el dato del padrón', async () => {
    const usuario = userEvent.setup();
    validateCedula.mockResolvedValue({
      found: true,
      cedula: '00156789014',
      nombres: 'ANA MARIA',
      apellido1: 'RAMIREZ',
      apellido2: 'GUZMAN',
      fecha_nacimiento: '1988-03-13',
      sexo: 'F',
    });
    montar('/customers/c-1/edit');
    await usuario.click(await screen.findByRole('button', { name: /consultar el padrón/i }));

    const fila = (await screen.findByRole('cell', { name: 'Nacimiento' })).closest('tr')!;
    expect(within(fila).getByText('Difiere')).toBeInTheDocument();
    const nombre = screen.getByRole('cell', { name: 'Nombres' }).closest('tr')!;
    expect(within(nombre).getByText('Coincide')).toBeInTheDocument();

    await usuario.click(within(fila).getByRole('button', { name: /usar el del padrón/i }));
    expect(screen.getByLabelText('Fecha de nacimiento')).toHaveValue('1988-03-13');
    expect(await screen.findByText(/1 cambio sin guardar/i)).toBeInTheDocument();
  });
});
