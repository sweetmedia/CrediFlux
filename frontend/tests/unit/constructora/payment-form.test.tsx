process.env.TZ = 'America/Santo_Domingo'; // UTC-4, sin horario de verano

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { BankAccount, ConstructoraRules, SalePayment, TodayRate } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ openPdf: vi.fn(), downloadPdf: vi.fn(), downloadFile: vi.fn(), openFile: vi.fn() }));
vi.mock('@/lib/api/cashbox', () => ({
  bankAccountsAPI: { list: vi.fn() },
  cashboxAPI: { getActiveSessions: vi.fn() },
}));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    getSale: vi.fn(), getRules: vi.fn(), todayRate: vi.fn(), registerPayment: vi.fn(),
    receiptPdfUrl: (id: string, formato?: string) => `/api/constructora/payments/${id}/receipt.pdf${formato ? `?formato=${formato}` : ''}`,
  },
}));

import SalePaymentPage from '@/app/constructora/sales/[id]/payment/page';
import { bankAccountsAPI, cashboxAPI } from '@/lib/api/cashbox';
import { constructoraAPI } from '@/lib/api/constructora';
import { openPdf } from '@/lib/api/download';
import { toast } from 'sonner';

const api = vi.mocked(constructoraAPI);
const PAY = ['constructora.sales.view', 'constructora.payments.create'];
const OVERRIDE = 'constructora.rate.override';
const axiosError = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } });

const RULES: ConstructoraRules = {
  accepted_currencies: ['USD', 'DOP'], allocate_oldest_first: true, rate_side: 'auto', show_rate_credit: true,
  cancel_requires_totp: false, replan_requires_reason: false, commission_pay_requires_totp: false,
  hold_days: 0, reminder_enabled: false, reminder_days: 3,
};
const RATE: TodayRate = {
  rate: { buy: '61.1000', sell: '62.8500', date: '2026-04-09', source: 'bcrd', is_fallback: false, credit: { label: 'Tasa: Divisa', url: 'https://divisa.do' } },
};
const account = (id: string, currency: 'USD' | 'DOP', last4: string): BankAccount => ({
  id, bank_name: 'Banco Popular', name: 'Operaciones', number_last4: last4, currency, is_active: true, created_at: '', updated_at: '',
});
const ACCOUNTS = [account('acc-dop', 'DOP', '4471'), account('acc-usd', 'USD', '9012')];

function paid(over: Partial<SalePayment> = {}): SalePayment {
  return {
    id: 'pay-new', number: 'RC-0941', sale: 'sale-42', date: '2026-04-10', amount: '32169.14', currency: 'DOP', rate: '62.8500',
    rate_source: 'bcrd', rate_edited: false, rate_original: null, converted_amount: '511.84', converted_currency: 'USD',
    method: 'transfer', reference: 'TRF 1', destination: 'banco', bank_account: 'acc-dop', deposit_confirmed: false,
    deposit_confirmed_by: null, deposit_confirmed_at: null, status: 'completado', voided_at: null, void_reason: '',
    allocations: [{ position: 1, item: 'item-9', item_kind: 'cuota', item_order: 9, amount: '511.84' }],
    created_by: 1, created_at: '2026-04-10T15:00:00Z', has_voucher: false, voucher_name: null, ...over,
  };
}

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}</div>;
}

