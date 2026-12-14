import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPayments = vi.fn();
const getStats = vi.fn();
const exportCsv = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  paymentsAPI: {
    getPayments: (...a: unknown[]) => getPayments(...a),
    getStats: (...a: unknown[]) => getStats(...a),
    exportCsv: (...a: unknown[]) => exportCsv(...a),
  },
}));

const getTeamMembers = vi.fn();
vi.mock('@/lib/api/users', () => ({
  usersAPI: { getTeamMembers: (...a: unknown[]) => getTeamMembers(...a) },
}));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7 }, tenant: { id: 3 } }),
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import PaymentsListPage from '@/app/payments/page';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const hoy = new Date();
const MES_ACTUAL = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
const NOMBRE_MES = MESES[hoy.getMonth()];

const STATS = {
  today: { amount: { DOP: '96840.00' }, count: 23, field_count: 6 },
  month: { amount: { DOP: '1840500.00' }, count: 412, late_fee_amount: { DOP: '41500.00' }, late_fee_installments: 83 },
  methods: [
    { method: 'cash', amount: { DOP: '1141110.00' }, pct: '62.00' },
    { method: 'bank_transfer', amount: { DOP: '570555.00' }, pct: '31.00' },
  ],
  reversed_month: { amount: { DOP: '7600.00' }, count: 2 },
  by_status: { completed: 1271, pending: 9, failed: 2, reversed: 2, cancelled: 0 },
};

const pago = (over: Record<string, unknown>) => ({
  id: 'p-x',
  payment_number: 'RC-04418',
  currency: 'DOP',
  loan: 'l-1',
  loan_number: 'LN-2025-0089',
  customer_name: 'Carlos Díaz',
  customer_id: 'c-1',
  customer_id_number: '00112345678',
  schedule: 's-3',
  payment_date: '2026-04-10',
  amount: '8000.00',
  principal_paid: '4300.00',
  interest_paid: '2700.00',
  late_fee_paid: '1000.00',
  payment_method: 'cash',
  reference_number: '',
  status: 'completed',
  created_by_name: 'María Fernández',
  cuotas_label: 'cuotas 3–4',
  created_at: '2026-04-10T14:41:00',
  updated_at: '2026-04-10T14:41:00',
  ...over,
});

