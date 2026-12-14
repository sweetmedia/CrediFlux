process.env.TZ = 'America/Santo_Domingo'; // UTC-4, sin horario de verano

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import { canonSale } from './fixtures';
import type { ConstructoraRules, SaleDetail, SaleNotification, SalePayment } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ openPdf: vi.fn(), downloadPdf: vi.fn(), downloadFile: vi.fn(), openFile: vi.fn() }));
vi.mock('@/lib/api/customers', () => ({ customersAPI: { getCustomers: vi.fn() } }));
vi.mock('@/lib/api/loans', () => ({ paymentsAPI: { getReverseAuthorizers: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: {
    getSale: vi.fn(), getRules: vi.fn(), planRevisions: vi.fn(), notifications: vi.fn(), cancelSale: vi.fn(),
    deliverSale: vi.fn(), sendBalance: vi.fn(), setNotifyBuyer: vi.fn(), setCoBuyer: vi.fn(), setPromiseSigned: vi.fn(),
    balancePdfUrl: (id: string, formato?: string) => `/api/constructora/sales/${id}/balance.pdf${formato ? `?formato=${formato}` : ''}`,
    statementPdfUrl: (id: string) => `/api/constructora/sales/${id}/statement.pdf`,
    commissionReceiptPdfUrl: (id: string, formato?: string) => `/api/constructora/commissions/${id}/receipt.pdf${formato ? `?formato=${formato}` : ''}`,
    promisePdfUrl: (id: string) => `/api/constructora/sales/${id}/promise.pdf`,
    receiptPdfUrl: (id: string, formato?: string) => `/api/constructora/payments/${id}/receipt.pdf${formato ? `?formato=${formato}` : ''}`,
    voucherUrl: (id: string) => `/api/constructora/payments/${id}/voucher/`,
  },
}));

import SaleDetailPage from '@/app/constructora/sales/[id]/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { customersAPI } from '@/lib/api/customers';
import { downloadPdf, openFile, openPdf } from '@/lib/api/download';
import { paymentsAPI } from '@/lib/api/loans';
import { toast } from 'sonner';

const api = vi.mocked(constructoraAPI);
const VIEW = ['constructora.sales.view'];
const ALL = [
  ...VIEW, 'constructora.sales.create', 'constructora.sales.cancel', 'constructora.sales.edit_plan',
  'constructora.payments.create', 'constructora.commissions.view', 'constructora.settings',
];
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
    method: 'cash', reference: '', destination: 'caja', bank_account: null, deposit_confirmed: true,
    deposit_confirmed_by: null, deposit_confirmed_at: null, status: 'completado', voided_at: null, void_reason: '',
    allocations: [{ position: 1, item: 'item-9', item_kind: 'cuota', item_order: 9, amount: '511.84' }],
    created_by: 1, created_at: '2026-02-28T15:00:00Z', has_voucher: false, voucher_name: null, ...over,
  };
}

function notice(over: Partial<SaleNotification> = {}): SaleNotification {
  return {
    id: 'n1', sale: 'sale-42', payment: null, payment_number: null, item: null, item_label: null, kind: 'balance',
    channel: 'whatsapp', status: 'enviado', to: '8095550101', detail: '', created_by: 1, created_at: '2026-04-08T15:00:00Z', ...over,
  };
}

