process.env.TZ = 'America/Santo_Domingo';

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { ConstructoraRules, SaleDetail, SalePayment } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ openPdf: vi.fn(), downloadPdf: vi.fn(), downloadFile: vi.fn(), openFile: vi.fn() }));
vi.mock('@/lib/api/customers', () => ({ customersAPI: { getCustomers: vi.fn() } }));
vi.mock('@/lib/api/loans', () => ({ paymentsAPI: { getReverseAuthorizers: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    getSale: vi.fn(), getRules: vi.fn(), planRevisions: vi.fn(), notifications: vi.fn(),
    voidPayment: vi.fn(), confirmDeposit: vi.fn(), setVoucher: vi.fn(), clearVoucher: vi.fn(),
    balancePdfUrl: (id: string, formato?: string) => `/api/constructora/sales/${id}/balance.pdf${formato ? `?formato=${formato}` : ''}`,
    statementPdfUrl: (id: string) => `/api/constructora/sales/${id}/statement.pdf`,
    promisePdfUrl: (id: string) => `/api/constructora/sales/${id}/promise.pdf`,
    receiptPdfUrl: (id: string, formato?: string) => `/api/constructora/payments/${id}/receipt.pdf${formato ? `?formato=${formato}` : ''}`,
    voucherUrl: (id: string) => `/api/constructora/payments/${id}/voucher/`,
  },
}));

import SaleDetailPage from '@/app/constructora/sales/[id]/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { paymentsAPI } from '@/lib/api/loans';
import { toast } from 'sonner';

const api = vi.mocked(constructoraAPI);
const VIEW = 'constructora.sales.view';
const VOID = 'constructora.payments.void';
const CONFIRM = 'constructora.payments.confirm_deposit';
const CREATE = 'constructora.payments.create';
const axiosError = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } });
const RULES: ConstructoraRules = {
  accepted_currencies: ['USD', 'DOP'], allocate_oldest_first: true, rate_side: 'auto', show_rate_credit: true,
  cancel_requires_totp: false, replan_requires_reason: false, commission_pay_requires_totp: false,
  hold_days: 0, reminder_enabled: false, reminder_days: 3,
};

function payment(over: Partial<SalePayment> = {}): SalePayment {
  return {
    id: 'pay-5', number: 'RC-0902', sale: 'sale-42', date: '2026-02-28', amount: '511.84', currency: 'USD', rate: null,
    rate_source: 'none', rate_edited: false, rate_original: null, converted_amount: '511.84', converted_currency: 'USD',
    method: 'transfer', reference: '', destination: 'banco', bank_account: 'acc', deposit_confirmed: false,
    deposit_confirmed_by: null, deposit_confirmed_at: null, status: 'completado', voided_at: null, void_reason: '',
    allocations: [{ position: 1, item: 'item-9', item_kind: 'cuota', item_order: 9, amount: '511.84' }],
    created_by: 1, created_at: '2026-02-28T15:00:00Z', has_voucher: false, voucher_name: null, ...over,
  };
}

