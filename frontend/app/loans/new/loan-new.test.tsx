import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

// Moneda de la configuración de la financiera (`/api/config/`); DOP salvo que la prueba la cambie.
const configMoneda = vi.hoisted(() => ({ currency: 'DOP' }));
vi.mock('@/lib/contexts/ConfigContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/ConfigContext')>()),
  useConfig: () => ({
    config: { currency: configMoneda.currency, currency_symbol: '', decimal_places: 2, company_name: 'Financiera Demo' },
    isLoading: false,
  }),
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

// jsdom no implementa scrollTo
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import NewLoanPage from '@/app/loans/new/page';
import { firstPaymentDate, montoPolitica, validateStep, type LoanDraft } from '@/app/loans/new/schema';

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

/** Desde ?customer=c-1 hasta Términos con un préstamo personal de RD$ 50,000. */
async function hastaTerminos(u: Usuario) {
  await screen.findByText(/perfil de crédito/i);
  await continuar(u);
  await screen.findByRole('heading', { name: 'Préstamo' });
  await u.click(screen.getByRole('radio', { name: /^Personal/ }));
  await u.type(screen.getByLabelText('Monto'), '50000');
  await continuar(u);
  await screen.findByRole('heading', { name: 'Términos' });
}

const cuotaFrances = (v: number) => screen.queryByText(formatMoney(v, 'RD$ '), { selector: '[data-pay="french"]' });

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

  it('no muestra cuotas viejas mientras llega el cálculo nuevo', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await hastaTerminos(u);
    await u.type(screen.getByLabelText('Plazo'), '12');
    await waitFor(() => expect(cuotaFrances(5641.54)).toBeInTheDocument());

    let responder: (v: unknown) => void = () => {};
    calculateLoan.mockImplementation(
      (body: { amortization_method: string; term: number; start_date: string }) =>
        new Promise((resolve) => {
          const prev = responder;
          responder = (v) => {
            prev(v);
            resolve(body.amortization_method === 'french' ? { ...(v as object) } : { payment_amount: '1', total_interest: '1', total_loan: '1', schedule: [] });
          };
        }),
    );
    // Cambio directo de un cálculo válido a otro (sin pasar por un plazo vacío).
    await u.click(screen.getByRole('radio', { name: 'Semanal' }));
    // Aún sin respuesta: la cuota mensual ya no se ve, ni la tabla con fechas semanales.
    expect(cuotaFrances(5641.54)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    await waitFor(() => expect(calculateLoan).toHaveBeenCalledWith(expect.objectContaining({ term: 48, payment_frequency: 'weekly' })));
    responder({ payment_amount: '2965.11', total_interest: '21162.64', total_loan: '71162.64', schedule: [] });
    await waitFor(() => expect(cuotaFrances(2965.11)).toBeInTheDocument());
  });

  it('error del servidor en el cliente se ve junto al cliente elegido', async () => {
    const msg = 'El cliente ya tiene 1 préstamo(s) vigente(s), el máximo permitido por la organización.';
    createLoan.mockRejectedValue({ response: { status: 400, data: { customer: [msg] } } });
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await llegarARevision(u);
    await u.click(screen.getByRole('button', { name: /crear solicitud/i }));

    await screen.findByRole('heading', { name: 'Cliente' });
    const tarjeta = screen.getByLabelText('Cliente elegido');
    expect(tarjeta).toHaveAttribute('aria-invalid', 'true');
    expect(tarjeta).toHaveAccessibleDescription(`Cliente: ${msg}`);
  });

  it('borrador con un cliente que ya no existe: lo quita con aviso', async () => {
    localStorage.setItem(
      'cf:loan-draft:3',
      JSON.stringify({ form: { customer: 'c-x', customer_name: 'Ana Vieja', principal_amount: '1000' }, step: 2, savedAt: new Date().toISOString() }),
    );
    getCustomer.mockImplementation((id: string) => (id === 'c-x' ? Promise.reject({ response: { status: 404 } }) : Promise.resolve(CLIENTE)));
    montar('/loans/new');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Continuar borrador' }));

    expect(await screen.findByText(/Ana Vieja ya no existe/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cliente' })).toBeInTheDocument();
    expect(screen.getByLabelText('Buscar cliente')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reintentar/i })).toBeNull();
  });

  it('sin_plantilla del servidor: se queda en revisión y deja volver a cargar las plantillas', async () => {
    createLoan.mockRejectedValue({
      response: {
        status: 400,
        data: {
          contract_template: ['No hay una plantilla de contrato activa para préstamos de tipo «Personal». Actívala o crea una en Contratos › Plantillas.'],
          code: 'sin_plantilla',
        },
      },
    });
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await llegarARevision(u);
    await u.click(screen.getByRole('button', { name: /crear solicitud/i }));

    expect(
      await screen.findByText('No hay una plantilla de contrato activa para este tipo. Crea o activa una en Contratos › Plantillas.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Revisión' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /crear solicitud/i })).toBeDisabled();

    await u.click(screen.getByRole('button', { name: /volver a cargar plantillas/i }));
    await waitFor(() => expect(getTemplates).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: /crear solicitud/i })).toBeEnabled());
  });

  it('al cambiar el tipo, la plantilla vuelve a la por defecto si la elegida no aplica', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await llegarARevision(u);
    await u.selectOptions(screen.getByLabelText('Plantilla de contrato'), 't-2');

    const pasos = screen.getByRole('navigation', { name: /pasos/i });
    await u.click(within(pasos).getByRole('button', { name: /Préstamo/ }));
    await u.click(await screen.findByRole('radio', { name: /^Negocio/ }));
    for (const paso of ['Términos', 'Garantías', 'Garantes', 'Revisión']) {
      await continuar(u);
      await screen.findByRole('heading', { name: paso });
    }
    const select = screen.getByLabelText('Plantilla de contrato') as HTMLSelectElement;
    expect(select.value).toBe('t-1');
    expect(within(select).queryByRole('option', { name: /personal/i })).toBeNull();
  });

  it('firstPaymentDate suma la gracia', () => {
    expect(firstPaymentDate('2027-01-15', 'monthly', '15')).toBe('2027-02-15');
    expect(firstPaymentDate('2027-01-15', 'monthly', '15', 10)).toBe('2027-02-25');
    expect(firstPaymentDate('2027-01-15', 'weekly', '', 3)).toBe('2027-01-25');
  });

  it('el formulario sugiere el primer pago con la gracia de la política', async () => {
    getSettings.mockResolvedValue({ ...POLITICA, default_grace_period_days: 10 });
    montar('/loans/new?customer=c-1&principal=75000&rate=4.5&term=12&frequency=monthly&method=german&start_date=2026-12-10');
    const u = userEvent.setup();
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    await u.click(screen.getByRole('radio', { name: /^Personal/ }));
    await continuar(u);
    await screen.findByRole('heading', { name: 'Términos' });
    const primer = screen.getByLabelText('Primer pago');
    expect(primer).toHaveValue('20 · ene · 2027');
    expect(primer).toHaveAccessibleDescription(/10 días de gracia/);
  });

  it('pago diario con demasiadas cuotas da un mensaje claro', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await hastaTerminos(u);
    await u.click(screen.getByRole('radio', { name: 'Diario' }));
    await u.type(screen.getByLabelText('Plazo'), '24');
    expect(screen.getByText(/720 cuotas; el máximo es 600/)).toBeInTheDocument();
    await continuar(u);
    expect(screen.getByLabelText('Plazo')).toHaveAccessibleDescription(/720 cuotas; el máximo es 600/);
    expect(screen.getByRole('heading', { name: 'Términos' })).toBeInTheDocument();
  });
});