let current: SaleDetail;
function show(sale: Partial<SaleDetail> = {}, rules: Partial<ConstructoraRules> | 'error' = {}) {
  current = canonSale(sale);
  api.getSale.mockImplementation(async () => current);
  if (rules === 'error') api.getRules.mockRejectedValue({ response: { status: 500, data: { detail: 'Reglas caídas' } } });
  else api.getRules.mockResolvedValue({ ...RULES, ...rules });
  return renderWithQuery(
    <MemoryRouter initialEntries={['/constructora/sales/sale-42']}>
      <Routes>
        <Route path="/constructora/sales/:id" element={<SaleDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}
const loaded = () => screen.findByText('Plan de pagos');
const menu = () => fireEvent.click(screen.getByRole('button', { name: 'Más' }));
const kpi = (label: string) => screen.getByText(label, { selector: '.cf-kpi__label' }).closest('.cf-kpi') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-10T16:00:00Z') }); // 12:00 en Santo Domingo
  auth.current = authValue({ permissions: ALL });
  api.planRevisions.mockResolvedValue([]);
  api.notifications.mockResolvedValue([]);
  vi.mocked(paymentsAPI.getReverseAuthorizers).mockResolvedValue([{ id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' }] as never);
});
afterEach(() => vi.useRealTimers());

describe('Venta — detalle', () => {
  it('sin constructora.sales.view muestra el aviso y no llama a la API', async () => {
    auth.current = authValue({ permissions: [] });
    show();
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(api.getSale).not.toHaveBeenCalled();
    expect(api.getRules).not.toHaveBeenCalled();
  });

  it('un 404 dice que la venta no existe', async () => {
    current = canonSale();
    api.getSale.mockRejectedValue(axiosError(404, { detail: 'No encontrado.' }));
    api.getRules.mockResolvedValue(RULES);
    renderWithQuery(<MemoryRouter initialEntries={['/constructora/sales/sale-42']}><Routes><Route path="/constructora/sales/:id" element={<SaleDetailPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('La venta no existe o fue eliminada.')).toBeInTheDocument();
  });

  it('un 403 al leer la venta dice qué permiso falta (ya no salta a /access-denied)', async () => {
    current = canonSale();
    api.getSale.mockRejectedValue(axiosError(403, { detail: 'No tiene permiso.' }));
    api.getRules.mockResolvedValue(RULES);
    renderWithQuery(<MemoryRouter initialEntries={['/constructora/sales/sale-42']}><Routes><Route path="/constructora/sales/:id" element={<SaleDetailPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('Te falta el permiso «constructora.sales.view» para ver la venta.')).toBeInTheDocument();
  });

  it('la venta canónica: cabecera, chip de atraso, cifras y cuota 6 con «11 días»', async () => {
    show();
    await loaded();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('María Fernández');
    expect(screen.getByText('1 cuota atrasada')).toBeInTheDocument();
    expect(screen.getByText(/VT-2025-0042 — ALB · Torre A · 301/)).toBeInTheDocument();
    expect(kpi('Atrasado')).toHaveTextContent('US$511.84');
    expect(kpi('Atrasado')).toHaveTextContent('cuota 6 / 40'.replace('c', 'C') + ' · 11 días · sin mora');
    expect(kpi('Pagado')).toHaveTextContent('% del inicial');
    expect(kpi('Precio de venta')).toHaveTextContent('133,894.00');
    expect(kpi('A la entrega')).toHaveTextContent('100,420.50');
    const row = screen.getByText('Cuota 6 / 40').closest('tr') as HTMLElement;
    expect(within(row).getByText('11 días')).toBeInTheDocument();
    expect(within(row).getByText('30 mar 2026')).toBeInTheDocument();
    // La entrega va aparte, al pie, fuera del plan.
    expect(screen.getByText('Banco · fuera del plan')).toBeInTheDocument();
  });

  it('las pestañas Pendientes y Pagados filtran el plan sin contar la entrega', async () => {
    show();
    await loaded();
    expect(screen.getByRole('tab', { name: /Todos 43/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Pagados/ }));
    expect(screen.getByText('Cuota 5 / 40')).toBeInTheDocument();
    expect(screen.queryByText('Cuota 6 / 40')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Pendientes/ }));
    expect(screen.getByText('Cuota 6 / 40')).toBeInTheDocument();
    expect(screen.queryByText('Cuota 5 / 40')).not.toBeInTheDocument();
  });

  it('un pago en RD$ muestra el monto en su moneda con la tasa; Zelle y Comprobante', async () => {
    show({
      payments: [
        payment({ currency: 'DOP', amount: '31990.00', rate: '62.50', rate_source: 'manual' }),
        payment({ id: 'pay-4', number: 'RC-0871', method: 'zelle', has_voucher: true, voucher_name: 'zelle.png' }),
      ],
    });
    await loaded();
    // El monto en su moneda y, debajo, la tasa (en una sola línea la tabla no cabe a 1440).
    expect(screen.getByText('× 62.50').closest('td')).toHaveTextContent('RD$ 31,990.00× 62.50');
    expect(screen.getByText('Zelle')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones del pago RC-0871' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ver comprobante' }));
    await waitFor(() => expect(openFile).toHaveBeenCalledWith('/api/constructora/payments/pay-4/voucher/'));
    const sinComprobante = screen.queryByRole('button', { name: 'Más acciones del pago RC-0902' });
    if (sinComprobante) fireEvent.click(sinComprobante);
    expect(screen.queryByRole('menuitem', { name: 'Ver comprobante' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Recibo RC-0871' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/payments/pay-4/receipt.pdf'));
  });

  it('un comprobante que no se puede abrir avisa con el detalle', async () => {
    vi.mocked(openFile).mockRejectedValueOnce(new Error('El archivo del comprobante no está disponible.'));
    show({ payments: [payment({ has_voucher: true, voucher_name: 'a.pdf' })] });
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones del pago RC-0902' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ver comprobante' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('El archivo del comprobante no está disponible.'));
  });

  it('sin comisión no hay bloque Comisión; con ella se ve el monto y el estado', async () => {
    const { unmount } = show();
    await loaded();
    expect(screen.queryByRole('heading', { name: 'Comisión' })).not.toBeInTheDocument();
    unmount();
    show({
      commission: {
        id: 'c1', seller: 's3', kind: 'porcentaje', value: '2.00', amount: '2677.88', currency: 'USD', amount_edited: false,
        earned_on: 'al_firmar', status: 'pagada', earned_at: null, paid_at: '2025-10-15T15:00:00Z',
      },
    });
    expect(await screen.findByRole('heading', { name: 'Comisión' })).toBeInTheDocument();
    expect(screen.getByText('US$ 2,677.88')).toBeInTheDocument();
    expect(screen.getByText('pagada el 15 oct 2025')).toBeInTheDocument();
    expect(within(screen.getByRole('heading', { name: 'Comisión' }).closest('section') as HTMLElement).getByText(/Luis Vendedor · oficina/)).toBeInTheDocument();
  });

  // Cada botón aparece sólo con su permiso (y en el estado de venta que lo admite).
  it.each([
    ['payments.create', 'Registrar pago', 'activa', false],
    ['payments.create', 'Enviar balance', 'activa', false],
    ['sales.edit_plan', 'Reacomodar plan', 'activa', false],
    ['sales.create', 'Marcar entregada', 'inicial_saldado', true],
    ['sales.cancel', 'Cancelar venta', 'activa', true],
    ['sales.cancel', 'Liberar unidad', 'separada', true],
  ] as const)('con constructora.%s se dibuja «%s» y con ningún otro permiso no', async (perm, label, status, inMenu) => {
    auth.current = authValue({ permissions: [...VIEW, `constructora.${perm}`] });
    const { unmount } = show({ status });
    await loaded();
    if (inMenu) menu();
    expect(screen.getAllByText(label, { selector: inMenu ? '[role="menuitem"]' : 'a, button' }).length).toBeGreaterThan(0);
    unmount();

    auth.current = authValue({ permissions: VIEW });
    show({ status });
    await loaded();
    expect(screen.queryByRole('button', { name: 'Más' })).not.toBeInTheDocument();
    expect(screen.queryByText(label)).not.toBeInTheDocument();
  });

  it('con todos los permisos, cada acción lleva a su pantalla', async () => {
    show();
    await loaded();
    expect(screen.getByRole('link', { name: 'Reacomodar plan' })).toHaveAttribute('href', '/constructora/sales/sale-42/replan');
    expect(screen.getByRole('link', { name: 'Registrar pago' })).toHaveAttribute('href', '/constructora/sales/sale-42/payment');
    expect(screen.getByRole('button', { name: 'Enviar balance' })).toBeInTheDocument();
  });

  it('una venta cancelada muestra el motivo y la fecha y no ofrece cobrar ni promesa', async () => {
    show({ status: 'cancelada', cancel_reason: 'El comprador desistió', cancelled_at: '2026-04-01T15:00:00Z' });
    await loaded();
    expect(screen.getByText(/Venta cancelada el 1 abr 2026/)).toBeInTheDocument();
    expect(screen.getByText(/Motivo: El comprador desistió/)).toBeInTheDocument();
    expect(screen.queryByText('Registrar pago')).not.toBeInTheDocument();
    expect(screen.queryByText('Reacomodar plan')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Más' })).not.toBeInTheDocument();
    expect(screen.queryByText('Promesa de compraventa')).not.toBeInTheDocument();
    expect(screen.queryByText('Agregar co-comprador')).not.toBeInTheDocument();
  });

  it('una venta entregada no ofrece registrar pago ni reacomodar', async () => {
    show({ status: 'entregada' });
    await loaded();
    expect(screen.queryByText('Registrar pago')).not.toBeInTheDocument();
    expect(screen.queryByText('Reacomodar plan')).not.toBeInTheDocument();
    expect(screen.queryByText('Agregar co-comprador')).not.toBeInTheDocument();
  });

  it('«Marcar entregada» pide confirmación y llama al servidor una vez', async () => {
    api.deliverSale.mockResolvedValue(canonSale({ status: 'entregada' }));
    show({ status: 'inicial_saldado' });
    await loaded();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Marcar entregada' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar entregada' }));
    await waitFor(() => expect(api.deliverSale).toHaveBeenCalledTimes(1));
    expect(api.deliverSale).toHaveBeenCalledWith('sale-42');
  });
});

