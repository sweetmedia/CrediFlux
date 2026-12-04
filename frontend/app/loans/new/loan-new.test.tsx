import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMoney } from '@/lib/utils/currency';

const calculateLoan = vi.fn();
const createLoan = vi.fn();
const createCollateral = vi.fn();
const createGuarantor = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    calculateLoan: (...a: unknown[]) => calculateLoan(...a),
    createLoan: (...a: unknown[]) => createLoan(...a),
  },
  collateralsAPI: { createCollateral: (...a: unknown[]) => createCollateral(...a) },
  collectionsAPI: { createGuarantor: (...a: unknown[]) => createGuarantor(...a) },
}));

const getCustomers = vi.fn();
const getCustomer = vi.fn();
const guarantorCheck = vi.fn();
vi.mock('@/lib/api/customers', () => ({
  customersAPI: {
    getCustomers: (...a: unknown[]) => getCustomers(...a),
    getCustomer: (...a: unknown[]) => getCustomer(...a),
    guarantorCheck: (...a: unknown[]) => guarantorCheck(...a),
  },
}));

const getSettings = vi.fn();
vi.mock('@/lib/api/tenants', () => ({
  tenantsAPI: { getSettings: (...a: unknown[]) => getSettings(...a) },
}));

const getTemplates = vi.fn();
vi.mock('@/lib/api/contracts', () => ({
  contractTemplatesAPI: { getTemplates: (...a: unknown[]) => getTemplates(...a) },
}));

const validateCedula = vi.fn();
vi.mock('@/lib/api/cedula', () => ({
  cedulaAPI: { validate: (...a: unknown[]) => validateCedula(...a) },
}));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 7, full_name: 'María Fernández', tenant: 3 },
    tenant: { id: 3, name: 'Financiera Demo' },
  }),
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

// jsdom no implementa scrollTo
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import NewLoanPage from '@/app/loans/new/page';

const CLIENTE = {
  id: 'c-1',
  customer_id: 'C-0362',
  first_name: 'Yolanda',
  last_name: 'Reyes',
  full_name: 'Yolanda Reyes',
  id_number: '40211883452',
  phone: '+18295553307',
  status: 'active',
  monthly_income: 95000,
  credit_score: 708,
  total_loans: 1,
  active_loans: 0,
  in_arrears: false,
  guarantor_of: [],
};

const POLITICA = {
  default_interest_rate: 5,
  min_interest_rate: null,
  max_interest_rate: null,
  min_loan_amount: 0,
  max_loan_amount: null,
  min_loan_term_months: 1,
  max_loan_term_months: 360,
};

const PLANTILLAS = [
  { id: 't-1', name: 'Contrato estándar', is_active: true, is_default: true, loan_types: [] },
  { id: 't-2', name: 'Contrato personal con pagaré', is_active: true, is_default: false, loan_types: ['personal'] },
  { id: 't-3', name: 'Contrato de vehículo', is_active: true, is_default: false, loan_types: ['auto'] },
];

/** Respuesta de /calculate según el método: cada uno con su cuota. */
const CUOTA: Record<string, number> = { flat: 5000, saldo_insoluto: 6666.67, french: 5641.54, german: 6666.67 };
function calculo(body: { amortization_method: string; term: number; start_date: string }) {
  const pago = CUOTA[body.amortization_method];
  return Promise.resolve({
    payment_amount: String(pago),
    total_interest: '17698.48',
    total_loan: '67698.48',
    total_disbursed: '50000.00',
    schedule: Array.from({ length: body.term }, (_, i) => ({
      installment_number: i + 1,
      due_date: '2027-01-10',
      payment: String(pago),
      principal: '3141.54',
      interest: '2500.00',
      balance: String(50000 - 3141.54 * (i + 1)),
    })),
  });
}