describe('montos de la política con el símbolo de su moneda', () => {
  const usd = { default_currency: 'USD', min_loan_amount: '500', max_loan_amount: '20000' };

  it('montoPolitica usa el símbolo de la moneda por defecto', () => {
    const texto = montoPolitica(usd);
    expect(texto).toContain('US$');
    expect(texto).not.toContain('RD$');
    expect(montoPolitica({ min_loan_amount: '500', max_loan_amount: '20000' })).toContain('RD$');
  });

  it('los mensajes de monto fuera de la política usan el símbolo de la moneda por defecto', () => {
    const borrador = (monto: string) => ({ loan_type: 'personal', principal_amount: monto }) as unknown as LoanDraft;
    const alto = validateStep(2, borrador('30000'), usd).principal_amount;
    const bajo = validateStep(2, borrador('100'), usd).principal_amount;
    expect(alto).toContain('US$ 20,000');
    expect(bajo).toContain('US$ 500');
    expect(`${alto}${bajo}`).not.toContain('RD$');
  });
});

describe('asistente con una moneda por defecto distinta de DOP', () => {
  const sinRD = () => expect(document.body.textContent ?? '').not.toContain('RD$');

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getCustomer.mockResolvedValue({ ...CLIENTE, monthly_income_currency: 'EUR' });
    getCustomers.mockResolvedValue({ count: 1, next: null, previous: null, results: [CLIENTE] });
    guarantorCheck.mockResolvedValue({ is_customer: false, customer_id: null, guarantor_of: [] });
    getSettings.mockResolvedValue({ ...POLITICA, default_currency: 'USD', max_loan_amount: '90000' });
    getTemplates.mockResolvedValue({ count: 3, next: null, previous: null, results: PLANTILLAS });
    calculateLoan.mockImplementation(calculo);
    createLoan.mockResolvedValue({ id: 'l-1', contract: { id: 'k-1', contract_number: 'CT-2026-0007', status: 'pending_signature' } });
    createCollateral.mockResolvedValue({});
    createGuarantor.mockResolvedValue({});
  });

  it('el ingreso del cliente lleva el símbolo de su propia moneda, no el de la financiera', async () => {
    montar('/loans/new?customer=c-1');
    await screen.findByText(/perfil de crédito/i);
    expect(screen.getByText(formatMoney(95000, '€ ', 0))).toBeInTheDocument();
    sinRD();
  });

  it('monto, términos, garantías, garantes y revisión usan el símbolo de la moneda por defecto', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    await u.click(screen.getByRole('radio', { name: /^Personal/ }));
    await u.type(screen.getByLabelText('Monto'), '50000');
    expect(screen.getAllByText('US$').length).toBeGreaterThan(0);
    sinRD();
    await continuar(u);

    await screen.findByRole('heading', { name: 'Términos' });
    await u.type(screen.getByLabelText('Plazo'), '12');
    await waitFor(() => expect(screen.getByText(formatMoney(5641.54, 'US$ '), { selector: '[data-pay="french"]' })).toBeInTheDocument());
    // Barra lateral: monto, cuota estimada y tope de la política.
    expect(screen.getAllByText(formatMoney(50000, 'US$ ')).length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain(formatMoney(90000, 'US$ ', 0));
    sinRD();
    await continuar(u);

    await screen.findByRole('heading', { name: 'Garantías' });
    await u.click(screen.getByRole('radio', { name: /^Equipo/ }));
    expect(screen.getAllByText('US$').length).toBeGreaterThan(0);
    sinRD();
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    await continuar(u);
    await screen.findByRole('heading', { name: 'Garantes' });
    await u.click(screen.getAllByRole('button', { name: /agregar garante/i })[0]);
    expect(screen.getAllByText('US$').length).toBeGreaterThan(0);
    sinRD();
  });

  it('la revisión muestra los montos del préstamo en la moneda por defecto y el ingreso en la suya', async () => {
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
    await waitFor(() => expect(screen.getByText(formatMoney(5641.54, 'US$ '), { selector: '[data-pay="french"]' })).toBeInTheDocument());
    await continuar(u);
    await screen.findByRole('heading', { name: 'Garantías' });
    await continuar(u);
    await screen.findByRole('heading', { name: 'Garantes' });
    await continuar(u);
    await screen.findByRole('heading', { name: 'Revisión' });
    expect(document.body.textContent).toContain(formatMoney(50000, 'US$ '));
    expect(document.body.textContent).toContain(formatMoney(95000, '€ ', 0));
    sinRD();
  });
});