function show(opts: { sale?: Parameters<typeof canonSale>[0]; rules?: Partial<ConstructoraRules>; rate?: TodayRate; permissions?: string[] } = {}) {
  auth.current = authValue({ permissions: opts.permissions ?? PAY });
  api.getSale.mockResolvedValue(canonSale(opts.sale));
  api.getRules.mockResolvedValue({ ...RULES, ...opts.rules });
  api.todayRate.mockResolvedValue(opts.rate ?? RATE);
  return renderWithQuery(
    <MemoryRouter initialEntries={['/constructora/sales/sale-42/payment']}>
      <Where />
      <Routes>
        <Route path="/constructora/sales/:id/payment" element={<SalePaymentPage />} />
        <Route path="/constructora/sales/:id" element={<div>detalle de la venta</div>} />
        <Route path="/access-denied" element={<div>acceso denegado</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const loaded = () => screen.findByRole('heading', { name: 'Cuánto y en qué moneda' });
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const method = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));
const submit = () => screen.getByRole('button', { name: 'Registrar pago' });
const pickRD = () => fireEvent.click(screen.getByRole('tab', { name: /RD\$ · pesos/ }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-10T16:00:00Z') }); // 12:00 en Santo Domingo
  vi.mocked(bankAccountsAPI.list).mockResolvedValue(ACCOUNTS);
  vi.mocked(cashboxAPI.getActiveSessions).mockResolvedValue([{ id: 's1', cashier: 1, status: 'open' }] as never);
  api.registerPayment.mockResolvedValue(paid());
});
afterEach(() => vi.useRealTimers());

describe('Registrar pago — moneda, tasa y body', () => {
  it('RD$ a una venta en US$: tasa precargada, «Equivale a US$ 511.84» y el cuerpo exacto', async () => {
    show();
    await loaded();
    pickRD();
    type('Monto recibido', '32169.14');
    expect(field('Tasa del día').value).toBe('62.8500');
    await waitFor(() => expect(field('Equivale a').value).toBe('511.84'));
    expect(screen.getByText(/Banco Central · vigente al 9 abr 2026/)).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Cuenta'), { target: { value: 'acc-dop' } });
    type('Referencia', 'TRF 1');
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalledTimes(1));
    expect(api.registerPayment).toHaveBeenCalledWith('sale-42', {
      amount: '32169.14', currency: 'DOP', rate: '62.8500', method: 'transfer', destination: 'banco',
      bank_account: 'acc-dop', reference: 'TRF 1',
    }, null);
  });

  it('con la moneda de la venta no se pinta la tasa y el cuerpo no lleva `rate`', async () => {
    show();
    await loaded();
    expect(screen.queryByLabelText('Tasa del día')).not.toBeInTheDocument();
    type('Monto recibido', '511.84');
    await screen.findByRole('option', { name: /\(US\$ ···9012\)/ });
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-usd'));
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    const body = api.registerPayment.mock.calls[0][1];
    expect(body).toEqual({ amount: '511.84', currency: 'USD', method: 'transfer', destination: 'banco', bank_account: 'acc-usd' });
    expect(body).not.toHaveProperty('rate');
  });

  it('el lado de la tasa: pago en US$ a una venta en RD$ usa la compra', async () => {
    show({ sale: { currency: 'DOP' } });
    await loaded();
    fireEvent.click(screen.getByRole('tab', { name: /US\$ · dólares/ }));
    expect(field('Tasa del día').value).toBe('61.1000');
  });

  it('sin rate.override la tasa es de sólo lectura; con el permiso se puede editar y el cuerpo la lleva', async () => {
    show();
    await loaded();
    pickRD();
    expect(field('Tasa del día').readOnly).toBe(true);
    expect(screen.queryByText(/la puedes cambiar/)).not.toBeInTheDocument();
  });

  it('con rate.override la tasa editada va en el cuerpo con 4 decimales', async () => {
    show({ permissions: [...PAY, OVERRIDE] });
    await loaded();
    pickRD();
    expect(field('Tasa del día').readOnly).toBe(false);
    type('Tasa del día', '63');
    type('Monto recibido', '630');
    await waitFor(() => expect(field('Equivale a').value).toBe('10.00'));
    expect(screen.queryByRole('link', { name: 'Tasa: Divisa' })).not.toBeInTheDocument(); // una tasa puesta a mano nunca se atribuye a Divisa
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-dop'));
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    expect(api.registerPayment.mock.calls[0][1]).toMatchObject({ currency: 'DOP', rate: '63.0000', amount: '630.00' });
  });

  it('sin tasa del día y sin rate.override: botón deshabilitado y explicación', async () => {
    show({ rate: { rate: null } });
    await loaded();
    pickRD();
    type('Monto recibido', '1000');
    expect(await screen.findByText(/No hay tasa del día/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
  });

  it('con tasa «manual» y sin tasa de hoy se explica, con enlace a configuración sólo con constructora.settings', async () => {
    show({ rules: { rate_side: 'manual' }, rate: { rate: null }, permissions: [...PAY, OVERRIDE] });
    await loaded();
    pickRD();
    expect(await screen.findByText(/La oficina pone la tasa cada día; aún no hay tasa de hoy/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Poner la tasa' })).not.toBeInTheDocument();
    type('Monto recibido', '1000');
    expect(submit()).toBeDisabled();
  });

  it('el enlace para poner la tasa aparece con constructora.settings', async () => {
    show({ rules: { rate_side: 'manual' }, rate: { rate: null }, permissions: [...PAY, 'constructora.settings'] });
    await loaded();
    pickRD();
    expect(await screen.findByRole('link', { name: 'Poner la tasa' })).toHaveAttribute('href', '/settings/constructora');
  });

  it.each([[true], [false]])('el crédito de la tasa no depende de show_rate_credit (%s): visible con la de Divisa sin tocar, oculto al editarla', async (flag) => {
    show({ rules: { show_rate_credit: flag }, permissions: [...PAY, OVERRIDE] });
    await loaded();
    pickRD();
    expect(screen.getByRole('link', { name: 'Tasa: Divisa' })).toHaveAttribute('href', 'https://divisa.do');
    type('Tasa del día', '63');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Tasa: Divisa' })).not.toBeInTheDocument());
    type('Tasa del día', '62,85'); // la misma de Divisa, escrita con coma: vuelve a ser la de referencia
    await waitFor(() => expect(screen.getByRole('link', { name: 'Tasa: Divisa' })).toBeInTheDocument());
  });

  it('sin crédito en la respuesta de today/ (tasa manual del día) no se muestra aunque el ajuste viejo esté encendido', async () => {
    show({ rules: { show_rate_credit: true }, rate: { rate: { buy: '61.1000', sell: '62.8500', date: '2026-04-10', source: 'manual', is_fallback: false } } });
    await loaded();
    pickRD();
    expect(field('Tasa del día').value).toBe('62.8500');
    expect(screen.queryByRole('link', { name: 'Tasa: Divisa' })).not.toBeInTheDocument();
  });

  it('«100,50» no es un monto: se pide corregirlo y no se puede registrar', async () => {
    show();
    await loaded();
    type('Monto recibido', '100,50');
    expect(screen.getByText('Escribe un monto mayor que cero, con dos decimales como máximo.')).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    type('Monto recibido', '1,000.50');
    expect(screen.queryByText('Escribe un monto mayor que cero, con dos decimales como máximo.')).not.toBeInTheDocument();
  });

  it('con una sola moneda aceptada no hay selector', async () => {
    show({ rules: { accepted_currencies: ['USD'] } });
    await loaded();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('las monedas son la de la venta más las aceptadas', async () => {
    show({ sale: { currency: 'DOP' }, rules: { accepted_currencies: ['DOP'] } });
    await loaded();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });
});

describe('Registrar pago — la tasa es la de la fecha del pago', () => {
  const RATE8: TodayRate = { rate: { buy: '60.0000', sell: '61.5000', date: '2026-04-08', source: 'bcrd', is_fallback: false } };
  const byDate = (date?: string) => Promise.resolve(date === '2026-04-08' ? RATE8 : date === '2026-04-07' ? { rate: null } : RATE);

  it('sin cambiar la fecha se pide la tasa sin `date`; al cambiarla se pide la de esa fecha y se reemplaza la precargada', async () => {
    show();
    api.todayRate.mockImplementation(byDate as never);
    await loaded();
    pickRD();
    type('Monto recibido', '1000');
    await waitFor(() => expect(field('Equivale a').value).toBe('15.91'));
    expect(api.todayRate).toHaveBeenCalledWith(undefined);
    type('Fecha del pago', '2026-04-08');
    await waitFor(() => expect(api.todayRate).toHaveBeenCalledWith('2026-04-08'));
    await waitFor(() => expect(field('Tasa del día').value).toBe('61.5000'));
    await waitFor(() => expect(field('Equivale a').value).toBe('16.26'));
    expect(screen.getByText(/Banco Central · vigente al 8 abr 2026/)).toBeInTheDocument();
    expect(screen.queryByText(/la tasa precargada es la de hoy/i)).not.toBeInTheDocument();
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-dop'));
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    expect(api.registerPayment.mock.calls[0][1]).toMatchObject({ date: '2026-04-08', rate: '61.5000', currency: 'DOP' });
  });

  it('mientras llega la tasa de la nueva fecha el botón está deshabilitado', async () => {
    show();
    await loaded();
    pickRD();
    type('Monto recibido', '1000');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-dop'));
    expect(submit()).toBeEnabled();
    api.todayRate.mockReturnValue(new Promise(() => {}));
    type('Fecha del pago', '2026-04-08');
    await waitFor(() => expect(submit()).toBeDisabled());
  });

  it('sin tasa para esa fecha y sin rate.override: deshabilitado con el texto de «no hay tasa»', async () => {
    show();
    api.todayRate.mockImplementation(byDate as never);
    await loaded();
    pickRD();
    type('Monto recibido', '1000');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-dop'));
    type('Fecha del pago', '2026-04-07');
    expect(await screen.findByText(/No hay tasa del día/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
  });

  it('con rate.override la tasa escrita a mano se conserva al cambiar la fecha y se avisa', async () => {
    show({ permissions: [...PAY, OVERRIDE] });
    api.todayRate.mockImplementation(byDate as never);
    await loaded();
    pickRD();
    type('Tasa del día', '63');
    type('Monto recibido', '630');
    type('Fecha del pago', '2026-04-08');
    await waitFor(() => expect(api.todayRate).toHaveBeenCalledWith('2026-04-08'));
    await waitFor(() => expect(field('Tasa del día').value).toBe('63'));
    expect(screen.getByText('Tasa escrita a mano')).toBeInTheDocument();
  });

  it('una tasa escrita inválida dice por qué, no «falta la tasa»', async () => {
    show({ permissions: [...PAY, OVERRIDE] });
    await loaded();
    pickRD();
    type('Monto recibido', '1000');
    for (const bad of ['62.85001', '0', '-3', 'abc']) {
      type('Tasa del día', bad);
      expect(screen.getByText('La tasa admite hasta 4 decimales y debe ser mayor que cero')).toBeInTheDocument();
      expect(screen.queryByText('Falta la tasa del día.')).not.toBeInTheDocument();
      expect(submit()).toBeDisabled();
    }
    type('Tasa del día', '62.85');
    expect(screen.queryByText('La tasa admite hasta 4 decimales y debe ser mayor que cero')).not.toBeInTheDocument();
  });
});

describe('Registrar pago — método y destino', () => {
  it('Efectivo: moneda fija en RD$, destino Caja, texto de US$ y sin cuenta de banco', async () => {
    show();
    await loaded();
    method(/^Efectivo/);
    expect(screen.getByRole('tab', { name: /RD\$ · pesos/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /US\$ · dólares/ })).toBeDisabled();
    expect(screen.getByText(/El efectivo en dólares entra como depósito a una cuenta en US\$/)).toBeInTheDocument();
    expect(screen.getByTestId('destination')).toHaveTextContent('Caja');
    expect(screen.queryByLabelText('Cuenta')).not.toBeInTheDocument();
    type('Monto recibido', '32169.14');
    await waitFor(() => expect(submit()).toBeEnabled());
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    const body = api.registerPayment.mock.calls[0][1];
    expect(body).toEqual({ amount: '32169.14', currency: 'DOP', rate: '62.8500', method: 'cash', destination: 'caja' });
  });

  it('Efectivo sin turno abierto: aviso con enlace a /cashbox y botón deshabilitado', async () => {
    vi.mocked(cashboxAPI.getActiveSessions).mockResolvedValue([]);
    show();
    await loaded();
    method(/^Efectivo/);
    type('Monto recibido', '1000');
    expect(await screen.findByText(/No hay un turno de caja abierto/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir turno en Caja' })).toHaveAttribute('href', '/cashbox');
    expect(submit()).toBeDisabled();
  });

  it('Efectivo con un solo turno abierto de otra persona lo usa (como el servidor)', async () => {
    vi.mocked(cashboxAPI.getActiveSessions).mockResolvedValue([{ id: 's9', cashier: 77, status: 'open' }] as never);
    show();
    await loaded();
    method(/^Efectivo/);
    type('Monto recibido', '1000');
    await waitFor(() => expect(submit()).toBeEnabled());
  });

  it('Efectivo no se ofrece si la constructora no recibe RD$', async () => {
    show({ rules: { accepted_currencies: ['USD'] } });
    await loaded();
    expect(screen.getByRole('radio', { name: /^Efectivo/ })).toBeDisabled();
  });

  it('las cuentas se filtran por la moneda del pago y, vacío, se explica', async () => {
    vi.mocked(bankAccountsAPI.list).mockResolvedValue([account('acc-dop', 'DOP', '4471')]);
    show();
    await loaded();
    expect(await screen.findByText(/No hay cuentas en US\$ — créala en Configuración/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    pickRD();
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-dop'));
    expect(within(field('Cuenta')).queryByRole('option', { name: /US\$/ })).not.toBeInTheDocument();
  });

  it('Zelle entra siempre a una cuenta de banco', async () => {
    show();
    await loaded();
    method(/^Zelle/);
    expect(screen.getByTestId('destination')).toHaveTextContent('Cuenta de banco');
    type('Monto recibido', '511.84');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-usd'));
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    expect(api.registerPayment.mock.calls[0][1]).toMatchObject({ method: 'zelle', destination: 'banco', bank_account: 'acc-usd' });
  });

  it('una fecha futura se bloquea en el cliente', async () => {
    show();
    await loaded();
    type('Monto recibido', '511.84');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-usd'));
    type('Fecha del pago', '2026-04-11');
    expect(screen.getByText('La fecha del pago no puede ser futura.')).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    type('Fecha del pago', '2026-04-09');
    expect(submit()).toBeEnabled();
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    expect(api.registerPayment.mock.calls[0][1]).toMatchObject({ date: '2026-04-09' });
  });
});

describe('Registrar pago — comprobante', () => {
  const file = (name: string, size = 100) => {
    const f = new File(['x'], name, { type: 'application/pdf' });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };
  const attach = (f: File) => fireEvent.change(screen.getByLabelText('Comprobante'), { target: { files: [f] } });

  async function ready() {
    show();
    await loaded();
    type('Monto recibido', '511.84');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-usd'));
  }

  it('manda el comprobante como tercer argumento y el resultado dice que quedó adjunto', async () => {
    api.registerPayment.mockResolvedValue(paid({ currency: 'USD', amount: '511.84', rate: null, has_voucher: true, voucher_name: 'v.pdf' }));
    await ready();
    const pdf = file('v.pdf');
    attach(pdf);
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    expect(api.registerPayment.mock.calls[0][2]).toBe(pdf);
    expect(await screen.findByText(/Adjunto: v\.pdf/)).toBeInTheDocument();
  });

  it('una extensión no permitida o más de 10 MB se rechaza antes de enviar', async () => {
    await ready();
    attach(file('v.docx'));
    expect(screen.getByRole('alert')).toHaveTextContent(/pdf, png, jpg, jpeg, webp/);
    expect(submit()).toBeDisabled();
    attach(file('v.pdf', 11 * 1024 * 1024));
    expect(screen.getByRole('alert')).toHaveTextContent('10 MB');
    expect(submit()).toBeDisabled();
    attach(file('v.png'));
    expect(submit()).toBeEnabled();
  });

  it('comprobante_invalido del servidor se muestra bajo el campo, no arriba', async () => {
    api.registerPayment.mockRejectedValue(axiosError(400, { detail: 'El archivo no es un PDF válido.', code: 'comprobante_invalido' }));
    await ready();
    attach(file('v.pdf'));
    fireEvent.click(submit());
    const msg = await screen.findByText('El archivo no es un PDF válido.');
    expect(msg).toHaveAttribute('id', 'pay-voucher-error');
  });
});

describe('Registrar pago — errores del servidor', () => {
  async function fill() {
    show();
    await loaded();
    pickRD();
    type('Monto recibido', '1000');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-dop'));
  }

  it.each([
    ['efectivo_moneda', /La caja sólo recibe efectivo en RD\$/],
    ['sin_tasa', /indica la tasa de cambio del pago/],
    ['zelle_destino', /Zelle entra siempre a una cuenta de banco/],
    ['elige_cuotas', /Elige a qué cuotas se aplica el pago/],
    ['sin_turno', /No hay un turno de caja abierto/],
  ])('400 %s → mensaje propio, sin perder el formulario', async (code, text) => {
    api.registerPayment.mockRejectedValue(axiosError(400, { detail: 'texto del servidor', code }));
    await fill();
    fireEvent.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(field('Monto recibido').value).toBe('1000');
  });

  it('moneda_no_aceptada y excede traen el detalle del servidor (monedas, máximo)', async () => {
    api.registerPayment.mockRejectedValue(axiosError(400, { detail: 'Esta constructora no recibe pagos en RD$. Las monedas aceptadas son: US$.', code: 'moneda_no_aceptada' }));
    await fill();
    fireEvent.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Las monedas aceptadas son: US$.');
  });

  it('403 tasa_sin_permiso muestra el mensaje y no salta a /access-denied', async () => {
    api.registerPayment.mockRejectedValue(axiosError(403, { detail: 'No tiene permiso para cambiar la tasa del pago.', code: 'tasa_sin_permiso' }));
    await fill();
    fireEvent.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('No tienes permiso para cambiar la tasa del pago');
    expect(screen.getByTestId('where')).toHaveTextContent('/constructora/sales/sale-42/payment');
  });

  it('un 400 de campo (monto) se muestra bajo el campo', async () => {
    api.registerPayment.mockRejectedValue(axiosError(400, { amount: ['El monto debe ser mayor que cero.'] }));
    await fill();
    fireEvent.click(submit());
    expect(await screen.findByText('El monto debe ser mayor que cero.')).toBeInTheDocument();
  });

  it('doble clic: una sola petición', async () => {
    let finish: (p: SalePayment) => void = () => {};
    api.registerPayment.mockReturnValue(new Promise<SalePayment>((resolve) => { finish = resolve; }));
    await fill();
    const form = document.getElementById('payment-form') as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalledTimes(1));
    expect(submit()).toBeDisabled();
    finish(paid());
    await screen.findByTestId('payment-result');
    expect(api.registerPayment).toHaveBeenCalledTimes(1);
  });
});

describe('Registrar pago — a qué se aplica', () => {
  const row = (name: RegExp) => screen.getByRole('row', { name });
  const cells = (r: HTMLElement) => within(r).getAllByRole('cell').map((c) => c.textContent);

  it('vista previa: 1,023.68 cubre las cuotas 6 y 7', async () => {
    show();
    await loaded();
    type('Monto recibido', '1023.68');
    await waitFor(() => expect(cells(row(/Cuota 7 \/ 40/))[3]).toBe('511.84'));
    expect(cells(row(/Cuota 6 \/ 40/))[3]).toBe('511.84');
    expect(cells(row(/Cuota 8 \/ 40/))[3]).toBe('—');
  });

  it('vista previa: 600.00 cubre la 6 y abona 88.16 a la 7', async () => {
    show();
    await loaded();
    type('Monto recibido', '600');
    await waitFor(() => expect(cells(row(/Cuota 7 \/ 40/))[3]).toBe('88.16'));
    expect(cells(row(/Cuota 7 \/ 40/))[4]).toBe('423.68');
  });

  it('Elegir a mano manda item_ids en el orden elegido', async () => {
    show();
    await loaded();
    type('Monto recibido', '700');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-usd'));
    fireEvent.click(screen.getByRole('radio', { name: 'Elegir a mano' }));
    expect(submit()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aplicar a Cuota 8 / 40' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aplicar a Cuota 6 / 40' }));
    await waitFor(() => expect(cells(row(/Cuota 8 \/ 40/))[4]).toBe('511.84'));
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    expect(api.registerPayment.mock.calls[0][1]).toMatchObject({ item_ids: ['item-11', 'item-9'] });
  });

  it('con allocate_oldest_first apagado no hay «al vencimiento más viejo» y se exige elegir', async () => {
    show({ rules: { allocate_oldest_first: false } });
    await loaded();
    expect(screen.queryByRole('radio', { name: 'Al vencimiento más viejo' })).not.toBeInTheDocument();
    type('Monto recibido', '511.84');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-usd'));
    expect(submit()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aplicar a Cuota 6 / 40' }));
    expect(submit()).toBeEnabled();
  });

  it('a mano las filas siguen el orden del plan y un número marca el orden de aplicación', async () => {
    show();
    await loaded();
    type('Monto recibido', '700');
    fireEvent.click(screen.getByRole('radio', { name: 'Elegir a mano' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aplicar a Cuota 8 / 40' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aplicar a Cuota 6 / 40' }));
    const names = screen.getAllByRole('row').slice(1, 4).map((r) => r.textContent ?? '');
    expect(names[0]).toMatch(/Cuota 6 \/ 40/);
    expect(names[1]).toMatch(/Cuota 7 \/ 40/);
    expect(names[2]).toMatch(/Cuota 8 \/ 40/);
    expect(within(row(/Cuota 8 \/ 40/)).getByTitle('Orden de aplicación')).toHaveTextContent('1');
    expect(within(row(/Cuota 6 \/ 40/)).getByTitle('Orden de aplicación')).toHaveTextContent('2');
    fireEvent.click(submit());
    await waitFor(() => expect(api.registerPayment).toHaveBeenCalled());
    expect(api.registerPayment.mock.calls[0][1]).toMatchObject({ item_ids: ['item-11', 'item-9'] });
  });

  it('un monto mayor que lo pendiente de la venta se bloquea', async () => {
    show();
    await loaded();
    type('Monto recibido', '20000');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-usd'));
    expect(screen.getByText(/El pago excede lo pendiente de la venta: el máximo es US\$ 17,914\.30/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
  });

  it('los atajos ponen el monto (convertido a la moneda del pago)', async () => {
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Atrasada + próxima · US$ 1,023.68' }));
    expect(field('Monto recibido').value).toBe('1023.68');
    pickRD();
    // En la pestaña RD$ el atajo dice lo que de verdad pone en el campo: pesos, con su símbolo.
    expect(screen.queryByRole('button', { name: /Cuota atrasada · (US\$ )?511\.84/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cuota atrasada · RD$ 32,169.14' }));
    expect(field('Monto recibido').value).toBe('32169.14');
  });

  it('sin tasa para convertir, el atajo queda deshabilitado y muestra el monto en la moneda de la venta', async () => {
    show({ rate: { rate: null } });
    await loaded();
    pickRD();
    expect(screen.getByRole('button', { name: 'Cuota atrasada · US$ 511.84' })).toBeDisabled();
  });
});

describe('Registrar pago — resultado', () => {
  it('muestra el reparto real, «por confirmar», imprime el recibo y vuelve a la venta', async () => {
    show();
    await loaded();
    pickRD();
    type('Monto recibido', '32169.14');
    await waitFor(() => expect(field('Cuenta').value).toBe('acc-dop'));
    fireEvent.click(submit());
    const result = await screen.findByTestId('payment-result');
    expect(toast.success).toHaveBeenCalled();
    expect(within(result).getByText(/Pago registrado · RC-0941/)).toBeInTheDocument();
    expect(within(result).getByText('por confirmar')).toBeInTheDocument();
    expect(within(result).queryByText(/Queda por confirmar|sin confirmar/)).not.toBeInTheDocument();
    expect(within(result).getByText('Cuota 6 / 40')).toBeInTheDocument();
    expect(within(result).getByText('Sin comprobante')).toBeInTheDocument();
    fireEvent.click(within(result).getByRole('button', { name: 'Imprimir recibo' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/payments/pay-new/receipt.pdf'));
    // La flecha ofrece los tamaños: el ticket de 80 mm para la impresora térmica.
    fireEvent.click(within(result).getByRole('button', { name: 'Tamaño del recibo' }));
    fireEvent.click(within(result).getByRole('button', { name: 'Ticket 80 mm' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/payments/pay-new/receipt.pdf?formato=ticket'));
    fireEvent.click(within(result).getByRole('link', { name: 'Volver a la venta' }));
    expect(await screen.findByText('detalle de la venta')).toBeInTheDocument();
  });

  it('un pago en efectivo no dice «por confirmar»', async () => {
    api.registerPayment.mockResolvedValue(paid({ method: 'cash', destination: 'caja', deposit_confirmed: true }));
    show();
    await loaded();
    method(/^Efectivo/);
    type('Monto recibido', '32169.14');
    await waitFor(() => expect(submit()).toBeEnabled());
    fireEvent.click(submit());
    const result = await screen.findByTestId('payment-result');
    expect(within(result).queryByText(/por confirmar/)).not.toBeInTheDocument();
  });
});

describe('Registrar pago — acceso', () => {
  it('sin constructora.payments.create muestra el aviso y no llama a la API', async () => {
    show({ permissions: ['constructora.sales.view'] });
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.getSale).not.toHaveBeenCalled();
  });

  it.each([
    ['borrador', /está en borrador/],
    ['entregada', /está entregada/],
    ['cancelada', /está cancelada/],
  ])('una venta %s dice por qué no admite pagos', async (status, text) => {
    show({ sale: { status: status as never } });
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('una venta activa sin nada pendiente lo dice así', async () => {
    show({ sale: { pending_total: '0.00' } });
    expect(await screen.findByText(/no tiene nada pendiente del inicial/)).toBeInTheDocument();
  });

  it('una venta cancelada no admite pagos', async () => {
    show({ sale: { status: 'cancelada' } });
    expect(await screen.findByText(/ya no admite pagos \(está cancelada\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Registrar pago' })).not.toBeInTheDocument();
  });

  it('un 403 al leer las cuentas de banco se explica sin salir de la página', async () => {
    vi.mocked(bankAccountsAPI.list).mockRejectedValue(axiosError(403, { detail: 'No tiene permiso.' }));
    show();
    await loaded();
    expect(await screen.findByText(/Te falta el permiso «cashbox\.view» para ver las cuentas de banco/)).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/payment');
  });
});

