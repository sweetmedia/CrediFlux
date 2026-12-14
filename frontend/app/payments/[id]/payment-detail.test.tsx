import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPayment = vi.fn();
const downloadReceipt = vi.fn();
const getReceiptPreview = vi.fn();
const reversePayment = vi.fn();
const getReverseAuthorizers = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  paymentsAPI: {
    getPayment: (...a: unknown[]) => getPayment(...a),
    downloadReceipt: (...a: unknown[]) => downloadReceipt(...a),
    getReceiptPreview: (...a: unknown[]) => getReceiptPreview(...a),
    reversePayment: (...a: unknown[]) => reversePayment(...a),
    getReverseAuthorizers: () => getReverseAuthorizers(),
  },
}));

const getLogs = vi.fn();
vi.mock('@/lib/api/audit', () => ({ auditAPI: { getLogs: (...a: unknown[]) => getLogs(...a) } }));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => ({ user: { is_tenant_owner: true } }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import PaymentDetailPage from '@/app/payments/[id]/page';

const PAGO = {
  id: 'p-1',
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
  notes: '',
  created_by_name: 'María Fernández',
  cuotas_label: 'cuotas 3–4',
  created_at: '2026-04-10T14:41:00',
  updated_at: '2026-04-10T14:41:00',
  reversed_at: null,
  reversal_reason: null,
  allocations: [
    {
      currency: 'DOP', schedule: 's-3', numero: 3, vence: '2026-02-15', kind: 'cuota',
      late_fee_paid: '500.00', interest_paid: '1350.00', principal_paid: '3750.00',
      interest_waived: '0.00', completa: true, falta: '0.00',
    },
    {
      currency: 'DOP', schedule: 's-4', numero: 4, vence: '2026-03-15', kind: 'cuota',
      late_fee_paid: '500.00', interest_paid: '1350.00', principal_paid: '550.00',
      interest_waived: '0.00', completa: false, falta: '3200.00',
    },
  ],
  efecto: {
    balance_antes: '37500.00',
    balance_despues: '33200.00',
    vencido_pendiente: '3200.00',
    pagadas: 3,
    parcial: 4,
  },
};

const LOGS = [
  {
    id: 'a-2', user: 9, user_email: 'luis@x.do', user_name: 'Luis Almonte', action: 'payment_void_auth_failed',
    action_display: 'payment_void_auth_failed', model_name: 'LoanPayment', object_id: 'p-1', object_repr: 'RC-04418',
    changes: {}, ip_address: null, user_agent: null, extra_data: { authorizer_name: 'Ana Dueña', attempts: 1 },
    timestamp: '2026-04-11T09:10:00',
  },
  {
    id: 'a-1', user: 3, user_email: 'maria@x.do', user_name: 'María Fernández', action: 'create',
    action_display: 'Crear', model_name: 'LoanPayment', object_id: 'p-1', object_repr: 'RC-04418',
    changes: {}, ip_address: '190.166.12.4', user_agent: null, extra_data: {},
    timestamp: '2026-04-10T14:41:00',
  },
];

function montar() {
  const router = createMemoryRouter(
    [
      { path: '/payments/:id', element: <PaymentDetailPage /> },
      { path: '/payments', element: <p>lista de pagos</p> },
    ],
    { initialEntries: ['/payments/p-1'] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  permisos.negar.clear();
  getPayment.mockReset().mockResolvedValue(PAGO);
  downloadReceipt.mockReset().mockResolvedValue(undefined);
  getReceiptPreview.mockReset().mockResolvedValue(new Blob(['%PDF'], { type: 'application/pdf' }));
  reversePayment.mockReset();
  getReverseAuthorizers.mockReset().mockResolvedValue([{ id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' }]);
  getLogs.mockReset().mockResolvedValue({ count: 2, next: null, previous: null, results: LOGS });
});

describe('detalle del pago', () => {
  it('cabecera con fecha y hora, recibo, estado y una frase de qué pasó', async () => {
    montar();
    expect(await screen.findByRole('heading', { level: 1, name: 'RC-04418' })).toBeInTheDocument();
    expect(getPayment).toHaveBeenCalledWith('p-1');
    expect(screen.getByText('Pago — 10 abr 2026 · 14:41')).toBeInTheDocument();
    expect(screen.getByText('Completado')).toHaveClass('cf-badge');
    const desc = screen.getByText(/pagó/);
    expect(desc).toHaveTextContent('Carlos Díaz pagó RD$ 8,000.00 en efectivo: cuotas 3–4 de LN-2025-0089.');
    expect(within(desc).getByRole('link', { name: 'LN-2025-0089' })).toHaveAttribute('href', '/loans/l-1');
    expect(within(desc).getByRole('link', { name: 'Carlos Díaz' })).toHaveAttribute('href', '/customers/c-1');
    expect(screen.getByRole('link', { name: /pagos/i })).toHaveAttribute('href', '/payments');
    expect(document.querySelector('main')).toHaveClass('cf-root', 'cf-screen');
  });

  it('KPIs de monto recibido, capital, interés y mora', async () => {
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    const kpi = (label: string) => screen.getByText(label, { selector: '.cf-kpi__label' }).closest('.cf-kpi') as HTMLElement;
    expect(kpi('Monto recibido')).toHaveTextContent('8,000.00');
    expect(kpi('Monto recibido')).toHaveTextContent('Efectivo · sin referencia');
    expect(kpi('A capital')).toHaveTextContent('4,300.00');
    expect(kpi('A interés')).toHaveTextContent('2,700.00');
    expect(kpi('A mora')).toHaveTextContent('1,000.00');
    expect(within(kpi('A mora')).getByText('1,000.00')).toHaveClass('cf-kpi__number--overdue');
  });

  it('«Cómo se aplicó»: una fila por línea del reparto y el total del pago', async () => {
    montar();
    const seccion = (await screen.findByRole('heading', { name: 'Cómo se aplicó' })).closest('section') as HTMLElement;
    const tabla = within(seccion).getByRole('table');
    const filas = within(tabla).getAllByRole('row');
    // cabecera + 2 líneas + total
    expect(filas).toHaveLength(4);
    expect(filas[1]).toHaveTextContent('Cuota 3');
    expect(filas[1]).toHaveTextContent('15 feb 2026');
    expect(filas[1]).toHaveTextContent('5,600.00');
    expect(within(filas[1]).getByText('Pagada')).toHaveClass('cf-badge');
    expect(filas[2]).toHaveTextContent('2,400.00');
    expect(within(filas[2]).getByText('Faltan RD$ 3,200.00')).toHaveClass('cf-badge--vencido');
    expect(filas[3]).toHaveTextContent('Total del pago');
    expect(filas[3]).toHaveTextContent('1,000.00');
    expect(filas[3]).toHaveTextContent('2,700.00');
    expect(filas[3]).toHaveTextContent('4,300.00');
    expect(filas[3]).toHaveTextContent('8,000.00');
    // Toda tabla se ordena por cabecera.
    expect(within(tabla).getByRole('button', { name: /mora/i })).toHaveClass('cf-sort');
  });

  it('«Efecto en el préstamo»: balance antes tachado y después', async () => {
    montar();
    const seccion = (await screen.findByRole('heading', { name: 'Efecto en el préstamo' })).closest('section') as HTMLElement;
    const antes = within(seccion).getByText('RD$ 37,500.00');
    expect(antes.tagName).toBe('S');
    expect(within(seccion).getByText('RD$ 33,200.00')).toBeInTheDocument();
    expect(within(seccion).getByText('RD$ 3,200.00')).toBeInTheDocument();
    expect(within(seccion).getByText('3 pagadas · 4 parcial')).toBeInTheDocument();
    expect(within(seccion).getByText('Con atraso')).toHaveClass('cf-badge');
  });

  it('Revertir pago abre el modal con su resumen y, al terminar, recarga el pago', async () => {
    reversePayment.mockResolvedValue({ message: 'ok' });
    getPayment.mockResolvedValueOnce(PAGO).mockResolvedValueOnce({ ...PAGO, status: 'reversed', reversal_reason: 'Pago duplicado', reversed_at: '2026-04-11T09:12:00' });
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Revertir pago' }));
    const dialogo = await screen.findByRole('alertdialog', { name: '¿Revertir RC-04418?' });
    expect(within(dialogo).getByText(/cuotas 3–4/i)).toBeInTheDocument();
    await within(dialogo).findByRole('option', { name: /ana dueña/i });
    await usuario.type(within(dialogo).getByLabelText(/motivo/i), 'Pago duplicado');
    await usuario.click(within(dialogo).getByLabelText('Dígito 1'));
    await usuario.paste('123456');
    await usuario.click(within(dialogo).getByRole('button', { name: 'Autorizar y revertir' }));

    await waitFor(() => expect(reversePayment).toHaveBeenCalledWith('p-1', 'Pago duplicado', 7, '123456'));
    expect(await screen.findByText('Revertido')).toHaveClass('cf-badge');
    expect(screen.getByText(/pago duplicado/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revertir pago' })).not.toBeInTheDocument();
  });

  it('«Revertir pago» sólo con payments.void', async () => {
    permisos.negar.add('payments.void');
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    expect(screen.queryByRole('button', { name: 'Revertir pago' })).not.toBeInTheDocument();
  });

  it('«Revertir pago» sólo en pagos completados', async () => {
    getPayment.mockResolvedValue({ ...PAGO, status: 'reversed', reversal_reason: 'Cliente equivocado', reversed_at: '2026-04-11T09:12:00' });
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    expect(screen.queryByRole('button', { name: 'Revertir pago' })).not.toBeInTheDocument();
    expect(screen.getByText('Revertido')).toHaveClass('cf-badge');
    expect(screen.getByText(/cliente equivocado/i)).toBeInTheDocument();
  });

  it('«Imprimir» abre el recibo en otra pestaña y «Descargar recibo» lo baja', async () => {
    const ventana = { opener: {}, closed: false, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(ventana as unknown as Window);
    const createObjectURL = vi.fn(() => 'blob:recibo');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const usuario = userEvent.setup();
    montar();
    await usuario.click(await screen.findByRole('button', { name: 'Imprimir' }));
    expect(open).toHaveBeenCalledWith('', '_blank');
    await waitFor(() => expect(getReceiptPreview).toHaveBeenCalledWith('p-1'));
    await waitFor(() => expect(ventana.location.href).toBe('blob:recibo'));
    expect(ventana.opener).toBeNull();

    await usuario.click(screen.getByRole('button', { name: 'Descargar recibo' }));
    expect(downloadReceipt).toHaveBeenCalledWith('p-1');
    open.mockRestore();
  });

  it('al abrir la página no se genera el recibo: sólo cuenta cuando el usuario pide imprimir o descargar', async () => {
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    expect(getReceiptPreview).not.toHaveBeenCalled();
    expect(downloadReceipt).not.toHaveBeenCalled();
    expect(screen.queryByText(/Impreso \d/)).not.toBeInTheDocument();
  });

  it('muestra cuántas veces se imprimió y la última, y se actualiza tras imprimir', async () => {
    getPayment.mockResolvedValue({ ...PAGO, impresiones: { count: 3, ultima: { por: 'Ana Pérez', en: '2026-12-10T15:40:00' } } });
    const open = vi.spyOn(window, 'open').mockReturnValue({ opener: {}, closed: false, location: { href: '' }, close: vi.fn() } as unknown as Window);
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:recibo'), revokeObjectURL: vi.fn() });
    const usuario = userEvent.setup();
    montar();
    expect(await screen.findByText('Impreso 3 veces · última por Ana Pérez el 10/12 3:40 pm')).toBeInTheDocument();

    getPayment.mockResolvedValue({ ...PAGO, impresiones: { count: 4, ultima: { por: 'Luis Gil', en: '2026-12-10T09:05:00' } } });
    await usuario.click(screen.getByRole('button', { name: 'Imprimir' }));
    expect(await screen.findByText('Impreso 4 veces · última por Luis Gil el 10/12 9:05 am')).toBeInTheDocument();
    open.mockRestore();
  });

  it('una sola impresión dice «1 vez» y sin permiso de recibo no se muestra', async () => {
    getPayment.mockResolvedValue({ ...PAGO, impresiones: { count: 1, ultima: { por: 'Ana Pérez', en: '2026-12-10T12:00:00' } } });
    montar();
    expect(await screen.findByText(/Impreso 1 vez · última por Ana Pérez el 10\/12 12:00 pm/)).toBeInTheDocument();
  });

  it('sin payments.receipt no muestra el conteo de impresiones', async () => {
    permisos.negar.add('payments.receipt');
    getPayment.mockResolvedValue({ ...PAGO, impresiones: { count: 2, ultima: { por: 'Ana Pérez', en: '2026-12-10T12:00:00' } } });
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    expect(screen.queryByText(/Impreso 2 veces/)).not.toBeInTheDocument();
  });

  it('«Descargar recibo» ofrece carta y ticket de 80 mm; elegir ticket pide el ticket', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    await usuario.click(screen.getByRole('button', { name: 'Tamaño del recibo a descargar' }));
    expect(screen.getByRole('button', { name: 'Carta' })).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Ticket 80 mm' }));
    expect(downloadReceipt).toHaveBeenCalledWith('p-1', 'ticket');
    expect(screen.queryByRole('button', { name: 'Ticket 80 mm' })).not.toBeInTheDocument();
  });

  it('elegir «Carta» la pide explícitamente y el clic directo sigue sin formato', async () => {
    const usuario = userEvent.setup();
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    await usuario.click(screen.getByRole('button', { name: 'Tamaño del recibo a descargar' }));
    await usuario.click(screen.getByRole('button', { name: 'Carta' }));
    expect(downloadReceipt).toHaveBeenLastCalledWith('p-1', 'carta');
    await usuario.click(screen.getByRole('button', { name: 'Descargar recibo' }));
    expect(downloadReceipt).toHaveBeenLastCalledWith('p-1');
  });

  it('«Imprimir» también trae su menú de tamaños: el ticket térmico sale al elegirlo', async () => {
    const usuario = userEvent.setup();
    vi.spyOn(window, 'open').mockReturnValue(null);
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    await usuario.click(screen.getByRole('button', { name: 'Tamaño de impresión' }));
    expect(screen.getByRole('button', { name: 'Carta' })).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Ticket 80 mm' }));
    await waitFor(() => expect(getReceiptPreview).toHaveBeenLastCalledWith('p-1', 'ticket'));
  });

  it('sin payments.receipt no ofrece imprimir ni descargar', async () => {
    permisos.negar.add('payments.receipt');
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    expect(screen.queryByRole('button', { name: 'Imprimir' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Descargar recibo' })).not.toBeInTheDocument();
  });

  it('«Bitácora» con los eventos de auditoría del pago', async () => {
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    await waitFor(() => expect(getLogs).toHaveBeenCalledWith(expect.objectContaining({ object_id: 'p-1' })));
    const bitacora = screen.getByText('Bitácora').closest('section') as HTMLElement;
    const items = await within(bitacora).findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Código de autorización incorrecto');
    expect(items[0]).toHaveTextContent('Ana Dueña');
    expect(items[1]).toHaveTextContent('Pago registrado');
    expect(items[1]).toHaveTextContent('María Fernández');
  });

  it('sin acceso a auditoría no pide la bitácora', async () => {
    permisos.negar.add('settings.audit');
    montar();
    await screen.findByRole('heading', { level: 1, name: 'RC-04418' });
    expect(getLogs).not.toHaveBeenCalled();
    expect(screen.queryByText('Bitácora')).not.toBeInTheDocument();
  });

  it('si el pago no carga, lo dice y deja reintentar', async () => {
    getPayment.mockReset().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(PAGO);
    const usuario = userEvent.setup();
    montar();
    expect(await screen.findByText('No se pudo abrir el pago')).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'RC-04418' })).toBeInTheDocument();
  });
});