describe('préstamo en otra moneda admitida', () => {
  /** DOP por defecto sin tope + USD con tope de US$ 5,000. */
  const DOP_USD = {
    ...POLITICA,
    default_currency: 'DOP',
    allow_multiple_currencies: true,
    supported_currencies: ['USD'],
    currency_limits: { USD: { min_loan_amount: null, max_loan_amount: '5000.00' } },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getCustomer.mockResolvedValue(CLIENTE);
    getCustomers.mockResolvedValue({ count: 1, next: null, previous: null, results: [CLIENTE] });
    guarantorCheck.mockResolvedValue({ is_customer: false, customer_id: null, guarantor_of: [] });
    getSettings.mockResolvedValue(DOP_USD);
    getTemplates.mockResolvedValue({ count: 3, next: null, previous: null, results: PLANTILLAS });
    calculateLoan.mockImplementation(calculo);
    createLoan.mockResolvedValue({ id: 'l-1', contract: { id: 'k-1', contract_number: 'CT-2026-0007', status: 'pending_signature' } });
    createCollateral.mockResolvedValue({});
    createGuarantor.mockResolvedValue({});
  });

  async function hastaPrestamo(u: Usuario) {
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    await u.click(screen.getByRole('radio', { name: /^Personal/ }));
  }

  it('con una sola moneda admitida no hay selector de moneda', async () => {
    getSettings.mockResolvedValue(POLITICA);
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await hastaPrestamo(u);
    expect(screen.queryByLabelText('Moneda')).toBeNull();
  });

  it('en US$ valida contra el tope de US$; en RD$ no', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await hastaPrestamo(u);
    const moneda = await screen.findByLabelText('Moneda');
    expect(moneda).toHaveValue('DOP');
    await u.selectOptions(moneda, 'USD');
    expect(screen.getByText(/Monto máximo: US\$ 5,000/)).toBeInTheDocument();
    await u.type(screen.getByLabelText('Monto'), '6000');
    await continuar(u);
    expect(screen.getByLabelText('Monto')).toHaveAccessibleDescription(/El monto pasa el máximo de la política \(US\$ 5,000\)\./);

    await u.selectOptions(screen.getByLabelText('Moneda'), 'DOP');
    await continuar(u);
    await screen.findByRole('heading', { name: 'Términos' });
  });

  it('crea el préstamo en US$: cálculo, montos y cuerpo en US$; la garantía en RD$', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await hastaPrestamo(u);
    await u.selectOptions(await screen.findByLabelText('Moneda'), 'USD');
    await u.type(screen.getByLabelText('Monto'), '4000');
    await continuar(u);

    await screen.findByRole('heading', { name: 'Términos' });
    await u.type(screen.getByLabelText('Plazo'), '12');
    await waitFor(() => expect(screen.getByText(formatMoney(5641.54, 'US$ '), { selector: '[data-pay="french"]' })).toBeInTheDocument());
    expect(calculateLoan).toHaveBeenCalledWith(expect.objectContaining({ currency: 'USD', amortization_method: 'french' }));
    expect(screen.getAllByText(formatMoney(4000, 'US$ ')).length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain(formatMoney(5000, 'US$ ', 0));
    await continuar(u);

    await screen.findByRole('heading', { name: 'Garantías' });
    await u.click(screen.getByRole('radio', { name: /^Equipo/ }));
    // El valor tasado de la garantía se guarda en la moneda por defecto.
    expect(screen.getAllByText('RD$').length).toBeGreaterThan(0);
    await u.click(screen.getByRole('button', { name: 'Quitar' }));
    await continuar(u);
    await screen.findByRole('heading', { name: 'Garantes' });
    await continuar(u);
    await screen.findByRole('heading', { name: 'Revisión' });
    expect(document.body.textContent).toContain(formatMoney(4000, 'US$ '));

    await u.click(screen.getByRole('button', { name: /crear solicitud/i }));
    await waitFor(() => expect(createLoan).toHaveBeenCalledTimes(1));
    expect(createLoan.mock.calls[0][0]).toMatchObject({
      principal_amount: 4000,
      principal_amount_currency: 'USD',
      payment_amount: 5641.54,
      payment_amount_currency: 'USD',
    });
  });

  it('la moneda llega de la calculadora', async () => {
    montar('/loans/new?customer=c-1&principal=4000&currency=USD');
    const u = userEvent.setup();
    await hastaPrestamo(u);
    expect(await screen.findByLabelText('Moneda')).toHaveValue('USD');
  });
});