describe('Venta — impresos', () => {
  it('«Balance de cuotas» abre el PDF con el JWT', async () => {
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Balance de cuotas · Carta' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/sales/sale-42/balance.pdf'));
  });

  it('el balance y el recibo de un pago también salen en ticket de 80 mm', async () => {
    show({ payments: [payment()] });
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Balance de cuotas · Ticket 80 mm' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/sales/sale-42/balance.pdf?formato=ticket'));
    fireEvent.click(screen.getByRole('button', { name: 'Tamaño del recibo RC-0902' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Carta', 'Ticket 80 mm']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ticket 80 mm' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/payments/pay-5/receipt.pdf?formato=ticket'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('«Descargar» del menú baja el PDF y el menú se cierra', async () => {
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Descargar Estado del cliente' }));
    await waitFor(() => expect(downloadPdf).toHaveBeenCalledWith('/api/constructora/sales/sale-42/statement.pdf', 'statement.pdf'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('un PDF que responde un error de JSON sale en un aviso con el detalle', async () => {
    vi.mocked(openPdf).mockRejectedValueOnce(new Error('No tienes permiso para ver esta venta.'));
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Estado del cliente' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('No tienes permiso para ver esta venta.'));
  });
});

describe('Venta — enviar balance', () => {
  const open = async () => {
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar balance' }));
    return screen.findByRole('dialog');
  };

  it('el 429 «muy_pronto» muestra el mensaje y el diálogo sigue abierto', async () => {
    api.sendBalance.mockRejectedValue(axiosError(429, { detail: 'x', code: 'muy_pronto' }));
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar balance' }));
    expect(await within(dialog).findByText(/Espera un par de minutos/)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(api.sendBalance).toHaveBeenCalledWith('sale-42', []);
  });

  it('pinta el resultado por canal, con el detalle de lo fallido', async () => {
    api.sendBalance.mockResolvedValue([
      notice({ id: 'a', channel: 'email', to: 'maria@correo.com' }),
      notice({ id: 'b', channel: 'whatsapp', status: 'fallido', detail: 'WhatsApp rechazó el número', to: '8095550101' }),
    ]);
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Correo' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'WhatsApp' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar balance' }));
    expect(await within(dialog).findByText('WhatsApp rechazó el número')).toBeInTheDocument();
    expect(within(dialog).getByText('Fallido')).toBeInTheDocument();
    expect(within(dialog).getByText('Enviado')).toBeInTheDocument();
    expect(api.sendBalance).toHaveBeenCalledWith('sale-42', ['email', 'whatsapp']);
  });

  it('no se manda dos veces con doble clic', async () => {
    api.sendBalance.mockReturnValue(new Promise(() => {}) as never);
    const dialog = await open();
    const send = within(dialog).getByRole('button', { name: 'Enviar balance' });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(api.sendBalance).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(api.sendBalance).toHaveBeenCalledTimes(1);
  });
});

describe('Venta — avisos', () => {
  it('lista los envíos: un fallido muestra su detalle y el recordatorio su cuota', async () => {
    api.notifications.mockResolvedValue([
      notice({ id: 'a', status: 'fallido', detail: 'Número sin WhatsApp' }),
      notice({ id: 'b', kind: 'recordatorio', item: 'item-9', item_label: 'Cuota 6 / 40', channel: 'email', to: 'm@x.com' }),
    ]);
    show();
    const list = await screen.findByRole('list', { name: 'Avisos enviados' });
    expect(within(list).getByText('Número sin WhatsApp')).toBeInTheDocument();
    expect(within(list).getByText('Recordatorio de vencimiento · Cuota 6 / 40')).toBeInTheDocument();
  });

  it('el próximo recordatorio dice los días, la cuota y cuándo sale', async () => {
    show({ next_reminder: { item: 'item-10', item_label: 'Cuota 7 / 40', date: '2026-04-27' } });
    // La cuota 7 vence el 30 abr: 3 días antes se envía el 27 abr.
    expect(await screen.findByText('Recordatorio 3 días antes — Cuota 7 / 40 · se envía el 27 abr')).toBeInTheDocument();
  });

  it('sin recordatorio dice «apagado» y enlaza a Configuración sólo con constructora.settings', async () => {
    const { unmount } = show({ next_reminder: null });
    expect(await screen.findByText(/Recordatorio apagado/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Configuración' })).toHaveAttribute('href', '/settings/constructora');
    unmount();
    auth.current = authValue({ permissions: [...VIEW] });
    show({ next_reminder: null });
    expect(await screen.findByText(/Recordatorio apagado/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Configuración' })).not.toBeInTheDocument();
  });

  it('el interruptor del aviso automático sólo lo mueve quien puede editar la venta', async () => {
    api.setNotifyBuyer.mockResolvedValue(canonSale({ notify_buyer: false }));
    show();
    const toggle = await screen.findByRole('checkbox', { name: 'Aviso automático de pagos' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(api.setNotifyBuyer).toHaveBeenCalledWith('sale-42', false));
  });

  it('sin sales.create el interruptor está inhabilitado', async () => {
    auth.current = authValue({ permissions: VIEW });
    show();
    expect(await screen.findByRole('checkbox', { name: 'Aviso automático de pagos' })).toBeDisabled();
  });
});

describe('Venta — co-comprador', () => {
  const buyers = [
    { id: 'cust-1', full_name: 'María Fernández', id_number: '001-0000001-1', phone: '8095550101' },
    { id: 'cust-2', full_name: 'Pedro Pérez', id_number: '001-0000002-2', phone: '8095550102' },
  ];

  it('con co-comprador la cabecera dice «y <nombre>» y se puede quitar', async () => {
    api.setCoBuyer.mockResolvedValue(canonSale());
    show({ co_buyer: 'cust-2', co_buyer_detail: { id: 'cust-2', name: 'Pedro Pérez', id_type: 'cedula', id_number: '001-0000002-2', phone: '', email: '' } });
    await loaded();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('María Fernández y Pedro Pérez');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(api.setCoBuyer).toHaveBeenCalledWith('sale-42', null));
  });

  it('agrega un co-comprador con el buscador, sin ofrecer al comprador', async () => {
    api.setCoBuyer.mockResolvedValue(canonSale());
    vi.mocked(customersAPI.getCustomers).mockResolvedValue({ count: 2, next: null, previous: null, results: buyers } as never);
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar co-comprador' }));
    fireEvent.change(screen.getByLabelText('Co-comprador'), { target: { value: 'Pe' } });
    expect(await screen.findByRole('option', { name: /Pedro Pérez/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /María Fernández/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Pedro Pérez/ }));
    await waitFor(() => expect(api.setCoBuyer).toHaveBeenCalledWith('sale-42', 'cust-2'));
  });

  it('un error del servidor se ve junto al buscador', async () => {
    api.setCoBuyer.mockRejectedValue(axiosError(400, { detail: 'Una venta cancelada no admite cambiar el co-comprador.' }));
    vi.mocked(customersAPI.getCustomers).mockResolvedValue({ count: 1, next: null, previous: null, results: [buyers[1]] } as never);
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar co-comprador' }));
    fireEvent.change(screen.getByLabelText('Co-comprador'), { target: { value: 'Pe' } });
    fireEvent.click(await screen.findByRole('option', { name: /Pedro Pérez/ }));
    expect(await screen.findByText('Una venta cancelada no admite cambiar el co-comprador.')).toBeInTheDocument();
  });

  it('sin sales.create no hay agregar ni quitar', async () => {
    auth.current = authValue({ permissions: VIEW });
    show({ co_buyer: 'cust-2', co_buyer_detail: { id: 'cust-2', name: 'Pedro Pérez', id_type: 'cedula', id_number: '', phone: '', email: '' } });
    await loaded();
    expect(screen.queryByRole('button', { name: 'Quitar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Agregar co-comprador' })).not.toBeInTheDocument();
  });
});

describe('Venta — promesa de compraventa', () => {
  const promiseBlock = () => screen.getByRole('heading', { name: 'Promesa de compraventa' }).closest('section') as HTMLElement;

  it('«Generar promesa» abre el PDF', async () => {
    show();
    await loaded();
    fireEvent.click(within(promiseBlock()).getByRole('button', { name: 'Generar promesa' }));
    await waitFor(() => expect(openPdf).toHaveBeenCalledWith('/api/constructora/sales/sale-42/promise.pdf'));
  });

  it('«Marcar firmada» guarda la fecha elegida', async () => {
    api.setPromiseSigned.mockResolvedValue(canonSale({ promise_signed_on: '2025-09-30' }));
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar firmada' }));
    fireEvent.change(screen.getByLabelText('Fecha de firma'), { target: { value: '2025-09-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar fecha' }));
    await waitFor(() => expect(api.setPromiseSigned).toHaveBeenCalledWith('sale-42', '2025-09-30'));
  });

  it('no deja una fecha futura ni anterior a la separación (sin llamar al servidor)', async () => {
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar firmada' }));
    const input = screen.getByLabelText('Fecha de firma');
    fireEvent.change(input, { target: { value: '2026-04-11' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar fecha' }));
    expect(screen.getByText('La fecha de firma no puede ser futura.')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '2025-09-14' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar fecha' }));
    expect(screen.getByText(/antes de la separación \(15 sep 2025\)/)).toBeInTheDocument();
    expect(api.setPromiseSigned).not.toHaveBeenCalled();
  });

  it('muestra el error del servidor', async () => {
    api.setPromiseSigned.mockRejectedValue(axiosError(400, { detail: 'La promesa no puede firmarse antes de la fecha de separación de la venta.' }));
    show();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar firmada' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar fecha' }));
    expect(await screen.findByText('La promesa no puede firmarse antes de la fecha de separación de la venta.')).toBeInTheDocument();
  });

  it('firmada: muestra la fecha y «Quitar fecha» la borra', async () => {
    api.setPromiseSigned.mockResolvedValue(canonSale());
    show({ promise_signed_on: '2025-09-30' });
    await loaded();
    expect(screen.getByText('firmada el 30 sep 2025')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar fecha' }));
    await waitFor(() => expect(api.setPromiseSigned).toHaveBeenCalledWith('sale-42', null));
  });

  it('sin sales.create se ve la fecha pero no se cambia', async () => {
    auth.current = authValue({ permissions: VIEW });
    show({ promise_signed_on: '2025-09-30' });
    await loaded();
    expect(screen.getByText('firmada el 30 sep 2025')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar fecha' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Marcar firmada' })).not.toBeInTheDocument();
  });
});

describe('Venta — liberar o cancelar', () => {
  const separada = { status: 'separada' as const, hold_expires_on: '2026-04-27', hold_expired: false };

  it('una separación muestra cuándo vence el bloqueo; vencido lo marca', async () => {
    const { unmount } = show(separada);
    expect(await screen.findByText('el bloqueo vence el 27 abr')).toBeInTheDocument();
    unmount();
    show({ ...separada, hold_expires_on: '2026-04-01', hold_expired: true });
    expect(await screen.findByText('bloqueo vencido el 1 abr')).toBeInTheDocument();
  });

  it('el diálogo dice que cancela la venta y cuánto se recibió, antes de confirmar', async () => {
    show({ ...separada, paid_total: '1000.00' });
    await loaded();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Liberar unidad' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Esto cancela la venta VT-2025-0042/)).toHaveTextContent('Ya se recibieron US$ 1,000.00: no se anulan al cancelar');
  });

  it('con las reglas caídas se muestra el error y no se puede cancelar ni liberar', async () => {
    show(separada, 'error');
    await loaded();
    expect(await screen.findByText(/Reglas caídas/)).toBeInTheDocument();
    menu();
    expect(screen.getByRole('menuitem', { name: 'Liberar unidad' })).toBeDisabled();
  });

  it('«Liberar unidad» precarga «Separación liberada», cancela con el mismo endpoint y muestra lo cobrado', async () => {
    api.cancelSale.mockResolvedValue({ sale: canonSale({ status: 'cancelada' }), monto_cobrado: '1000.00' });
    show(separada);
    await loaded();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Liberar unidad' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Motivo')).toHaveValue('Separación liberada');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Liberar unidad' }));
    await waitFor(() => expect(api.cancelSale).toHaveBeenCalledWith('sale-42', 'Separación liberada', undefined));
    const done = await screen.findByRole('dialog');
    expect(within(done).getByText(/Monto cobrado:/)).toHaveTextContent('Monto cobrado: US$ 1,000.00');
    expect(within(done).getByText(/anulando esos pagos/)).toBeInTheDocument();
  });

  it('«Cancelar venta» exige el motivo y no manda código si el tenant no lo pide', async () => {
    api.cancelSale.mockResolvedValue({ sale: canonSale({ status: 'cancelada' }), monto_cobrado: '15559.20' });
    show();
    await loaded();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancelar venta' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar venta' }));
    expect(within(dialog).getByText('Indica el motivo.')).toBeInTheDocument();
    expect(api.cancelSale).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: 'Desistió' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar venta' }));
    await waitFor(() => expect(api.cancelSale).toHaveBeenCalledWith('sale-42', 'Desistió', undefined));
    expect(await screen.findByText(/Monto cobrado:/)).toHaveTextContent('US$ 15,559.20');
  });

  describe('con cancel_requires_totp', () => {
    async function openTotp() {
      show({}, { cancel_requires_totp: true });
      await loaded();
      await waitFor(() => expect(api.getRules).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Más' })).toBeInTheDocument());
      menu();
      await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Cancelar venta' })).toBeEnabled());
      fireEvent.click(screen.getByRole('menuitem', { name: 'Cancelar venta' }));
      const dialog = await screen.findByRole('alertdialog');
      await within(dialog).findByRole('option', { name: /Ana Dueña/ });
      fireEvent.change(within(dialog).getByLabelText('Motivo (obligatorio)'.replace(' (obligatorio)', ''), { exact: false }), { target: { value: 'Desistió' } });
      fireEvent.change(within(dialog).getByLabelText('Autoriza'), { target: { value: '7' } });
      return dialog;
    }
    const code = (dialog: HTMLElement, value: string) =>
      fireEvent.change(within(dialog).getByLabelText(/Código de verificación/), { target: { value } });

    it('«Liberar unidad» con código también precarga «Separación liberada»', async () => {
      show({ status: 'separada' }, { cancel_requires_totp: true });
      await loaded();
      await waitFor(() => expect(screen.getByRole('button', { name: 'Más' })).toBeInTheDocument());
      menu();
      await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Liberar unidad' })).toBeEnabled());
      fireEvent.click(screen.getByRole('menuitem', { name: 'Liberar unidad' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByLabelText(/Motivo/)).toHaveValue('Separación liberada');
    });

    it('manda el autorizador y el código con la cancelación', async () => {
      api.cancelSale.mockResolvedValue({ sale: canonSale({ status: 'cancelada' }), monto_cobrado: '0.00' });
      const dialog = await openTotp();
      code(dialog, '123456');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar venta' }));
      await waitFor(() => expect(api.cancelSale).toHaveBeenCalledWith('sale-42', 'Desistió', { authorizer_id: 7, code: '123456' }));
      expect(await screen.findByText(/Monto cobrado:/)).toBeInTheDocument();
    });

    it('un código errado (400) deja el diálogo abierto, borra el código y dice cuántos intentos quedan', async () => {
      api.cancelSale.mockRejectedValue(axiosError(400, { code: ['Código incorrecto. Quedan 2 intentos.'] }));
      const dialog = await openTotp();
      code(dialog, '111111');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar venta' }));
      expect(await within(dialog).findByText('Código incorrecto. Quedan 2 intentos.')).toBeInTheDocument();
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(within(dialog).getByLabelText(/Código de verificación/)).toHaveValue('');
    });

    it('el bloqueo (429) muestra su mensaje y no cierra', async () => {
      api.cancelSale.mockRejectedValue(axiosError(429, { detail: 'Autorización bloqueada por 15 minutos.' }));
      const dialog = await openTotp();
      code(dialog, '111111');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar venta' }));
      expect(await within(dialog).findByText(/Autorización bloqueada/)).toBeInTheDocument();
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    });
  });
});

describe('Venta — versiones del plan', () => {
  it('lista cada versión con su motivo y quién la hizo', async () => {
    api.planRevisions.mockResolvedValue([
      { id: 'r1', version: 1, reason: 'Pidió más plazo', previous_items: [], created_by: 1, created_by_name: 'Ana Gerente', created_at: '2026-03-01T15:00:00Z' },
    ]);
    show();
    expect(await screen.findByText('Pidió más plazo')).toBeInTheDocument();
    expect(screen.getByText('Versión 1')).toBeInTheDocument();
    expect(screen.getByText('Ana Gerente')).toBeInTheDocument();
  });
});
