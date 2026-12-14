process.env.TZ = 'America/Santo_Domingo';

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { kpiSets } from '@/lib/constructora/commissions';
import type { BankAccount, Commission, CommissionSummaryRow, ConstructoraRules, Project, Seller } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ downloadFile: vi.fn(), openPdf: vi.fn() }));
vi.mock('@/lib/api/cashbox', () => ({ bankAccountsAPI: { list: vi.fn() }, cashboxAPI: { getActiveSessions: vi.fn() } }));
vi.mock('@/lib/api/loans', () => ({ paymentsAPI: { getReverseAuthorizers: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    listCommissions: vi.fn(), commissionsSummary: vi.fn(), listProjects: vi.fn(), listSellers: vi.fn(), getRules: vi.fn(),
    payCommission: vi.fn(), payCommissionsBatch: vi.fn(), earnCommission: vi.fn(), setCommissionAmount: vi.fn(),
    cancelCommission: vi.fn(),
    commissionsExportUrl: () => '/api/constructora/commissions/export/',
    commissionReceiptPdfUrl: (id: string, formato?: string) => `/api/constructora/commissions/${id}/receipt.pdf${formato ? `?formato=${formato}` : ''}`,
  },
}));

import CommissionsPage from '@/app/constructora/commissions/page';
import { bankAccountsAPI } from '@/lib/api/cashbox';
import { constructoraAPI } from '@/lib/api/constructora';
import { downloadFile, openPdf } from '@/lib/api/download';
import { paymentsAPI } from '@/lib/api/loans';
import { toast } from 'sonner';

const api = vi.mocked(constructoraAPI);
const VIEW = ['constructora.commissions.view', 'constructora.sales.view'];
const MANAGE = [...VIEW, 'constructora.commissions.manage'];
const axiosError = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } });

const RULES: ConstructoraRules = {
  accepted_currencies: ['USD', 'DOP'], allocate_oldest_first: true, rate_side: 'auto', show_rate_credit: true,
  cancel_requires_totp: false, replan_requires_reason: false, commission_pay_requires_totp: false,
  hold_days: 0, reminder_enabled: false, reminder_days: 3,
};

function commission(over: Partial<Commission> = {}): Commission {
  return {
    id: 'c1', sale: 's1', sale_number: 'VT-2025-0031', customer_name: 'José Ureña', unit: 'u201', unit_label: 'Ed. 3 · 201',
    project: 'p1', project_name: 'Gabriel III', seller: 's7', seller_name: 'Carlos Tejada', seller_kind: 'externo',
    kind: 'porcentaje', value: '2.00', base: '145000.00', amount: '2900.00', currency: 'USD', amount_edited: false,
    earned_on: 'al_firmar', status: 'ganada', earned_at: '2026-04-02T15:00:00Z', paid_at: null, paid_reference: '',
    paid_destination: '', bank_account: null, cancel_reason: '', created_at: '2026-04-01T12:00:00Z', updated_at: '2026-04-02T15:00:00Z',
    ...over,
  };
}
const dop = (id: string, over: Partial<Commission> = {}) =>
  commission({ id, sale: `s-${id}`, sale_number: `VT-${id}`, customer_name: `Comprador ${id}`, currency: 'DOP', amount: '1500.00', base: '189600.00', kind: 'fijo', value: '1500.00', ...over });

const account = (id: string, currency: 'USD' | 'DOP', last4: string): BankAccount => ({
  id, bank_name: 'Banco Popular', name: 'Operaciones', number_last4: last4, currency, is_active: true, created_at: '', updated_at: '',
});
const summaryRow = (over: Partial<CommissionSummaryRow> = {}): CommissionSummaryRow => ({
  seller: 's7', seller_name: 'Carlos Tejada', seller_kind: 'externo', currency: 'USD',
  pendiente: { count: 1, amount: '3050.00' }, ganada: { count: 2, amount: '5750.00' }, pagada: { count: 1, amount: '3000.00' }, ...over,
});

const FICHA = { email: '', photo: null, id_type: '', id_number: '', phone: '', address: '', bank_name: '', bank_account_type: '', bank_account_number: '' } as const;
const SELLERS: Seller[] = [
  { id: 's7', name: 'Carlos Tejada', kind: 'externo', active_sales: 2, user: null, has_access: false, is_selling: true, is_active: true, notes: '', ...FICHA },
  { id: 's8', name: 'Yuli Martínez', kind: 'oficina', active_sales: 1, user: null, has_access: false, is_selling: true, is_active: true, notes: '', ...FICHA },
];
const PROJECTS = [
  { id: 'p1', name: 'Gabriel III', code: 'GAB', currency: 'USD', status: 'en_venta' },
  { id: 'p2', name: 'La Palma', code: 'PAL', currency: 'DOP', status: 'en_venta' },
] as Project[];