function montar(url: string) {
  const router = createMemoryRouter(
    [
      { path: '/loans/new', element: <NewLoanPage /> },
      { path: '/loans/:id', element: <p>detalle del préstamo</p> },
      { path: '/loans', element: <p>lista</p> },
      { path: '/contract-templates', element: <p>plantillas</p> },
    ],
    { initialEntries: [url] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

/** Hoy + 1 mes con el mismo día (ajustado a fin de mes), como el asistente por defecto. */
function primerPagoEsperado() {
  const hoy = new Date();
  const fin = new Date(hoy.getFullYear(), hoy.getMonth() + 2, 0).getDate();
  const d = new Date(hoy.getFullYear(), hoy.getMonth() + 1, Math.min(hoy.getDate(), fin));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

type Usuario = ReturnType<typeof userEvent.setup>;

const continuar = (u: Usuario) => u.click(screen.getByRole('button', { name: /^continuar/i }));

/** Desde ?customer=c-1 hasta Revisión con un préstamo personal de RD$ 50,000 a 12 meses. */
async function llegarARevision(u: Usuario) {
  await screen.findByText(/perfil de crédito/i);
  await continuar(u);

  await screen.findByRole('heading', { name: 'Préstamo' });
  await u.click(screen.getByRole('radio', { name: /^Personal/ }));
  await u.type(screen.getByLabelText('Monto'), '50000');
  await continuar(u);

  await screen.findByRole('heading', { name: 'Términos' });
  await u.type(screen.getByLabelText('Plazo'), '12');
  await waitFor(() => expect(screen.getByText(formatMoney(5641.54, 'RD$ '), { selector: '[data-pay="french"]' })).toBeInTheDocument());
  await continuar(u);

  await screen.findByRole('heading', { name: 'Garantías' });
  await continuar(u);
  await screen.findByRole('heading', { name: 'Garantes' });
  await continuar(u);
  await screen.findByRole('heading', { name: 'Revisión' });
}

describe('nuevo préstamo en 6 pasos (/loans/new)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getCustomer.mockResolvedValue(CLIENTE);
    getCustomers.mockResolvedValue({ count: 1, next: null, previous: null, results: [CLIENTE] });
    guarantorCheck.mockResolvedValue({ is_customer: false, customer_id: null, guarantor_of: [] });
    getSettings.mockResolvedValue(POLITICA);
    getTemplates.mockResolvedValue({ count: 3, next: null, previous: null, results: PLANTILLAS });
    calculateLoan.mockImplementation(calculo);
    createLoan.mockResolvedValue({ id: 'l-1', contract: { id: 'k-1', contract_number: 'CT-2026-0007', status: 'pending_signature' } });
    createCollateral.mockResolvedValue({});
    createGuarantor.mockResolvedValue({});
  });

  it('no envía primer pago vacío y manda la plantilla elegida', async () => {
    const router = montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await llegarARevision(u);

    const select = screen.getByLabelText('Plantilla de contrato') as HTMLSelectElement;
    // Preseleccionada la plantilla por defecto que aplica al tipo.
    expect(select.value).toBe('t-1');
    // Sólo las activas que aplican a «personal».
    expect(within(select).queryByRole('option', { name: /vehículo/i })).toBeNull();
    await u.selectOptions(select, 't-2');
    await u.click(screen.getByRole('button', { name: /crear solicitud/i }));

    await waitFor(() => expect(createLoan).toHaveBeenCalledTimes(1));
    const body = createLoan.mock.calls[0][0];
    expect(Object.values(body)).not.toContain('');
    expect(body.first_payment_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body).toMatchObject({
      customer: 'c-1',
      loan_type: 'personal',
      principal_amount: 50000,
      interest_rate: 5,
      interest_type: 'french',
      term_months: 12,
      payment_frequency: 'monthly',
      payment_amount: 5641.54,
      contract_template: 't-2',
    });
    // La fecha de solicitud la pone el servidor (hoy); el desembolso previsto sólo define el primer pago.
    expect(body).not.toHaveProperty('application_date');
    expect(body).not.toHaveProperty('disbursement_date');
    expect(body.first_payment_date).toBe(primerPagoEsperado());
    expect(body).not.toHaveProperty('special_terms');
    expect(body).not.toHaveProperty('purpose');

    await waitFor(() => expect(router.state.location.pathname).toBe('/loans/l-1'));
    expect(toast.success).toHaveBeenCalledWith('Solicitud creada · contrato CT-2026-0007 pendiente de firma');
  });

  it('sin plantillas bloquea en revisión con enlace', async () => {
    getTemplates.mockResolvedValue({ count: 1, next: null, previous: null, results: [PLANTILLAS[2]] });
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await llegarARevision(u);

    expect(
      await screen.findByText('No hay una plantilla de contrato activa para este tipo. Crea o activa una en Contratos › Plantillas.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /plantillas/i })).toHaveAttribute('href', '/contract-templates');
    const crear = screen.getByRole('button', { name: /crear solicitud/i });
    expect(crear).toBeDisabled();
    await u.click(crear);
    expect(createLoan).not.toHaveBeenCalled();
  });

  it('error de política vuelve al paso Términos', async () => {
    const msg = 'La tasa 9.00% mensual excede el máximo de 8.00% mensual.';
    createLoan.mockRejectedValue({ response: { status: 400, data: { interest_rate: [msg] } } });
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await llegarARevision(u);
    await u.click(screen.getByRole('button', { name: /crear solicitud/i }));

    await screen.findByRole('heading', { name: 'Términos' });
    const pasos = screen.getByRole('navigation', { name: /pasos/i });
    expect(within(pasos).getByText('Términos').closest('[aria-current="step"]')).not.toBeNull();
    const tasa = screen.getByLabelText('Tasa mensual');
    expect(tasa).toHaveAttribute('aria-invalid', 'true');
    expect(tasa).toHaveAccessibleDescription(`Tasa mensual: ${msg}`);
    expect(screen.getByRole('alert')).toHaveTextContent(`Revise: Tasa mensual: ${msg}`);
    expect(screen.queryByText(/interest_rate/)).toBeNull();
  });

  it('muestra Sin tope cuando la política es null', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    expect(await screen.findByText(/Monto máximo: Sin tope/)).toBeInTheDocument();

    await u.click(screen.getByRole('radio', { name: /^Personal/ }));
    await u.type(screen.getByLabelText('Monto'), '50000');
    await continuar(u);
    await screen.findByRole('heading', { name: 'Términos' });
    expect(screen.getByText(/Tasa máxima: Sin tope/)).toBeInTheDocument();
  });

  it('la vista previa viene de /calculate', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    await u.click(screen.getByRole('radio', { name: /^Personal/ }));
    await u.type(screen.getByLabelText('Monto'), '50000');
    await continuar(u);
    await screen.findByRole('heading', { name: 'Términos' });
    await u.type(screen.getByLabelText('Plazo'), '12');

    // Cada método muestra la cuota que devolvió el servidor.
    await waitFor(() => expect(screen.getByText(formatMoney(5641.54, 'RD$ '), { selector: '[data-pay="french"]' })).toBeInTheDocument());
    expect(screen.getByText(formatMoney(5000, 'RD$ '), { selector: '[data-pay="flat"]' })).toBeInTheDocument();
    expect(calculateLoan).toHaveBeenCalledWith(
      expect.objectContaining({ principal_amount: '50000', interest_rate: '5', term: 12, payment_frequency: 'monthly', amortization_method: 'french' }),
    );
    // Vista previa: 6 primeras + la última (12), montos de la respuesta.
    const tabla = screen.getByRole('table');
    const filas = within(tabla).getAllByRole('row');
    expect(filas).toHaveLength(1 + 7);
    expect(within(filas[1]).getByText(formatMoney(5641.54, ''))).toBeInTheDocument();
    expect(within(filas[7]).getByText('12')).toBeInTheDocument();
  });

  it('prefill desde la calculadora', async () => {
    montar('/loans/new?customer=c-1&principal=75000&rate=4.5&term=12&frequency=monthly&method=german&start_date=2026-12-10');
    const u = userEvent.setup();
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    expect(screen.getByLabelText('Monto')).toHaveValue('75000');
    await u.click(screen.getByRole('radio', { name: /^Personal/ }));
    await continuar(u);

    await screen.findByRole('heading', { name: 'Términos' });
    expect(screen.getByLabelText('Tasa mensual')).toHaveValue('4.5');
    expect(screen.getByLabelText('Plazo')).toHaveValue('12');
    expect(screen.getByRole('radio', { name: /^Alemán/ })).toBeChecked();
    expect(screen.getByLabelText('Desembolso')).toHaveValue('2026-12-10');
    expect(screen.getByLabelText('Primer pago')).toHaveValue('10 · ene · 2027');
  });
});