function show(permissions: string[], sale: Partial<SaleDetail> = {}) {
  auth.current = authValue({ permissions: [VIEW, ...permissions] });
  api.getSale.mockResolvedValue(canonSale({ payments: [payment()], ...sale }));
  api.getRules.mockResolvedValue(RULES);
  return renderWithQuery(
    <MemoryRouter initialEntries={['/constructora/sales/sale-42']}>
      <Routes><Route path="/constructora/sales/:id" element={<SaleDetailPage />} /></Routes>
    </MemoryRouter>,
  );
}
const loaded = () => screen.findByText('Pagos recibidos');
/** Las acciones de un pago (comprobante, confirmar depósito, anular) viven en el menú «Más» de su fila. */
const moreButton = (number: string) => screen.queryByRole('button', { name: `Más acciones del pago ${number}` });
async function rowAction(name: string, number = 'RC-0902') {
  await screen.findByRole('button', { name: `Más acciones del pago ${number}` });
  fireEvent.click(moreButton(number) as HTMLElement);
  return screen.getByRole('menuitem', { name });
}
/** Las opciones que ofrece el menú de la fila (vacío si la fila no tiene menú); lo deja cerrado. */
function rowActions(number = 'RC-0902'): string[] {
  if (!moreButton(number)) return [];
  fireEvent.click(moreButton(number) as HTMLElement);
  const names = screen.queryAllByRole('menuitem').map((i) => i.textContent ?? '');
  fireEvent.click(moreButton(number) as HTMLElement);
  return names;
}
const codeInput = () => screen.getByLabelText('Código de verificación del autorizador') as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-10T16:00:00Z') });
  api.planRevisions.mockResolvedValue([]);
  api.notifications.mockResolvedValue([]);
  vi.mocked(paymentsAPI.getReverseAuthorizers).mockResolvedValue([{ id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' }] as never);
});
afterEach(() => vi.useRealTimers());

async function openVoid() {
  fireEvent.click(await rowAction('Anular'));
  fireEvent.change(await screen.findByLabelText(/Motivo/), { target: { value: 'Depositado dos veces' } });
  await waitFor(() => expect(screen.getByLabelText('Autoriza')).toHaveValue('7'));
  fireEvent.change(codeInput(), { target: { value: '123456' } });
  return screen.getByRole('button', { name: 'Anular pago' });
}

describe('Anular un pago con código', () => {
  it('sin payments.void no se dibuja «Anular»; tampoco en una venta entregada', async () => {
    show([CREATE]);
    await loaded();
    expect(rowActions()).not.toContain('Anular');
  });

  it('en una venta entregada no se ofrece anular', async () => {
    show([VOID], { status: 'entregada' });
    await loaded();
    expect(rowActions()).not.toContain('Anular');
  });

  it('manda motivo, autorizador y código; el éxito invalida la venta y avisa', async () => {
    api.voidPayment.mockResolvedValue(payment({ status: 'anulado' }));
    show([VOID]);
    const confirm = await openVoid();
    const reads = api.getSale.mock.calls.length;
    fireEvent.click(confirm);
    await waitFor(() => expect(api.voidPayment).toHaveBeenCalledWith('pay-5', { reason: 'Depositado dos veces', authorizer_id: 7, code: '123456' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Pago RC-0902 anulado'));
    await waitFor(() => expect(api.getSale.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.queryByLabelText('Autoriza')).not.toBeInTheDocument());
  });

  it('400 «Quedan 2 intentos» deja el diálogo abierto, borra el código y no cambia el pago', async () => {
    api.voidPayment.mockRejectedValue(axiosError(400, { code: ['Código incorrecto. Quedan 2 intentos.'] }));
    show([VOID]);
    fireEvent.click(await openVoid());
    expect(await screen.findByText('Código incorrecto. Quedan 2 intentos.')).toBeInTheDocument();
    expect(codeInput().value).toBe('');
    expect(screen.getByLabelText('Autoriza')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('429 muestra el bloqueo y el diálogo sigue abierto', async () => {
    api.voidPayment.mockRejectedValue(axiosError(429, { detail: 'Autorización bloqueada por demasiados intentos. Espera 15 minutos.' }));
    show([VOID]);
    fireEvent.click(await openVoid());
    expect(await screen.findByText(/Autorización bloqueada/)).toBeInTheDocument();
    expect(codeInput().value).toBe('');
  });

  it('400 sin_turno se muestra con su detalle (no el código crudo) y el diálogo sigue abierto', async () => {
    api.voidPayment.mockRejectedValue(axiosError(400, { detail: 'No hay un turno de caja abierto para devolver el efectivo.', code: 'sin_turno' }));
    show([VOID]);
    fireEvent.click(await openVoid());
    expect(await screen.findByText('No hay un turno de caja abierto para devolver el efectivo.')).toBeInTheDocument();
    expect(screen.queryByText('sin_turno')).not.toBeInTheDocument();
  });
});

describe('Fila de un pago: «Recibo» en línea, lo demás en el menú y destino y estado bajo el método', () => {
  it('con todos los permisos el menú ofrece subir comprobante, confirmar depósito y anular; «Recibo» queda fuera', async () => {
    show([CREATE, CONFIRM, VOID]);
    await loaded();
    expect(screen.getByRole('button', { name: 'Recibo RC-0902' })).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(rowActions()).toEqual(['Subir comprobante', 'Confirmar depósito', 'Anular']);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('el menú se cierra con Escape y al elegir una opción', async () => {
    show([CREATE, VOID]);
    await rowAction('Anular');
    expect(moreButton('RC-0902')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Subir comprobante' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(moreButton('RC-0902')).toHaveAttribute('aria-expanded', 'false');
    expect(moreButton('RC-0902')).toHaveFocus();
    fireEvent.mouseDown(document.body);
    fireEvent.click(await rowAction('Subir comprobante'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('sin ninguna acción disponible la fila no tiene menú', async () => {
    show([]);
    await loaded();
    expect(screen.getByRole('button', { name: 'Recibo RC-0902' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Más acciones/ })).not.toBeInTheDocument();
  });

  it('no hay columnas «Estado» ni «Destino»: bajo el método va el destino, «por confirmar» o la insignia y el motivo del anulado', async () => {
    show([], { payments: [payment(), payment({ id: 'pay-6', number: 'RC-0903', status: 'anulado', void_reason: 'Depositado dos veces' })] });
    await loaded();
    const pagos = screen.getByText('Pagos recibidos').closest('section') as HTMLElement;
    expect(within(pagos).queryByRole('columnheader', { name: /Estado/ })).not.toBeInTheDocument();
    expect(within(pagos).queryByRole('columnheader', { name: /Destino/ })).not.toBeInTheDocument();
    expect(within(pagos).getAllByRole('columnheader').map((h) => h.textContent?.trim())).toEqual(['Número', 'Fecha', 'Recibido', 'Aplicado', 'Método', 'Recibo']);
    const fila = (n: string) => within(pagos).getByText(n).closest('tr') as HTMLElement;
    expect(within(fila('RC-0902')).getByText('por confirmar')).toBeInTheDocument();
    expect(within(fila('RC-0902')).getByText('por confirmar').parentElement).toHaveTextContent('Banco · por confirmar');
    expect(within(fila('RC-0903')).getByText('Banco')).toBeInTheDocument();
    expect(within(fila('RC-0902')).queryByText('Completado')).not.toBeInTheDocument();
    expect(within(fila('RC-0903')).getByText('Anulado')).toBeInTheDocument();
    expect(within(fila('RC-0903')).getByText('Depositado dos veces')).toBeInTheDocument();
    expect(within(fila('RC-0903')).queryByText('por confirmar')).not.toBeInTheDocument();
    expect(within(fila('RC-0902')).getByText('RC-0902')).toHaveClass('whitespace-nowrap');
  });
});

describe('Confirmar depósito', () => {
  it('abre la confirmación y llama a confirm-deposit; sin confirm_deposit no se dibuja', async () => {
    api.confirmDeposit.mockResolvedValue(payment({ deposit_confirmed: true }));
    show([CONFIRM]);
    fireEvent.click(await rowAction('Confirmar depósito'));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar depósito' }));
    await waitFor(() => expect(api.confirmDeposit).toHaveBeenCalledWith('pay-5'));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('un error de la confirmación se avisa y el diálogo sigue abierto', async () => {
    api.confirmDeposit.mockRejectedValue(axiosError(400, { detail: 'x', code: 'ya_confirmado' }));
    show([CONFIRM]);
    fireEvent.click(await rowAction('Confirmar depósito'));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar depósito' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('El depósito ya estaba confirmado.'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('sin el permiso no se dibuja', async () => {
    show([VOID]);
    await loaded();
    expect(rowActions()).not.toContain('Confirmar depósito');
  });
});

describe('Un error de fila vencida refresca la venta', () => {
  it.each([['ya_confirmado'], ['ya_anulado']])('%s al confirmar o anular vuelve a leer la venta', async (code) => {
    api.confirmDeposit.mockRejectedValue(axiosError(400, { detail: 'x', code }));
    show([CONFIRM]);
    fireEvent.click(await rowAction('Confirmar depósito'));
    const reads = api.getSale.mock.calls.length;
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar depósito' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(api.getSale.mock.calls.length).toBeGreaterThan(reads));
  });

  it('un error cualquiera no invalida', async () => {
    api.confirmDeposit.mockRejectedValue(axiosError(500, { detail: 'x' }));
    show([CONFIRM]);
    fireEvent.click(await rowAction('Confirmar depósito'));
    const reads = api.getSale.mock.calls.length;
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar depósito' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(api.getSale.mock.calls.length).toBe(reads);
  });
});

describe('Comprobante de un pago existente', () => {
  const file = (name: string, size = 100) => {
    const f = new File(['x'], name, { type: 'application/pdf' });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };

  it('«Subir comprobante» manda el archivo; un archivo no permitido no se envía', async () => {
    api.setVoucher.mockResolvedValue(payment({ has_voucher: true, voucher_name: 'v.pdf' }));
    show([CREATE]);
    fireEvent.click(await rowAction('Subir comprobante'));
    const upload = await screen.findByRole('button', { name: 'Subir' });
    fireEvent.change(screen.getByLabelText('Comprobante'), { target: { files: [file('v.docx')] } });
    expect(upload).toBeDisabled();
    const pdf = file('v.pdf');
    fireEvent.change(screen.getByLabelText('Comprobante'), { target: { files: [pdf] } });
    fireEvent.click(upload);
    await waitFor(() => expect(api.setVoucher).toHaveBeenCalledWith('pay-5', pdf));
  });

  it('«Cambiar comprobante» y «Quitar» (con confirmación) sólo si ya tiene uno', async () => {
    api.clearVoucher.mockResolvedValue(payment());
    show([CREATE], { payments: [payment({ has_voucher: true, voucher_name: 'v.pdf' })] });
    fireEvent.click(await rowAction('Cambiar comprobante'));
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar comprobante' }));
    expect(api.clearVoucher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sí, quitar' }));
    await waitFor(() => expect(api.clearVoucher).toHaveBeenCalledWith('pay-5'));
  });

  it('en un pago anulado no se ofrece subir ni cambiar', async () => {
    show([CREATE, VOID], { payments: [payment({ status: 'anulado' })] });
    await loaded();
    expect(screen.queryByRole('button', { name: 'Más acciones del pago RC-0902' })).not.toBeInTheDocument();
    expect(rowActions()).toEqual([]);
  });

  it('un comprobante_invalido del servidor se muestra en el diálogo', async () => {
    api.setVoucher.mockRejectedValue(axiosError(400, { detail: 'El archivo no es un PDF válido.', code: 'comprobante_invalido' }));
    show([CREATE]);
    fireEvent.click(await rowAction('Subir comprobante'));
    fireEvent.change(await screen.findByLabelText('Comprobante'), { target: { files: [file('v.pdf')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Subir' }));
    expect(await screen.findByText('El archivo no es un PDF válido.')).toBeInTheDocument();
  });
});