/** Como el servidor: con `status` devuelve sólo esas. */
function mockList(rows: Commission[]) {
  api.listCommissions.mockImplementation((async (params?: { status?: string }) => {
    const out = params?.status ? rows.filter((c) => c.status === params.status) : rows;
    // Copia: la caché de la consulta no debe compartir el arreglo que el test cambia a mano.
    return { count: out.length, next: null, previous: null, results: [...out] };
  }) as never);
}

const show = () => renderWithQuery(<MemoryRouter><CommissionsPage /></MemoryRouter>);
const kpi = (label: RegExp | string) => screen.getByText(label, { selector: '.cf-kpi__label' }).closest('.cf-kpi') as HTMLElement;
const codeInput = () => screen.getByLabelText('Código de verificación del autorizador') as HTMLInputElement;
const lastList = () => api.listCommissions.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-10T16:00:00Z') });
  auth.current = authValue({ permissions: MANAGE });
  mockList([commission()]);
  api.commissionsSummary.mockResolvedValue([summaryRow()]);
  api.listProjects.mockResolvedValue({ count: 2, next: null, previous: null, results: PROJECTS } as never);
  api.listSellers.mockResolvedValue(SELLERS);
  api.getRules.mockResolvedValue(RULES);
  api.payCommission.mockResolvedValue(commission({ status: 'pagada' }));
  vi.mocked(bankAccountsAPI.list).mockResolvedValue([account('acc-usd', 'USD', '9012'), account('acc-dop', 'DOP', '4471')]);
  vi.mocked(paymentsAPI.getReverseAuthorizers).mockResolvedValue([{ id: 3, full_name: 'Ana Dueña', role_label: 'Dueño' }] as never);
});
afterEach(() => vi.useRealTimers());

describe('kpiSets', () => {
  it('suma en centavos y por moneda; cuenta vendedores por tipo', () => {
    const sets = kpiSets([
      summaryRow({ currency: 'DOP', ganada: { count: 1, amount: '0.10' } }),
      summaryRow({ currency: 'DOP', seller: 's8', seller_kind: 'oficina', ganada: { count: 1, amount: '0.20' } }),
    ]);
    expect(sets).toHaveLength(1);
    expect(sets[0][0]).toMatchObject({ label: 'Ganadas por pagar', value: '0.30', currency: 'DOP' });
    expect(sets[0].at(-1)).toMatchObject({ label: 'Vendedores', value: 2, hint: '1 externo · 1 de oficina' });
  });
});

