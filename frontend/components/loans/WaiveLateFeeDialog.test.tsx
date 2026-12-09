import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

function axiosError(status: number, data: unknown) {
  const response = { status, data, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } };
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, response as AxiosResponse);
}

const waiveLateFee = vi.fn();
const voidLateFeeWaiver = vi.fn();
const getReverseAuthorizers = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    waiveLateFee: (...a: unknown[]) => waiveLateFee(...a),
    voidLateFeeWaiver: (...a: unknown[]) => voidLateFeeWaiver(...a),
  },
  paymentsAPI: { getReverseAuthorizers: () => getReverseAuthorizers() },
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
const sesion = vi.hoisted(() => ({ user: { is_tenant_owner: true } as { is_tenant_owner: boolean } | null }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => ({ user: sesion.user }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

import { VoidLateFeeWaiverDialog, WaiveLateFeeDialog, cuotasConMora } from '@/components/loans/WaiveLateFeeDialog';

const CUOTAS = [
  { schedule: 's-3', numero: 3, vence: '2026-02-15', pendiente: '500.00' },
  { schedule: 's-4', numero: 4, vence: '2026-03-15', pendiente: '250.50' },
];

function renderWaive(over: Partial<React.ComponentProps<typeof WaiveLateFeeDialog>> = {}) {
  const props = { open: true, onOpenChange: vi.fn(), loanId: 'l-1', loanNumber: 'LN-2025-0089', cuotas: CUOTAS, onDone: vi.fn(), ...over };
  const router = createMemoryRouter([{ path: '/', element: <WaiveLateFeeDialog {...props} /> }]);
  render(<RouterProvider router={router} />);
  return props;
}

const digitos = () => [1, 2, 3, 4, 5, 6].map((n) => screen.getByLabelText(`Dígito ${n}`) as HTMLInputElement);

async function autorizar(usuario: ReturnType<typeof userEvent.setup>, motivo = 'Cliente con buen historial') {
  await screen.findByRole('option', { name: /ana dueña · dueño/i });
  await usuario.type(screen.getByLabelText(/^motivo/i), motivo);
  await usuario.selectOptions(screen.getByLabelText(/^autoriza$/i), '7');
  await usuario.click(digitos()[0]);
  await usuario.paste('123456');
}

const boton = () => screen.getByRole('button', { name: /autorizar y condonar/i });

beforeEach(() => {
  sesion.user = { is_tenant_owner: true };
  permisos.negar.clear();
  waiveLateFee.mockReset();
  voidLateFeeWaiver.mockReset();
  getReverseAuthorizers.mockReset().mockResolvedValue([
    { id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' },
    { id: 9, full_name: 'Luis Admin', role_label: 'Administrador' },
  ]);
});

describe('condonar mora', () => {
  it('lista las cuotas con mora pendiente, todas marcadas y por el total', async () => {
    renderWaive();
    const dialogo = await screen.findByRole('alertdialog', { name: /condonar mora de LN-2025-0089/i });
    const c3 = within(dialogo).getByRole('checkbox', { name: /cuota 3/i });
    const c4 = within(dialogo).getByRole('checkbox', { name: /cuota 4/i });
    expect(c3).toBeChecked();
    expect(c4).toBeChecked();
    expect(within(dialogo).getByLabelText(/monto a condonar de la cuota 3/i)).toHaveValue('500.00');
    expect(within(dialogo).getByLabelText(/monto a condonar de la cuota 4/i)).toHaveValue('250.50');
    expect(within(dialogo).getByTestId('waive-total')).toHaveTextContent('RD$ 750.50');
    expect(within(dialogo).getByText(/autorización del dueño o un administrador/i)).toBeInTheDocument();
    expect(digitos()).toHaveLength(6);
  });

  it('usa el símbolo de la moneda del préstamo en el total, los montos y el prefijo', async () => {
    renderWaive({ currency: 'USD' });
    const dialogo = await screen.findByRole('alertdialog', { name: /condonar mora de LN-2025-0089/i });
    expect(within(dialogo).getByTestId('waive-total')).toHaveTextContent('US$ 750.50');
    expect(within(dialogo).getAllByText('US$').length).toBeGreaterThan(0);
    expect(dialogo.textContent).not.toContain('RD$');
  });

  it('envía las cuotas marcadas con su monto, el motivo y la autorización; luego cierra y avisa', async () => {
    waiveLateFee.mockResolvedValue({ waivers: [], loan: { outstanding_balance: '1.00', mora_pendiente: '250.50' } });
    const usuario = userEvent.setup();
    const props = renderWaive();
    await screen.findByRole('alertdialog');
    await usuario.click(screen.getByRole('checkbox', { name: /cuota 4/i }));
    const monto = screen.getByLabelText(/monto a condonar de la cuota 3/i);
    await usuario.clear(monto);
    await usuario.type(monto, '200');
    expect(screen.getByTestId('waive-total')).toHaveTextContent('RD$ 200.00');
    await autorizar(usuario);
    await usuario.click(boton());

    await waitFor(() =>
      expect(waiveLateFee).toHaveBeenCalledWith('l-1', {
        items: [{ schedule: 's-3', amount: '200.00' }],
        reason: 'Cliente con buen historial',
        authorizer_id: 7,
        code: '123456',
      }),
    );
    await waitFor(() => expect(props.onDone).toHaveBeenCalled());
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('un monto mayor que la mora pendiente se marca junto al campo y desactiva «Condonar»', async () => {
    const usuario = userEvent.setup();
    renderWaive();
    await autorizar(usuario);
    expect(boton()).toBeEnabled();
    const monto = screen.getByLabelText(/monto a condonar de la cuota 3/i);
    await usuario.clear(monto);
    await usuario.type(monto, '500.01');
    expect(monto).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('La mora pendiente de la cuota 3 es RD$ 500.00.')).toBeInTheDocument();
    expect(boton()).toBeDisabled();
  });

  it('un monto con más de 2 decimales se rechaza con el mensaje del servidor, sin redondear', async () => {
    const usuario = userEvent.setup();
    renderWaive();
    await autorizar(usuario);
    const monto = screen.getByLabelText(/monto a condonar de la cuota 3/i);
    await usuario.clear(monto);
    await usuario.type(monto, '1,00.005');
    expect(monto).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('El monto admite hasta 2 decimales.')).toBeInTheDocument();
    expect(boton()).toBeDisabled();
    await usuario.clear(monto);
    await usuario.type(monto, '100.50');
    expect(boton()).toBeEnabled();
  });

  it('cuotasConMora deja fuera las cuotas castigadas (written_off)', () => {
    const cuotas = cuotasConMora([
      { id: 'a', installment_number: 1, status: 'overdue', late_fee_amount: '100.00' },
      { id: 'b', installment_number: 2, status: 'written_off', late_fee_amount: '100.00' },
    ]);
    expect(cuotas.map((c) => c.schedule)).toEqual(['a']);
  });

  it('sin cuotas marcadas o sin motivo no se puede condonar', async () => {
    const usuario = userEvent.setup();
    renderWaive();
    await screen.findByRole('option', { name: /ana dueña · dueño/i });
    await usuario.selectOptions(screen.getByLabelText(/^autoriza$/i), '7');
    await usuario.click(digitos()[0]);
    await usuario.paste('123456');
    expect(boton()).toBeDisabled(); // falta el motivo
    await usuario.type(screen.getByLabelText(/^motivo/i), 'Acuerdo de pago');
    expect(boton()).toBeEnabled();
    await usuario.click(screen.getByRole('checkbox', { name: /cuota 3/i }));
    await usuario.click(screen.getByRole('checkbox', { name: /cuota 4/i }));
    expect(boton()).toBeDisabled();
  });

  it('el código rechazado (400) va bajo las cajas y el diálogo sigue abierto', async () => {
    waiveLateFee.mockRejectedValue(axiosError(400, { code: ['Código incorrecto. Quedan 2 intentos.'] }));
    const usuario = userEvent.setup();
    const props = renderWaive();
    await autorizar(usuario);
    await usuario.click(boton());
    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent('Código incorrecto. Quedan 2 intentos.');
    expect(alerta.id).toBe('waive-code-error');
    expect(screen.getByRole('group', { name: /código de 6 dígitos/i })).toHaveAttribute('aria-describedby', 'waive-code-error');
    expect(digitos()[0]).toHaveAttribute('aria-invalid', 'true');
    expect(props.onDone).not.toHaveBeenCalled();
    expect(props.onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('el 429 se muestra como bloqueo', async () => {
    waiveLateFee.mockRejectedValue(axiosError(429, { detail: 'Autorización bloqueada 15 minutos por intentos fallidos.' }));
    const usuario = userEvent.setup();
    renderWaive();
    await autorizar(usuario);
    await usuario.click(boton());
    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/autorización bloqueada/i);
    expect(alerta.id).toBe('waive-lock');
  });

  it('el error de monto del servidor va junto a la cuota que lo tiene', async () => {
    waiveLateFee.mockRejectedValue(axiosError(400, { items: [{}, { amount: ['La mora pendiente de la cuota 4 es RD$ 100.00.'] }] }));
    const usuario = userEvent.setup();
    renderWaive();
    await autorizar(usuario);
    await usuario.click(boton());
    const msg = await screen.findByText('La mora pendiente de la cuota 4 es RD$ 100.00.');
    expect(screen.getByLabelText(/monto a condonar de la cuota 4/i)).toHaveAttribute('aria-describedby', msg.id);
    expect(screen.getByLabelText(/monto a condonar de la cuota 4/i)).toHaveAttribute('aria-invalid', 'true');
  });

  it('el motivo rechazado por el servidor va bajo el motivo', async () => {
    waiveLateFee.mockRejectedValue(axiosError(400, { reason: ['Indica el motivo de la condonación.'] }));
    const usuario = userEvent.setup();
    renderWaive();
    await autorizar(usuario);
    await usuario.click(boton());
    const msg = await screen.findByText('Indica el motivo de la condonación.');
    expect(screen.getByLabelText(/^motivo/i)).toHaveAttribute('aria-describedby', expect.stringContaining(msg.id));
  });
});

describe('anular una condonación', () => {
  const WAIVER = {
    id: 'w-1',
    loan: 'l-1',
    schedule: 's-3',
    installment_number: 3,
    amount: '200.00',
    currency: 'DOP',
    reason: 'Cliente con buen historial',
    authorized_by: { id: 7, name: 'Ana Dueña' },
    created_by: { id: 8, name: 'Luis Almonte' },
    created_at: '2026-12-04 21:02:53',
    voided_at: null,
    voided_by: null,
    void_reason: '',
  };

  it('pide motivo y la misma autorización y llama a anular', async () => {
    voidLateFeeWaiver.mockResolvedValue({ waiver: { ...WAIVER, voided_at: 'x' }, loan: {} });
    const usuario = userEvent.setup();
    const props = { open: true, onOpenChange: vi.fn(), loanId: 'l-1', waiver: WAIVER, onDone: vi.fn() };
    const router = createMemoryRouter([{ path: '/', element: <VoidLateFeeWaiverDialog {...props} /> }]);
    render(<RouterProvider router={router} />);

    const dialogo = await screen.findByRole('alertdialog', { name: /anular la condonación de la cuota 3/i });
    expect(within(dialogo).getByText(/RD\$ 200\.00/)).toBeInTheDocument();
    await autorizar(usuario, 'Condonada por error');
    await usuario.click(screen.getByRole('button', { name: /autorizar y anular/i }));
    await waitFor(() =>
      expect(voidLateFeeWaiver).toHaveBeenCalledWith('l-1', 'w-1', { reason: 'Condonada por error', authorizer_id: 7, code: '123456' }),
    );
    await waitFor(() => expect(props.onDone).toHaveBeenCalled());
  });
});