function montar(path = '/payments') {
  const router = createMemoryRouter(
    [
      { path: '/payments', element: <PaymentsListPage /> },
      { path: '/payments/new', element: <p>registrar pago</p> },
      { path: '/payments/:id', element: <p>detalle del pago</p> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  vi.clearAllMocks();
  permisos.negar.clear();
  getStats.mockResolvedValue(STATS);
  getPayments.mockResolvedValue({
    count: 3,
    next: null,
    previous: null,
    results: [
      pago({ id: 'p-1' }),
      pago({
        id: 'p-2',
        payment_number: 'RC-04398',
        customer_name: 'Ramona Cruz',
        loan_number: 'LN-2025-0187',
        amount: '6200.00',
        principal_paid: '4340.00',
        interest_paid: '1860.00',
        late_fee_paid: '0.00',
        status: 'reversed',
        cuotas_label: 'cuota 5',
      }),
      pago({
        id: 'p-3',
        payment_number: 'RC-04417',
        customer_name: 'Luz Castillo',
        payment_method: 'bank_transfer',
        amount: '6500.00',
        status: 'pending',
        cuotas_label: 'abono a capital',
        created_by_name: null,
      }),
    ],
  });
  getTeamMembers.mockResolvedValue({
    count: 2,
    next: null,
    previous: null,
    results: [
      { id: 4, full_name: 'Pedro Núñez', is_active: true },
      { id: 5, full_name: 'Inactivo Viejo', is_active: false },
    ],
  });
  exportCsv.mockResolvedValue(undefined);
});

describe('lista de pagos', () => {
  it('con cobros en dos monedas cada KPI trae un total por moneda', async () => {
    getStats.mockResolvedValue({
      ...STATS,
      today: { ...STATS.today, amount: { DOP: '96840.00', USD: '1500.00' } },
    });
    montar();
    const kpi = (label: string) => screen.getByText(label).closest('.cf-kpi') as HTMLElement;
    expect(await screen.findByText('RD$ 96.8K · US$ 1.5K')).toBeInTheDocument();
    expect(within(kpi(`Cobrado · ${NOMBRE_MES}`)).getByText('RD$ 1.84M')).toBeInTheDocument();
  });

  it('los KPI pintan las cifras del servidor', async () => {
    montar();
    const kpi = (label: string) => screen.getByText(label).closest('.cf-kpi') as HTMLElement;
    await screen.findByText('RD$ 96.8K');
    expect(within(kpi('Cobrado hoy')).getByText('23 pagos · 6 en campo')).toBeInTheDocument();
    expect(within(kpi(`Cobrado · ${NOMBRE_MES}`)).getByText('RD$ 1.84M')).toBeInTheDocument();
    expect(within(kpi(`Cobrado · ${NOMBRE_MES}`)).getByText('412 pagos')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/de la meta/);
    expect(within(kpi(`Mora cobrada · ${NOMBRE_MES}`)).getByText('RD$ 41.5K')).toBeInTheDocument();
    expect(within(kpi(`Mora cobrada · ${NOMBRE_MES}`)).getByText('83 cuotas con recargo')).toBeInTheDocument();
    expect(within(kpi('Método más usado')).getByText('Efectivo')).toBeInTheDocument();
    expect(within(kpi('Método más usado')).getByText('62% · transferencia 31%')).toBeInTheDocument();
    expect(within(kpi(`Revertidos · ${NOMBRE_MES}`)).getByText('2')).toBeInTheDocument();
    expect(within(kpi(`Revertidos · ${NOMBRE_MES}`)).getByText('RD$ 7,600')).toBeInTheDocument();
    expect(getStats).toHaveBeenCalledWith(MES_ACTUAL);
  });

  it('las pestañas cuentan por estado y filtran en el servidor', async () => {
    const usuario = userEvent.setup();
    montar();
    expect(await screen.findByRole('tab', { name: /todos/i })).toHaveTextContent('1284');
    expect(screen.getByRole('tab', { name: /completados/i })).toHaveTextContent('1271');
    expect(screen.getByRole('tab', { name: /pendientes/i })).toHaveTextContent('9');
    expect(screen.getByRole('tab', { name: /fallidos/i })).toHaveTextContent('2');
    const revertidos = screen.getByRole('tab', { name: /revertidos/i });
    expect(revertidos).toHaveTextContent('2');
    await usuario.click(revertidos);
    await waitFor(() =>
      expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'reversed', page: 1, month: MES_ACTUAL })),
    );
  });

  it('ordenar por «Monto» pide el orden al servidor', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('link', { name: 'RC-04418' });
    const boton = within(screen.getByRole('table')).getByRole('button', { name: /^monto/i });
    await usuario.click(boton);
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: 'amount' })));
    await usuario.click(boton);
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: '-amount', page: 1 })));
  });

  it('«Cobró» y «Aplicación» también se ordenan en el servidor', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('link', { name: 'RC-04418' });
    const tabla = within(screen.getByRole('table'));
    const cobro = tabla.getByRole('button', { name: /cobró/i });
    await usuario.click(cobro);
    await waitFor(() =>
      expect(getPayments).toHaveBeenLastCalledWith(
        expect.objectContaining({ ordering: 'created_by__first_name,created_by__last_name' }),
      ),
    );
    await usuario.click(cobro);
    await waitFor(() =>
      expect(getPayments).toHaveBeenLastCalledWith(
        expect.objectContaining({ ordering: '-created_by__first_name,-created_by__last_name' }),
      ),
    );
    await usuario.click(tabla.getByRole('button', { name: /aplicación/i }));
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ ordering: 'principal_paid' })));
  });

  it('la búsqueda viaja al servidor', async () => {
    const usuario = userEvent.setup();
    montar();
    await usuario.type(await screen.findByPlaceholderText('Recibo, cliente, préstamo o referencia'), '001-1234567-8');
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ search: '001-1234567-8', page: 1 })));
  });

  it('filtra por método, mes y cobrador en el servidor', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('link', { name: 'RC-04418' });
    await usuario.selectOptions(screen.getByRole('combobox', { name: /método/i }), 'bank_transfer');
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ payment_method: 'bank_transfer' })));
    const cobro = screen.getByRole('combobox', { name: /cobró/i });
    expect(within(cobro).queryByText('Inactivo Viejo')).not.toBeInTheDocument();
    await usuario.selectOptions(cobro, '4');
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ created_by: '4' })));
    const mes = screen.getByLabelText('Mes') as HTMLInputElement;
    await usuario.clear(mes);
    await usuario.type(mes, '2026-04');
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ month: '2026-04' })));
    await waitFor(() => expect(getStats).toHaveBeenLastCalledWith('2026-04'));
  });

  it('cada fila muestra cliente, préstamo con sus cuotas, quién cobró y el reparto', async () => {
    montar();
    const fila = (await screen.findByRole('link', { name: 'RC-04418' })).closest('tr')!;
    expect(screen.getByRole('link', { name: 'RC-04418' })).toHaveAttribute('href', '/payments/p-1');
    expect(within(fila).getByText('LN-2025-0089 · cuotas 3–4')).toBeInTheDocument();
    expect(within(fila).getByText('10 abr · 14:41')).toBeInTheDocument();
    expect(within(fila).getByText('María Fernández')).toBeInTheDocument();
    expect(within(fila).getByRole('img', { name: /mora RD\$ 1,000\.00.*interés RD\$ 2,700\.00.*capital RD\$ 4,300\.00/i })).toBeInTheDocument();
    expect(within(fila).getByText('Completado')).toHaveClass('cf-badge--activo');
  });

  it('un pago revertido sale tachado', async () => {
    montar();
    const fila = (await screen.findByRole('link', { name: 'RC-04398' })).closest('tr')!;
    expect(within(fila).getByText('Revertido')).toHaveClass('cf-badge--inactivo');
    expect(within(fila).getByText('RD$ 6,200.00').closest('s')).not.toBeNull();
    const normal = screen.getByRole('link', { name: 'RC-04418' }).closest('tr')!;
    expect(within(normal).getByText('RD$ 8,000.00').closest('s')).toBeNull();
  });

  it('pagina de 20 en 20', async () => {
    const usuario = userEvent.setup();
    getPayments.mockResolvedValue({ count: 45, next: 'x', previous: null, results: [pago({ id: 'p-1' })] });
    montar();
    expect(await screen.findByText('1 / 3')).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: /siguiente/i }));
    await waitFor(() => expect(getPayments).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, page_size: 20 })));
  });

  it('si falla la carga ofrece reintentar', async () => {
    const usuario = userEvent.setup();
    getPayments.mockRejectedValueOnce({ response: { status: 500, data: {} } });
    montar();
    expect(await screen.findByRole('alert')).toHaveTextContent(/no se pudieron cargar los pagos/i);
    await usuario.click(screen.getByRole('button', { name: /reintentar/i }));
    expect(await screen.findByRole('link', { name: 'RC-04418' })).toBeInTheDocument();
  });

  it('«Exportar» descarga con los filtros activos y «Registrar pago» lleva al alta', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('link', { name: 'RC-04418' });
    await usuario.selectOptions(screen.getByRole('combobox', { name: /método/i }), 'cash');
    await usuario.click(screen.getByRole('button', { name: /exportar/i }));
    expect(exportCsv).toHaveBeenCalledWith(expect.objectContaining({ payment_method: 'cash', month: MES_ACTUAL }));
    expect(exportCsv.mock.lastCall?.[0]).not.toHaveProperty('page');
    expect(screen.getByRole('link', { name: /registrar pago/i })).toHaveAttribute('href', '/payments/new');
  });

  it('sin permiso de registrar no ofrece «Registrar pago» y sin ver el equipo no pide usuarios', async () => {
    permisos.negar.add('payments.create');
    permisos.negar.add('team.view');
    montar();
    await screen.findByRole('link', { name: 'RC-04418' });
    expect(screen.queryByRole('link', { name: /registrar pago/i })).not.toBeInTheDocument();
    expect(getTeamMembers).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/endpoint|MVP|legacy|F3|USD/);
  });
});