describe('Comisiones — cifras y filtros', () => {
  it('con resumen en US$ y RD$ hay dos juegos de KPI y ningún total mezcla monedas', async () => {
    api.commissionsSummary.mockResolvedValue([
      summaryRow(),
      summaryRow({ seller: 's8', seller_name: 'Yuli', seller_kind: 'oficina', currency: 'DOP', ganada: { count: 1, amount: '1500.00' }, pendiente: { count: 0, amount: '0.00' }, pagada: { count: 0, amount: '0.00' } }),
      summaryRow({ seller: 's9', seller_name: 'Marleny', seller_kind: 'externo', currency: 'USD', ganada: { count: 1, amount: '100.00' } }),
    ]);
    show();
    expect(await screen.findByText('Ganadas por pagar · US$', { selector: '.cf-kpi__label' })).toBeInTheDocument();
    expect(within(kpi('Ganadas por pagar · US$')).getByText('5,850.00')).toBeInTheDocument();
    expect(within(kpi('Ganadas por pagar · US$')).getByText('US$')).toBeInTheDocument();
    expect(within(kpi('Ganadas por pagar · RD$')).getByText('1,500.00')).toBeInTheDocument();
    expect(within(kpi('Ganadas por pagar · RD$')).getByText('RD$')).toBeInTheDocument();
    expect(screen.queryByText('7,350.00')).not.toBeInTheDocument();
    // «Vendedores: 2 externos · 1 de oficina»
    expect(within(kpi('Vendedores')).getByText('3')).toBeInTheDocument();
    expect(within(kpi('Vendedores')).getByText('2 externos · 1 de oficina')).toBeInTheDocument();
    for (const n of document.querySelectorAll('.cf-kpi__number')) expect(n.className).toContain('cf-kpi__number');
  });

  it('los filtros mandan from, to, project, seller, seller_kind y status; las fechas se rotulan «Ventas separadas entre»', async () => {
    show();
    await screen.findByText('José Ureña');
    expect(screen.getByText('Ventas separadas entre')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-03-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-03-31' } });
    fireEvent.change(screen.getByLabelText('Proyecto'), { target: { value: 'p1' } });
    fireEvent.change(await screen.findByLabelText('Vendedor'), { target: { value: 's7' } });
    fireEvent.change(screen.getByLabelText('Tipo de vendedor'), { target: { value: 'externo' } });
    fireEvent.click(screen.getByRole('tab', { name: /Ganadas/ }));
    await waitFor(() => expect(lastList()).toEqual({
      page_size: 500, project: 'p1', seller: 's7', seller_kind: 'externo', from: '2026-03-01', to: '2026-03-31', status: 'ganada',
    }));
    // El resumen lleva los mismos filtros, menos el estado.
    expect(api.commissionsSummary).toHaveBeenLastCalledWith({ project: 'p1', seller: 's7', seller_kind: 'externo', from: '2026-03-01', to: '2026-03-31' });
  });

  it('el filtro de vendedor incluye inactivos y el de proyecto, cerrados', async () => {
    api.listSellers.mockResolvedValue([...SELLERS, { id: 's9', name: 'Baja Inactiva', kind: 'oficina', active_sales: 0, user: null, has_access: false, is_selling: true, is_active: false, notes: '', ...FICHA }]);
    api.listProjects.mockResolvedValue({ count: 1, next: null, previous: null, results: [{ ...PROJECTS[0], id: 'p9', name: 'Torre Vieja', status: 'cerrado' }] } as never);
    show();
    expect(await screen.findByRole('option', { name: /Baja Inactiva/ })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: /Torre Vieja/ })).toBeInTheDocument();
  });

  it('muestra la regla (2 % / fijo), el tipo del vendedor y el estado con su nota', async () => {
    mockList([
      commission(),
      dop('f', { seller_kind: 'oficina', seller_name: 'Yuli Martínez', status: 'pagada', paid_at: '2025-08-20', paid_reference: 'TRF 7781', earned_at: null }),
    ]);
    show();
    await screen.findByText('José Ureña');
    expect(screen.getByText('2 %')).toBeInTheDocument();
    expect(screen.getByText('fijo')).toBeInTheDocument();
    expect(screen.getAllByText('externo').length).toBeGreaterThan(0);
    expect(screen.getAllByText('oficina').length).toBeGreaterThan(0);
    expect(screen.getByText('ganada 2 abr 2026')).toBeInTheDocument();
    expect(screen.getByText('20 ago 2025 · TRF 7781')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'José Ureña' })).toHaveAttribute('href', '/constructora/sales/s1');
  });

  it('se ordena por cabecera', async () => {
    mockList([commission({ id: 'a', customer_name: 'Zeta', amount: '10.00' }), commission({ id: 'b', customer_name: 'Alfa', amount: '99.00' })]);
    show();
    await screen.findByText('Zeta');
    fireEvent.click(screen.getByRole('button', { name: /Comprador/ }));
    const names = () => screen.getAllByRole('row').slice(1).map((r) => r.textContent ?? '');
    expect(names()[0]).toContain('Alfa');
  });
});