describe('LTV y cuota / ingreso sólo en la misma moneda', () => {
  const DOP_USD = {
    ...POLITICA,
    default_currency: 'DOP',
    allow_multiple_currencies: true,
    supported_currencies: ['USD'],
    currency_limits: { USD: { min_loan_amount: null, max_loan_amount: '5000.00' } },
  };
  const NOTA = 'No se compara: el préstamo está en otra moneda';
  const valorDe = (dt: string) => screen.getByText(dt, { selector: 'dt' }).nextElementSibling as HTMLElement;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getCustomer.mockResolvedValue(CLIENTE); // ingreso RD$ 95,000 (sin moneda: la por defecto)
    getCustomers.mockResolvedValue({ count: 1, next: null, previous: null, results: [CLIENTE] });
    guarantorCheck.mockResolvedValue({ is_customer: false, customer_id: null, guarantor_of: [] });
    getSettings.mockResolvedValue(DOP_USD);
    getTemplates.mockResolvedValue({ count: 3, next: null, previous: null, results: PLANTILLAS });
    calculateLoan.mockImplementation(calculo);
  });

  /** Hasta Revisión con una garantía tasada en RD$ 200,000. */
  async function revisionConGarantia(u: Usuario, moneda: string, monto: string) {
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    await u.click(screen.getByRole('radio', { name: /^Personal/ }));
    await u.selectOptions(await screen.findByLabelText('Moneda'), moneda);
    await u.type(screen.getByLabelText('Monto'), monto);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Términos' });
    await u.type(screen.getByLabelText('Plazo'), '12');
    await waitFor(() => expect(screen.getByText(/^(RD|US)\$ 5,641\.54$/, { selector: '[data-pay="french"]' })).toBeInTheDocument());
    await continuar(u);
    await screen.findByRole('heading', { name: 'Garantías' });
    await u.click(screen.getByRole('radio', { name: /^Equipo/ }));
    await u.type(screen.getByLabelText('Valor tasado'), '200000');
    await continuar(u);
    await screen.findByRole('heading', { name: 'Garantes' });
    await continuar(u);
    await screen.findByRole('heading', { name: 'Revisión' });
  }

  it('en la moneda por defecto calcula LTV y cuota / ingreso', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await revisionConGarantia(u, 'DOP', '50000');
    expect(valorDe('LTV')).toHaveTextContent('25.0%');
    expect(valorDe('Cuota / ingreso')).toHaveTextContent('5.9%');
    expect(screen.queryByText(NOTA)).toBeNull();
  });

  it('un préstamo en US$ no compara con la garantía ni con el ingreso en RD$', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await revisionConGarantia(u, 'USD', '4000');
    expect(valorDe('LTV')).toHaveTextContent('—');
    expect(valorDe('LTV')).toHaveAttribute('title', NOTA);
    expect(valorDe('Cuota / ingreso')).toHaveTextContent('—');
    expect(valorDe('Cuota / ingreso')).toHaveAttribute('title', NOTA);
    expect(screen.getAllByText(NOTA).length).toBeGreaterThan(0);
  });

  it('un ingreso guardado en US$ sí se compara con un préstamo en US$', async () => {
    getCustomer.mockResolvedValue({ ...CLIENTE, monthly_income: 9500, monthly_income_currency: 'USD' });
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await revisionConGarantia(u, 'USD', '4000');
    expect(valorDe('Cuota / ingreso')).toHaveTextContent('59.4%');
  });
});

describe('sin política cargada', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getCustomer.mockResolvedValue({ ...CLIENTE, monthly_income_currency: 'USD' });
    getCustomers.mockResolvedValue({ count: 1, next: null, previous: null, results: [CLIENTE] });
    guarantorCheck.mockResolvedValue({ is_customer: false, customer_id: null, guarantor_of: [] });
    getSettings.mockRejectedValue(new Error('sin red'));
    getTemplates.mockResolvedValue({ count: 3, next: null, previous: null, results: PLANTILLAS });
    calculateLoan.mockImplementation(calculo);
    configMoneda.currency = 'USD';
  });
  afterEach(() => {
    configMoneda.currency = 'DOP';
  });

  it('la moneda es la por defecto de la configuración de la financiera, no RD$', async () => {
    montar('/loans/new?customer=c-1');
    const u = userEvent.setup();
    await screen.findByText(/perfil de crédito/i);
    await continuar(u);
    await screen.findByRole('heading', { name: 'Préstamo' });
    await u.type(screen.getByLabelText('Monto'), '50000');
    expect(screen.getAllByText('US$').length).toBeGreaterThan(0);
    expect(document.body.textContent ?? '').not.toContain('RD$');
  });
});
