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
const getStatementPdf = vi.fn();
vi.mock('@/lib/api/customers', () => ({
  customersAPI: {
    getCustomers: (...a: unknown[]) => getCustomers(...a),
    getStats: (...a: unknown[]) => getStats(...a),
    getCustomer: (...a: unknown[]) => getCustomer(...a),
    getCustomerLoans: (...a: unknown[]) => getCustomerLoans(...a),
    patchCustomer: (...a: unknown[]) => patchCustomer(...a),
    getStatementPdf: (...a: unknown[]) => getStatementPdf(...a),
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

// Moneda de la configuración de la financiera; DOP salvo que la prueba la cambie.
const configMoneda = vi.hoisted(() => ({ currency: 'DOP' }));
vi.mock('@/lib/contexts/ConfigContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/ConfigContext')>()),
  useConfig: () => ({
    config: { currency: configMoneda.currency, currency_symbol: '', decimal_places: 2, company_name: 'Financiera Demo' },
    isLoading: false,
  }),
}));

const validateCedula = vi.fn();
vi.mock('@/lib/api/cedula', () => ({
  cedulaAPI: { validate: (...a: unknown[]) => validateCedula(...a) },
}));

vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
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
  total_balance: {},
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
      fila({ id: 'c-1', full_name: 'Ana Ramírez', id_number: '00156789014', total_balance: { DOP: '90000.00' } }),
      fila({ id: 'c-2', full_name: 'Carlos Díaz', id_number: '00198765432', total_balance: { DOP: '500.00' }, in_arrears: true }),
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

  it('la columna Balance trae un saldo por moneda y los separa', async () => {
    getCustomers.mockResolvedValue({
      count: 1, next: null, previous: null,
      results: [fila({ id: 'c-1', full_name: 'Ana Ramírez', id_number: '00156789014', total_balance: { DOP: '90000.00', USD: '500.00' } })],
    });
    montar('/customers');
    expect(await screen.findByText('RD$ 90,000.00 · US$ 500.00')).toBeInTheDocument();
  });

  it('la cabecera Balance pide el orden al servidor (todo el directorio, no la página)', async () => {
    const usuario = userEvent.setup();
    montar('/customers');
    await screen.findByRole('link', { name: 'Ana Ramírez' });
    const tabla = screen.getByRole('table');

    await usuario.click(within(tabla).getByRole('button', { name: /balance/i }));
    await waitFor(() =>
      expect(getCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: '_total_balance', page: 1 })),
    );
    await usuario.click(within(tabla).getByRole('button', { name: /balance/i }));
    await waitFor(() => expect(getCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: '-_total_balance' })));
    // Las filas quedan como las manda el servidor.
    const nombres = within(tabla)
      .getAllByRole('row')
      .slice(1)
      .map((r) => within(r).getAllByRole('link')[0].textContent);
    expect(nombres).toEqual(['Ana Ramírez', 'Carlos Díaz']);
  });

  it('ordenar por cliente manda nombre y apellido', async () => {
    const usuario = userEvent.setup();
    montar('/customers');
    await screen.findByRole('link', { name: 'Ana Ramírez' });
    const boton = within(screen.getByRole('table')).getByRole('button', { name: /^cliente/i });
    await usuario.click(boton);
    await usuario.click(boton);
    await waitFor(() =>
      expect(getCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: '-first_name,-last_name' })),
    );
  });

  it('las pestañas muestran los conteos y «En mora» filtra en el servidor', async () => {
    const usuario = userEvent.setup();
    montar('/customers');
    const tab = await screen.findByRole('tab', { name: /en mora/i });
    expect(tab).toHaveTextContent('1');
    await usuario.click(tab);
    await waitFor(() => expect(getCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ in_arrears: true })));
  });

  it('una respuesta lenta de la pestaña anterior no pisa las filas de la nueva', async () => {
    const usuario = userEvent.setup();
    let soltarVieja: (v: unknown) => void = () => {};
    const vieja = new Promise((r) => {
      soltarVieja = r;
    });
    getCustomers.mockImplementation((p: { in_arrears?: boolean }) =>
      p.in_arrears
        ? Promise.resolve({ count: 1, next: null, previous: null, results: [fila({ id: 'c-9', full_name: 'Cliente En Mora', in_arrears: true })] })
        : vieja,
    );
    montar('/customers');
    await usuario.click(await screen.findByRole('tab', { name: /en mora/i }));
    expect(await screen.findByRole('link', { name: 'Cliente En Mora' })).toBeInTheDocument();
    soltarVieja({ count: 1, next: null, previous: null, results: [fila({ id: 'c-8', full_name: 'Cliente Viejo' })] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole('link', { name: 'Cliente En Mora' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Cliente Viejo' })).not.toBeInTheDocument();
    expect(screen.queryByText(/cargando/i)).not.toBeInTheDocument();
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

describe('ficha: monedas', () => {
  it('la próxima cuota de un préstamo en US$ se ve en US$ y el ingreso en la moneda guardada', async () => {
    getCustomer.mockResolvedValue({ ...CLIENTE, monthly_income_currency: 'USD' });
    getCustomerLoans.mockResolvedValue([
      {
        id: 'l-1', currency: 'USD', loan_number: 'LN-USD', loan_type: 'personal', principal_amount: 10000, interest_rate: 5,
        interest_type: 'flat', term_months: 6, payment_frequency: 'monthly', payment_amount: 2000,
        outstanding_balance: 8000, total_paid: 2000, status: 'active', is_overdue: false, in_arrears: false,
        days_overdue: 0, late_fees: 0, total_installments: 6, paid_installments: 1, created_at: '2026-01-01',
        next_payment_date: '2099-05-15',
      },
    ]);
    montar('/customers/c-1');
    const kpi = (await screen.findByText('Próxima cuota')).closest('.cf-kpi')!;
    await waitFor(() => expect(kpi).toHaveTextContent('US$'));
    expect(kpi).not.toHaveTextContent('RD$');
    expect(await screen.findByText(/US\$ 65,000/)).toBeInTheDocument();
  });

  it('un ingreso sin moneda guardada se ve en la moneda por defecto de la financiera, no en RD$', async () => {
    configMoneda.currency = 'USD';
    try {
      getCustomer.mockResolvedValue({ ...CLIENTE, monthly_income_currency: undefined });
      montar('/customers/c-1');
      expect(await screen.findByText(/US\$ 65,000/)).toBeInTheDocument();
      expect(screen.queryByText(/RD\$ 65,000/)).toBeNull();
    } finally {
      configMoneda.currency = 'DOP';
    }
  });

  it('editar: el ingreso mensual lleva la moneda con que se guardó', async () => {
    getCustomer.mockResolvedValue({ ...CLIENTE, monthly_income_currency: 'USD' });
    montar('/customers/c-1/edit');
    const campo = await screen.findByLabelText(/ingresos? mensual/i);
    expect(campo.parentElement).toHaveTextContent('US$');
  });
});

describe('ficha: totales por moneda', () => {
  const prestamo = (over: Record<string, unknown>) => ({
    id: 'l-x', currency: 'DOP', loan_number: 'LN-X', loan_type: 'personal', principal_amount: 10000, interest_rate: 5,
    interest_type: 'flat', term_months: 6, payment_frequency: 'monthly', payment_amount: 6500,
    outstanding_balance: 50000, total_paid: 10000, status: 'active', is_overdue: false, in_arrears: false,
    days_overdue: 0, late_fees: 0, total_installments: 6, paid_installments: 1, created_at: '2026-01-01',
    next_payment_date: '2099-05-15', ...over,
  });

  it('con préstamos en RD$ y US$ la exposición va por moneda y la cuota/ingreso sólo cuenta la moneda del ingreso', async () => {
    getCustomerLoans.mockResolvedValue([
      prestamo({ id: 'l-1' }),
      prestamo({ id: 'l-2', currency: 'USD', payment_amount: 2000, outstanding_balance: 8000, total_paid: 2000 }),
    ]);
    montar('/customers/c-1');
    const kpi = (await screen.findByText('Exposición actual')).closest('.cf-kpi')!;
    await waitFor(() => expect(kpi).toHaveTextContent('RD$ 50,000 · US$ 8,000'));
    // 6,500 / 65,000 = 10 %: la cuota en US$ no entra a la razón.
    expect(await screen.findByText('10%')).toBeInTheDocument();
    expect(screen.getByText(/\+ US\$ 2,000 en otra moneda/)).toBeInTheDocument();
  });

  it('ingreso en RD$ y sólo cuotas en US$: sin razón, pero la línea de la cuota en otra moneda sigue a la vista', async () => {
    getCustomerLoans.mockResolvedValue([
      prestamo({ id: 'l-2', currency: 'USD', payment_amount: 2000, outstanding_balance: 8000, total_paid: 2000 }),
    ]);
    montar('/customers/c-1');
    expect(await screen.findByText(/US\$ 2,000 en otra moneda/)).toBeInTheDocument();
    expect(screen.queryByText('Cuota / ingreso')).toBeNull();
  });

  it('ingreso en US$ en una financiera en RD$: la razón usa la cuota en US$ y la de RD$ es «otra moneda»', async () => {
    getCustomer.mockResolvedValue({ ...CLIENTE, monthly_income_currency: 'USD' });
    getCustomerLoans.mockResolvedValue([
      prestamo({ id: 'l-1' }),
      prestamo({ id: 'l-2', currency: 'USD', payment_amount: 2000, outstanding_balance: 8000, total_paid: 2000 }),
    ]);
    montar('/customers/c-1');
    // 2,000 / 65,000 = 3.1 %: la cuota en RD$ no entra a la razón.
    expect(await screen.findByText('3.1%')).toBeInTheDocument();
    expect(screen.getByText(/\+ RD\$ 6,500 en otra moneda/)).toBeInTheDocument();
  });

  it('con una sola moneda no hay «·» ni «en otra moneda»', async () => {
    getCustomerLoans.mockResolvedValue([prestamo({ id: 'l-1' })]);
    montar('/customers/c-1');
    const kpi = (await screen.findByText('Exposición actual')).closest('.cf-kpi')!;
    await waitFor(() => expect(kpi).toHaveTextContent('RD$50,000'));
    expect(kpi).not.toHaveTextContent('·');
    expect(screen.queryByText(/en otra moneda/)).toBeNull();
  });
});

describe('ficha: carga, errores y mora', () => {
  const prestamo = (over: Record<string, unknown>) => ({
    id: 'l-x', currency: 'DOP', loan_number: 'LN-1', loan_type: 'personal', principal_amount: 10000, interest_rate: 5,
    interest_type: 'flat', term_months: 6, payment_frequency: 'monthly', payment_amount: 2000,
    outstanding_balance: 8000, total_paid: 2000, status: 'active', is_overdue: false, in_arrears: false,
    days_overdue: 0, late_fees: 0, total_installments: 6, paid_installments: 1, created_at: '2026-01-01',
    next_payment_date: '2099-05-15', ...over,
  });

  it('si fallan los préstamos muestra el error con Reintentar, no «Sin préstamos»', async () => {
    const usuario = userEvent.setup();
    getCustomerLoans.mockRejectedValueOnce(new Error('red'));
    montar('/customers/c-1');
    // Lo dicen el panel y la pista de los KPI.
    expect((await screen.findAllByText(/no se pudieron cargar los préstamos/i)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Sin préstamos')).toBeNull();
    expect(screen.getByText('Exposición actual').closest('.cf-kpi')).toHaveTextContent('—');

    await usuario.click(screen.getAllByRole('button', { name: /reintentar/i })[0]);
    expect(await screen.findByText('Sin préstamos')).toBeInTheDocument();
    expect(screen.queryByText(/no se pudieron cargar los préstamos/i)).toBeNull();
    expect(getCustomerLoans).toHaveBeenCalledTimes(2);
  });

  it('si fallan los pagos lo dice en la pestaña Pagos', async () => {
    const usuario = userEvent.setup();
    getPayments.mockRejectedValueOnce(new Error('red'));
    montar('/customers/c-1');
    await usuario.click(await screen.findByRole('tab', { name: /pagos/i }));
    expect(await screen.findByText(/no se pudieron cargar los pagos/i)).toBeInTheDocument();
  });

  it('cliente y préstamo en mora según in_arrears del servidor (cuota vencida o defaulted)', async () => {
    getCustomer.mockResolvedValue({ ...CLIENTE, in_arrears: true });
    getCustomerLoans.mockResolvedValue([
      {
        id: 'l-1', loan_number: 'LN-1', loan_type: 'personal', principal_amount: 10000, interest_rate: 5,
        interest_type: 'flat', term_months: 6, payment_frequency: 'monthly', payment_amount: 2000,
        outstanding_balance: 8000, total_paid: 2000, status: 'active', is_overdue: false, in_arrears: true,
        days_overdue: 0, late_fees: 0, total_installments: 6, paid_installments: 1, created_at: '2026-01-01',
      },
    ]);
    montar('/customers/c-1');
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1.parentElement).toHaveTextContent('En mora');
    const prestamo = (await screen.findByRole('link', { name: 'LN-1' })).closest('article')!;
    expect(within(prestamo).getByText('En mora')).toBeInTheDocument();
  });

  it('«Estado de cuenta» abre la pestaña al hacer clic y le pone el PDF', async () => {
    const usuario = userEvent.setup();
    const ventana = { opener: {}, closed: false, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(ventana as unknown as Window);
    URL.createObjectURL = vi.fn(() => 'blob:pdf');
    URL.revokeObjectURL = vi.fn();
    getStatementPdf.mockResolvedValue(new Blob(['%PDF']));
    montar('/customers/c-1');
    await usuario.click(await screen.findByRole('button', { name: /estado de cuenta/i }));
    expect(open).toHaveBeenCalledWith('', '_blank');
    await waitFor(() => expect(ventana.location.href).toBe('blob:pdf'));
    expect(ventana.opener).toBeNull();
    open.mockRestore();
  });

  it('sin préstamos en incumplimiento «Estado de cuenta» es un botón simple, sin menú', async () => {
    getCustomerLoans.mockResolvedValue([prestamo({ id: 'l-1' })]);
    montar('/customers/c-1');
    await screen.findByRole('link', { name: 'LN-1' });
    expect(screen.queryByRole('button', { name: /opciones del estado de cuenta/i })).toBeNull();
  });

  it('con un préstamo en incumplimiento el menú ofrece incluirlo y pide el estado con la opción', async () => {
    const usuario = userEvent.setup();
    const ventana = { opener: {}, closed: false, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(ventana as unknown as Window);
    URL.createObjectURL = vi.fn(() => 'blob:pdf');
    URL.revokeObjectURL = vi.fn();
    getStatementPdf.mockResolvedValue(new Blob(['%PDF']));
    getCustomerLoans.mockResolvedValue([prestamo({ id: 'l-1', status: 'defaulted' })]);
    montar('/customers/c-1');
    await usuario.click(await screen.findByRole('button', { name: /opciones del estado de cuenta/i }));
    await usuario.click(screen.getByRole('button', { name: 'Incluir préstamos en incumplimiento' }));
    await waitFor(() => expect(getStatementPdf).toHaveBeenLastCalledWith('c-1', true));

    await usuario.click(screen.getByRole('button', { name: 'Estado de cuenta' }));
    await waitFor(() => expect(getStatementPdf).toHaveBeenLastCalledWith('c-1', false));
    open.mockRestore();
  });

  it('si el navegador bloquea la pestaña, descarga el PDF y lo avisa', async () => {
    const usuario = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    URL.createObjectURL = vi.fn(() => 'blob:pdf');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    getStatementPdf.mockResolvedValue(new Blob(['%PDF']));
    montar('/customers/c-1');
    await usuario.click(await screen.findByRole('button', { name: /estado de cuenta/i }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(toast.info).toHaveBeenCalledWith(expect.stringMatching(/se descargó/));
    open.mockRestore();
    click.mockRestore();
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

  it('la dirección (línea 2) y el país se pueden editar', async () => {
    const usuario = userEvent.setup();
    montar('/customers/c-1/edit');
    await usuario.type(await screen.findByLabelText('Dirección (línea 2)'), 'Apto 3B');
    expect(screen.getByLabelText('País')).toHaveValue('DO');
    await usuario.selectOptions(screen.getByLabelText('País'), 'US');
    await usuario.click(screen.getAllByRole('button', { name: /guardar cambios/i })[0]);
    await waitFor(() => expect(patchCustomer).toHaveBeenCalledWith('c-1', { address_line2: 'Apto 3B', country: 'US' }));
  });
});