describe('Comisiones — permisos y acciones', () => {
  it('sin commissions.manage no hay acciones de gestión, selección ni «Pagar las ganadas» (el comprobante sí)', async () => {
    auth.current = authValue({ permissions: VIEW });
    show();
    await screen.findByText('José Ureña');
    expect(screen.queryByRole('button', { name: 'Cambiar monto' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pagar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pagar las ganadas/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(api.getRules).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Exportar' })).toBeInTheDocument();
  });

  it('«Pagar» sólo en ganada; «Marcar ganada» sólo en pendiente de regla manual; cambiar monto y cancelar no en pagada', async () => {
    mockList([
      commission({ id: 'g', customer_name: 'Ganada G' }),
      commission({ id: 'm', customer_name: 'Manual M', status: 'pendiente', earned_on: 'manual', earned_at: null }),
      commission({ id: 'a', customer_name: 'Auto A', status: 'pendiente', earned_on: 'al_firmar', earned_at: null }),
      commission({ id: 'p', customer_name: 'Pagada P', status: 'pagada' }),
      commission({ id: 'x', customer_name: 'Cancelada X', status: 'cancelada', cancel_reason: 'Venta cancelada' }),
    ]);
    show();
    await screen.findByText('Ganada G');
    const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
    const names = (r: HTMLElement) => within(r).queryAllByRole('button').map((b) => b.textContent);
    await waitFor(() => expect(within(row('Ganada G')).getByRole('button', { name: 'Pagar' })).toBeEnabled());
    expect(names(row('Ganada G'))).toEqual(['Cambiar monto', 'Pagar', 'Cancelar']);
    expect(names(row('Manual M'))).toEqual(['Cambiar monto', 'Marcar ganada', 'Cancelar']);
    expect(names(row('Auto A'))).toEqual(['Cambiar monto', 'Cancelar']);
    expect(names(row('Pagada P'))).toEqual(['Comprobante', '']);  // el comprobante y la flecha de tamaños
    fireEvent.click(within(row('Pagada P')).getByRole('button', { name: 'Comprobante' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/commissions/p/receipt.pdf'));
    fireEvent.click(within(row('Pagada P')).getByRole('button', { name: /^Tamaño/ }));
    fireEvent.click(within(row('Pagada P')).getByRole('button', { name: 'Ticket 80 mm' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/commissions/p/receipt.pdf?formato=ticket'));
    expect(names(row('Cancelada X'))).toEqual([]);
  });

  it('«Marcar ganada» llama a earn', async () => {
    mockList([commission({ status: 'pendiente', earned_on: 'manual', earned_at: null })]);
    api.earnCommission.mockResolvedValue(commission());
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar ganada' }));
    await waitFor(() => expect(api.earnCommission).toHaveBeenCalledWith('c1'));
  });

  it('«Cambiar monto» pide monto válido y motivo y los manda', async () => {
    api.setCommissionAmount.mockResolvedValue(commission({ amount: '3000.00' }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar monto' }));
    fireEvent.change(await screen.findByLabelText(/Monto nuevo/), { target: { value: '3000.505' } });
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Acuerdo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar monto' }));
    expect(await screen.findByText(/máximo 2 decimales/)).toBeInTheDocument();
    expect(api.setCommissionAmount).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Monto nuevo/), { target: { value: '3000.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar monto' }));
    await waitFor(() => expect(api.setCommissionAmount).toHaveBeenCalledWith('c1', { amount: '3000.50', reason: 'Acuerdo' }));
  });

  it('«Cancelar» pide el motivo', async () => {
    api.cancelCommission.mockResolvedValue(commission({ status: 'cancelada' }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar comisión' }));
    expect(await screen.findByText('Indica el motivo.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'Renunció' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar comisión' }));
    await waitFor(() => expect(api.cancelCommission).toHaveBeenCalledWith('c1', 'Renunció'));
  });
});

describe('Pagar una comisión', () => {
  const open = async () => {
    const pay = await screen.findByRole('button', { name: 'Pagar' });
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    return screen.findByRole('dialog');
  };

  it('una comisión en US$ no ofrece «Caja»: sólo banco, con cuentas en US$', async () => {
    show();
    const dialog = await open();
    expect(within(dialog).queryByRole('radio', { name: 'Caja' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'Banco' })).toBeChecked();
    const select = await within(dialog).findByLabelText('Cuenta');
    await waitFor(() => expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Elige la cuenta', 'Banco Popular · Operaciones (US$ ···9012)']));
  });

  it('una comisión en RD$ ofrece caja (por omisión) y banco', async () => {
    mockList([dop('1')]);
    show();
    const dialog = await open();
    expect(within(dialog).getByRole('radio', { name: 'Caja' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: 'Banco' })).toBeInTheDocument();
  });

  it('manda destino, cuenta, referencia y fecha; el doble clic es una sola petición', async () => {
    let resolve!: (c: Commission) => void;
    api.payCommission.mockReturnValue(new Promise((r) => { resolve = r; }) as never);
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByLabelText('Cuenta')).toHaveValue('acc-usd'));
    fireEvent.change(within(dialog).getByLabelText('Referencia'), { target: { value: ' TRF 55 ' } });
    const go = within(dialog).getByRole('button', { name: 'Pagar' });
    fireEvent.click(go);
    fireEvent.click(go);
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(api.payCommission).toHaveBeenCalledTimes(1));
    expect(api.payCommission).toHaveBeenCalledWith('c1', { destination: 'banco', bank_account: 'acc-usd', reference: 'TRF 55' });
    resolve(commission({ status: 'pagada' }));
    expect(await screen.findByText(/Se pagó 1 comisión por/)).toHaveTextContent('US$ 2,900.00');
  });

  it('la fecha sólo viaja si se cambió: con la de hoy el servidor pone la suya (la del tenant)', async () => {
    api.payCommission.mockResolvedValue(commission({ status: 'pagada' }));
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByLabelText('Cuenta')).toHaveValue('acc-usd'));
    fireEvent.change(within(dialog).getByLabelText('Fecha del pago'), { target: { value: '2026-04-08' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }));
    await waitFor(() => expect(api.payCommission).toHaveBeenCalledWith('c1', { destination: 'banco', bank_account: 'acc-usd', reference: '', date: '2026-04-08' }));
  });

  it('un 403 al leer las cuentas nombra el permiso que falta: cashbox.view', async () => {
    vi.mocked(bankAccountsAPI.list).mockRejectedValue(axiosError(403, { detail: 'No tiene permiso.' }));
    show();
    const dialog = await open();
    expect(await within(dialog).findByText(/Te falta el permiso «cashbox\.view» para ver las cuentas de banco/)).toBeInTheDocument();
  });

  it('un 400 {detail, code} se muestra en el diálogo y el diálogo sigue abierto', async () => {
    api.payCommission.mockRejectedValue(axiosError(400, { detail: 'Sólo se paga una comisión ganada; ésta está pagada.', code: 'estado' }));
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getByLabelText('Cuenta')).toHaveValue('acc-usd'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }));
    expect(await within(dialog).findByText('Sólo se paga una comisión ganada; ésta está pagada.')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Y la lista se vuelve a leer porque la fila ya cambió.
    await waitFor(() => expect(api.listCommissions.mock.calls.length).toBeGreaterThan(1));
  });

  it('con sin_turno la caja explica el turno', async () => {
    mockList([dop('1')]);
    api.payCommission.mockRejectedValue(axiosError(400, { detail: 'x', code: 'sin_turno' }));
    show();
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }));
    expect(await within(dialog).findByText(/No hay un turno de caja abierto/)).toBeInTheDocument();
  });

  it('sin la cuenta elegida no se puede pagar por banco; una fecha futura se rechaza', async () => {
    vi.mocked(bankAccountsAPI.list).mockResolvedValue([account('a1', 'USD', '1111'), account('a2', 'USD', '2222')]);
    show();
    const dialog = await open();
    await waitFor(() => expect(within(dialog).getAllByRole('option').length).toBe(3));
    expect(within(dialog).getByRole('button', { name: 'Pagar' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Cuenta'), { target: { value: 'a2' } });
    expect(within(dialog).getByRole('button', { name: 'Pagar' })).toBeEnabled();
    fireEvent.change(within(dialog).getByLabelText('Fecha del pago'), { target: { value: '2026-04-11' } });
    expect(within(dialog).getByText('La fecha del pago no puede ser futura.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Pagar' })).toBeDisabled();
  });
});

describe('Pagar con código (commission_pay_requires_totp)', () => {
  beforeEach(() => { api.getRules.mockResolvedValue({ ...RULES, commission_pay_requires_totp: true }); });

  async function openAndContinue() {
    const pay = await screen.findByRole('button', { name: 'Pagar' });
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText('Cuenta')).toHaveValue('acc-usd'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar' }));
    return screen.findByRole('alertdialog');
  }

  it('abre el diálogo del autorizador y manda authorizer_id + code con el pago', async () => {
    show();
    const dialog = await openAndContinue();
    expect(api.payCommission).not.toHaveBeenCalled();
    await waitFor(() => expect(within(dialog).getByLabelText('Autoriza')).toHaveValue('3'));
    expect(within(dialog).queryByLabelText(/Concepto|Motivo/)).not.toBeInTheDocument();
    fireEvent.change(codeInput(), { target: { value: '123456' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }));
    await waitFor(() => expect(api.payCommission).toHaveBeenCalledWith('c1', {
      destination: 'banco', bank_account: 'acc-usd', reference: '', authorizer_id: 3, code: '123456',
    }));
    expect(await screen.findByText(/Se pagó 1 comisión por/)).toBeInTheDocument();
  });

  it('un código errado deja el diálogo abierto con «Quedan N intentos» y sin código', async () => {
    api.payCommission.mockRejectedValue(axiosError(400, { code: ['Código incorrecto. Quedan 2 intentos.'] }));
    show();
    const dialog = await openAndContinue();
    await waitFor(() => expect(within(dialog).getByLabelText('Autoriza')).toHaveValue('3'));
    fireEvent.change(codeInput(), { target: { value: '000000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }));
    expect(await screen.findByText('Código incorrecto. Quedan 2 intentos.')).toBeInTheDocument();
    expect(codeInput().value).toBe('');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('el bloqueo (429) muestra el mensaje del servidor', async () => {
    api.payCommission.mockRejectedValue(axiosError(429, { detail: 'Demasiados intentos. Espera 15 minutos.' }));
    show();
    const dialog = await openAndContinue();
    await waitFor(() => expect(within(dialog).getByLabelText('Autoriza')).toHaveValue('3'));
    fireEvent.change(codeInput(), { target: { value: '111111' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }));
    expect(await screen.findByText('Demasiados intentos. Espera 15 minutos.')).toBeInTheDocument();
  });

  it('si las reglas no cargan no se ofrece pagar y se muestra el error', async () => {
    api.getRules.mockRejectedValue(axiosError(500, { detail: 'Error del servidor.' }));
    mockList([commission(), dop('2')]);
    show();
    expect(await screen.findByText(/Pagar comisiones queda deshabilitado/)).toBeInTheDocument();
    for (const b of screen.getAllByRole('button', { name: 'Pagar' })) expect(b).toBeDisabled();
    for (const c of screen.getAllByRole('checkbox')) expect(c).toBeDisabled();
    expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toBeDisabled();
  });
});

describe('Pagar las ganadas (lote)', () => {
  const tick = (name: RegExp | string) => fireEvent.click(screen.getByRole('checkbox', { name }));

  beforeEach(() => {
    mockList([dop('1', { amount: '0.10' }), dop('2', { amount: '0.20' }), commission({ id: 'u', sale_number: 'VT-U', customer_name: 'Comprador U' }), dop('3', { status: 'pendiente', earned_at: null })]);
  });

  async function ready() {
    show();
    await screen.findByText('Comprador 1');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /venta VT-1$/ })).toBeEnabled());
  }

  it('sólo las ganadas se pueden marcar', async () => {
    await ready();
    expect(screen.getAllByRole('checkbox', { name: /Marcar la comisión/ })).toHaveLength(3);
    expect(screen.getByText('Comprador 3').closest('tr')!.querySelector('input[type=checkbox]')).toBeNull();
    expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toBeDisabled();
  });

  it('el diálogo muestra cuántas y el total en centavos enteros con su símbolo; paga con ids y muestra {paid,total,currency}', async () => {
    api.payCommissionsBatch.mockResolvedValue({ paid: 2, total: '0.30', currency: 'DOP', commissions: [] });
    await ready();
    tick(/venta VT-1$/);
    tick(/venta VT-2$/);
    expect(screen.getByText(/Marcadas: 2 comisiones ganadas/)).toHaveTextContent('RD$ 0.30');
    fireEvent.click(screen.getByRole('button', { name: 'Pagar las ganadas (2)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('pay-count')).toHaveTextContent('2');
    expect(within(dialog).getByTestId('pay-total')).toHaveTextContent('RD$ 0.30');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar RD$ 0.30' }));
    await waitFor(() => expect(api.payCommissionsBatch).toHaveBeenCalledWith({
      ids: ['1', '2'], destination: 'caja', reference: '',
    }));
    expect(await screen.findByText(/Se pagaron 2 comisiones por/)).toHaveTextContent('RD$ 0.30');
    // La selección se limpia.
    expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toBeDisabled();
    for (const c of screen.getAllByRole('checkbox', { name: /Marcar la comisión/ })) expect(c).not.toBeChecked();
  });

  it('una selección que mezcla US$ y RD$ no se puede pagar y se explica antes de llamar', async () => {
    await ready();
    tick(/venta VT-1$/);
    tick(/venta VT-U$/);
    const button = screen.getByRole('button', { name: /Pagar las ganadas/ });
    expect(button).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('La selección mezcla US$ y RD$');
    expect(api.payCommissionsBatch).not.toHaveBeenCalled();
  });

  it('«Marcar todas las ganadas» marca las ganadas; cambiar un filtro vacía la selección', async () => {
    await ready();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Marcar todas las ganadas' }));
    expect(screen.getByRole('button', { name: 'Pagar las ganadas (3)' })).toBeDisabled(); // mezcla monedas
    fireEvent.click(screen.getByRole('checkbox', { name: 'Marcar todas las ganadas' }));
    tick(/venta VT-1$/);
    expect(screen.getByRole('button', { name: 'Pagar las ganadas (1)' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Tipo de vendedor'), { target: { value: 'oficina' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toBeDisabled());
    expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toHaveTextContent(/^Pagar las ganadas$/);
    await screen.findByText('Comprador 1');
    expect(screen.getByRole('checkbox', { name: /venta VT-1$/ })).not.toBeChecked();
  });

  it('una fila marcada que deja de estar a la vista no cuenta (cambia de pestaña)', async () => {
    await ready();
    tick(/venta VT-1$/);
    expect(screen.getByRole('button', { name: 'Pagar las ganadas (1)' })).toBeEnabled();
    fireEvent.click(screen.getByRole('tab', { name: /Pendientes/ }));
    await screen.findByText('Comprador 3');
    expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toBeDisabled();
  });

  it('monedas_mezcladas del servidor se muestra en el diálogo', async () => {
    api.payCommissionsBatch.mockRejectedValue(axiosError(400, { detail: 'Un lote lleva comisiones de una sola moneda (RD$ o US$): sepárelas.', code: 'monedas_mezcladas' }));
    await ready();
    tick(/venta VT-1$/);
    tick(/venta VT-2$/);
    fireEvent.click(screen.getByRole('button', { name: 'Pagar las ganadas (2)' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pagar RD$ 0.30' }));
    expect(await within(dialog).findByText(/de una sola moneda/)).toBeInTheDocument();
  });

  it('con código obligatorio el lote pide el autorizador y manda authorizer_id + code', async () => {
    api.getRules.mockResolvedValue({ ...RULES, commission_pay_requires_totp: true });
    api.payCommissionsBatch.mockResolvedValue({ paid: 2, total: '0.30', currency: 'DOP', commissions: [] });
    await ready();
    tick(/venta VT-1$/);
    tick(/venta VT-2$/);
    fireEvent.click(screen.getByRole('button', { name: 'Pagar las ganadas (2)' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar' }));
    const auth2 = await screen.findByRole('alertdialog');
    expect(within(auth2).queryByLabelText(/Concepto|Motivo/)).not.toBeInTheDocument();
    await waitFor(() => expect(within(auth2).getByLabelText('Autoriza')).toHaveValue('3'));
    fireEvent.change(codeInput(), { target: { value: '654321' } });
    fireEvent.click(within(auth2).getByRole('button', { name: 'Pagar las comisiones' }));
    await waitFor(() => expect(api.payCommissionsBatch).toHaveBeenCalledWith({
      ids: ['1', '2'], destination: 'caja', reference: '', authorizer_id: 3, code: '654321',
    }));
  });
});

describe('Exportar', () => {
  it('manda los filtros de la lista y el estado de la pestaña; no repite mientras exporta', async () => {
    let resolve!: () => void;
    vi.mocked(downloadFile).mockReturnValue(new Promise<void>((r) => { resolve = r; }));
    show();
    await screen.findByText('José Ureña');
    fireEvent.change(screen.getByLabelText('Proyecto'), { target: { value: 'p1' } });
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-03-01' } });
    fireEvent.click(screen.getByRole('tab', { name: /Pagadas/ }));
    await waitFor(() => expect(lastList()).toMatchObject({ status: 'pagada' }));
    const button = screen.getByRole('button', { name: 'Exportar' });
    fireEvent.click(button);
    fireEvent.click(button);
    const busy = await screen.findByRole('button', { name: 'Exportando…' });
    fireEvent.click(busy);
    expect(downloadFile).toHaveBeenCalledTimes(1);
    expect(downloadFile).toHaveBeenCalledWith('/api/constructora/commissions/export/', { project: 'p1', from: '2026-03-01', status: 'pagada' }, 'comisiones.csv');
    resolve();
    await screen.findByRole('button', { name: 'Exportar' });
  });

  it('demasiadas_filas se avisa con un toast', async () => {
    vi.mocked(downloadFile).mockRejectedValue(new Error('Hay más de 5,000 filas: filtra para exportar.'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Exportar' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Hay más de 5,000 filas: filtra para exportar.'));
  });
});

describe('Comisiones — errores de lectura', () => {
  it('un 403 del listado se explica', async () => {
    api.listCommissions.mockRejectedValue(axiosError(403, { detail: 'No tiene permiso para realizar esta acción.' }));
    show();
    expect(await screen.findByText('No tiene permiso para realizar esta acción.')).toBeInTheDocument();
  });

  it('sin permiso para ver comisiones no llama a la API', async () => {
    auth.current = authValue({ permissions: [] });
    show();
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.listCommissions).not.toHaveBeenCalled();
  });
});

describe('Ajustes de la ronda 1', () => {
  const tick = (name: RegExp | string) => fireEvent.click(screen.getByRole('checkbox', { name }));
  const readyBatch = async () => {
    show();
    await screen.findByText('Comprador 1');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /venta VT-1$/ })).toBeEnabled());
  };

  it('I1: no_ganada en el lote cierra el diálogo, avisa cuántas y el segundo intento manda sólo las que quedan', async () => {
    const rows = [dop('1'), dop('2'), dop('3')];
    mockList(rows);
    api.payCommissionsBatch.mockRejectedValueOnce(axiosError(400, { detail: 'Sólo se pagan comisiones ganadas', code: 'no_ganada', ids: ['2'] }));
    await readyBatch();
    tick(/venta VT-1$/); tick(/venta VT-2$/); tick(/venta VT-3$/);
    fireEvent.click(screen.getByRole('button', { name: 'Pagar las ganadas (3)' }));
    let dialog = await screen.findByRole('dialog');
    // Mientras tanto la comisión 2 se pagó en otra pantalla.
    rows[1] = dop('2', { status: 'pagada' });
    mockList(rows);
    fireEvent.click(within(dialog).getByRole('button', { name: /^Pagar RD\$/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('1 de las comisiones marcadas ya no se podían pagar. La lista se actualizó; revisa la selección y vuelve a pagar.')).toBeInTheDocument();
    const again = await screen.findByRole('button', { name: 'Pagar las ganadas (2)' });
    api.payCommissionsBatch.mockResolvedValue({ paid: 2, total: '3000.00', currency: 'DOP', commissions: [] });
    fireEvent.click(again);
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Pagar RD\$/ }));
    await waitFor(() => expect(api.payCommissionsBatch).toHaveBeenLastCalledWith(expect.objectContaining({ ids: ['1', '3'] })));
  });

  it('I1: no_existe también cierra el diálogo y avisa', async () => {
    mockList([dop('1'), dop('2')]);
    api.payCommissionsBatch.mockRejectedValue(axiosError(400, { detail: 'Hay comisiones que no existen.', code: 'no_existe', ids: ['1', '2'] }));
    await readyBatch();
    tick(/venta VT-1$/); tick(/venta VT-2$/);
    fireEvent.click(screen.getByRole('button', { name: 'Pagar las ganadas (2)' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^Pagar RD\$/ }));
    expect(await screen.findByText(/2 de las comisiones marcadas ya no se podían pagar/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('I2: más de 100 marcadas deshabilita el lote y lo explica', async () => {
    mockList(Array.from({ length: 101 }, (_, i) => dop(String(i + 1))));
    show();
    await screen.findByText('Comprador 1');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Marcar todas las ganadas' })).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Marcar todas las ganadas' }));
    expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toBeDisabled();
    expect(screen.getByText('Se pagan como máximo 100 comisiones por lote; hay 101 marcadas.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /venta VT-101$/ }));
    expect(screen.getByRole('button', { name: /Pagar las ganadas/ })).toBeEnabled();
  });

  it('M3: con código obligatorio, un error que no es del código vuelve al formulario con el mensaje', async () => {
    api.getRules.mockResolvedValue({ ...RULES, commission_pay_requires_totp: true });
    mockList([dop('1')]);
    api.payCommission.mockRejectedValue(axiosError(400, { detail: 'x', code: 'sin_turno' }));
    show();
    const pay = await screen.findByRole('button', { name: 'Pagar' });
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Continuar' }));
    const auth2 = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(auth2).getByLabelText('Autoriza')).toHaveValue('3'));
    fireEvent.change(codeInput(), { target: { value: '123456' } });
    fireEvent.click(within(auth2).getByRole('button', { name: 'Pagar' }));
    const form = await screen.findByRole('dialog');
    expect(await within(form).findByText(/No hay un turno de caja abierto/)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('M4: el paso del código pide sólo autorizador y código', async () => {
    api.getRules.mockResolvedValue({ ...RULES, commission_pay_requires_totp: true });
    show();
    const pay = await screen.findByRole('button', { name: 'Pagar' });
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    const form = await screen.findByRole('dialog');
    await waitFor(() => expect(within(form).getByLabelText('Cuenta')).toHaveValue('acc-usd'));
    fireEvent.click(within(form).getByRole('button', { name: 'Continuar' }));
    const auth2 = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(auth2).getByLabelText('Autoriza')).toHaveValue('3'));
    expect(within(auth2).getByRole('button', { name: 'Pagar' })).toBeDisabled();
    fireEvent.change(codeInput(), { target: { value: '123456' } });
    expect(within(auth2).getByRole('button', { name: 'Pagar' })).toBeEnabled();
  });

  it('M5: con desde > hasta no se manda el rango a lista, resumen ni exportación y «Exportar» queda deshabilitado', async () => {
    show();
    await screen.findByText('José Ureña');
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-04-10' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-04-01' } });
    expect(screen.getByText('La fecha inicial es posterior a la final.')).toBeInTheDocument();
    // Nunca viajan las dos fechas (ni la «hasta» sola): el rango al revés no se manda.
    expect(api.listCommissions.mock.calls.some(([p]) => (p as { to?: string }).to)).toBe(false);
    expect(api.commissionsSummary.mock.calls.some(([p]) => (p as { to?: string } | undefined)?.to)).toBe(false);
    expect(screen.getByRole('button', { name: 'Exportar' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-03-01' } });
    expect(screen.getByRole('button', { name: 'Exportar' })).toBeEnabled();
  });

  it('M6: un error de recarga de las reglas no cierra el diálogo abierto y deshabilita confirmar', async () => {
    const { client } = show();
    const pay = await screen.findByRole('button', { name: 'Pagar' });
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByLabelText('Cuenta')).toHaveValue('acc-usd'));
    api.getRules.mockRejectedValue(axiosError(500, { detail: 'caída' }));
    await client.refetchQueries({ queryKey: ['constructora', 'rules'] });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pagar' })).toBeDisabled());
  });
});
