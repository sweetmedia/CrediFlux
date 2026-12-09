import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Error de axios como el que rechaza apiClient. */
function axiosError(status: number, data: unknown) {
  const response = { status, data, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } };
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, response as AxiosResponse);
}

const reversePayment = vi.fn();
const getReverseAuthorizers = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  paymentsAPI: {
    reversePayment: (...args: unknown[]) => reversePayment(...args),
    getReverseAuthorizers: () => getReverseAuthorizers(),
  },
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
const sesion = vi.hoisted(() => ({ user: { is_tenant_owner: true } as { is_tenant_owner: boolean } | null }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => ({ user: sesion.user }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

import { ReversePaymentDialog } from '@/components/payments/ReversePaymentDialog';

function renderDialog(overrides: Partial<React.ComponentProps<typeof ReversePaymentDialog>> = {}) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    paymentId: 'pago-1',
    currency: 'DOP',
    onReversed: vi.fn(),
    ...overrides,
  };
  const router = createMemoryRouter([{ path: '/', element: <ReversePaymentDialog {...props} /> }]);
  render(<RouterProvider router={router} />);
  return props;
}

const digitos = () => [1, 2, 3, 4, 5, 6].map((n) => screen.getByLabelText(`Dígito ${n}`) as HTMLInputElement);
const codigo = () => digitos().map((d) => d.value).join('');

async function llenar(usuario: ReturnType<typeof userEvent.setup>, code = '123456') {
  await screen.findByRole('option', { name: /ana dueña · dueño/i });
  await usuario.type(screen.getByLabelText(/motivo/i), 'Pago duplicado');
  await usuario.selectOptions(screen.getByLabelText(/^autoriza$/i), '7');
  await usuario.click(digitos()[0]);
  await usuario.paste(code);
}

beforeEach(() => {
  sesion.user = { is_tenant_owner: true };
  permisos.negar.clear();
  reversePayment.mockReset();
  getReverseAuthorizers.mockReset().mockResolvedValue([
    { id: 7, full_name: 'Ana Dueña', role_label: 'Dueño' },
    { id: 9, full_name: 'Luis Admin', role_label: 'Administrador' },
  ]);
});

describe('diálogo de reverso con autorización TOTP', () => {
  it('muestra el pago, lo que cambia y pide motivo, autorizador y código', async () => {
    renderDialog({
      paymentNumber: 'RC-04418',
      customer: 'Carlos Díaz',
      amount: '8000.00',
      balanceAntes: '37500.00',
      balanceDespues: '33200.00',
      cuotasLabel: 'cuotas 3–4',
    });
    const dialogo = await screen.findByRole('alertdialog', { name: '¿Revertir RC-04418?' });
    expect(within(dialogo).getByText(/no se puede deshacer/i)).toBeInTheDocument();
    // El balance vuelve al de antes del pago: el de ahora tachado.
    expect(within(dialogo).getByText('33,200.00').tagName).toBe('S');
    expect(within(dialogo).getByText('37,500.00')).toBeInTheDocument();
    expect(within(dialogo).getByText(/cuotas 3–4/i)).toBeInTheDocument();
    expect(within(dialogo).getByText(/RD\$ 8,000\.00/)).toBeInTheDocument();
    expect(within(dialogo).getByText(/autorización del dueño o un administrador/i)).toBeInTheDocument();
    expect(within(dialogo).getByRole('group', { name: /código de 6 dígitos/i })).toBeInTheDocument();
    expect(digitos()).toHaveLength(6);
  });

  it('envía motivo, autorizador y código, y cierra al terminar', async () => {
    reversePayment.mockResolvedValue({ message: 'ok' });
    const usuario = userEvent.setup();
    const props = renderDialog();

    const confirmar = await screen.findByRole('button', { name: 'Autorizar y revertir' });
    expect(confirmar).toBeDisabled();
    await llenar(usuario);
    expect(codigo()).toBe('123456');
    expect(confirmar).toBeEnabled();
    await usuario.click(confirmar);

    await waitFor(() => expect(reversePayment).toHaveBeenCalledWith('pago-1', 'Pago duplicado', 7, '123456'));
    await waitFor(() => expect(props.onReversed).toHaveBeenCalled());
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('el motivo es obligatorio', async () => {
    const usuario = userEvent.setup();
    renderDialog();
    await screen.findByRole('option', { name: /ana dueña · dueño/i });
    await usuario.selectOptions(screen.getByLabelText(/^autoriza$/i), '7');
    await usuario.click(digitos()[0]);
    await usuario.paste('123456');
    expect(screen.getByRole('button', { name: 'Autorizar y revertir' })).toBeDisabled();
    await usuario.type(screen.getByLabelText(/motivo/i), '   ');
    expect(screen.getByRole('button', { name: 'Autorizar y revertir' })).toBeDisabled();
  });

  it('las cajas del código avanzan solas, ignoran letras y el borrar vuelve atrás', async () => {
    const usuario = userEvent.setup();
    renderDialog();
    await screen.findByRole('option', { name: /ana dueña · dueño/i });
    await usuario.click(digitos()[0]);
    await usuario.keyboard('12a3');
    expect(codigo()).toBe('123');
    expect(digitos()[3]).toHaveFocus();
    await usuario.keyboard('{Backspace}');
    expect(codigo()).toBe('12');
    expect(digitos()[2]).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Autorizar y revertir' })).toBeDisabled();
  });

  it('pegar un código completo llena las 6 cajas', async () => {
    const usuario = userEvent.setup();
    renderDialog();
    await screen.findByRole('option', { name: /ana dueña · dueño/i });
    await usuario.click(digitos()[0]);
    await usuario.paste('48 19 06');
    expect(codigo()).toBe('481906');
  });

  it('muestra los intentos que quedan bajo el código y sigue abierto', async () => {
    reversePayment.mockRejectedValue(axiosError(400, { code: ['Código incorrecto. Quedan 2 intentos.'] }));
    const usuario = userEvent.setup();
    const props = renderDialog();
    await llenar(usuario);
    await usuario.click(screen.getByRole('button', { name: 'Autorizar y revertir' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent('Código incorrecto. Quedan 2 intentos.');
    expect(alerta.id).toBe('reverse-code-error');
    expect(screen.getByRole('group', { name: /código de 6 dígitos/i })).toHaveAttribute('aria-describedby', 'reverse-code-error');
    expect(digitos()[0]).toHaveAttribute('aria-invalid', 'true');
    expect(props.onOpenChange).not.toHaveBeenCalledWith(false);
    expect(props.onReversed).not.toHaveBeenCalled();
    expect(codigo()).toBe('');
  });

  it('muestra el bloqueo de 15 minutos (429) como bloqueo', async () => {
    reversePayment.mockRejectedValue(axiosError(429, { detail: 'Autorización bloqueada 15 minutos por intentos fallidos.' }));
    const usuario = userEvent.setup();
    renderDialog();
    await llenar(usuario);
    await usuario.click(screen.getByRole('button', { name: 'Autorizar y revertir' }));

    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(/autorización bloqueada/i);
    expect(alerta).toHaveTextContent(/bloqueada 15 minutos/i);
    expect(alerta.id).toBe('reverse-lock');
  });

  it('sin autorizadores avisa y enlaza a Equipo', async () => {
    getReverseAuthorizers.mockResolvedValue([]);
    renderDialog();
    expect(
      await screen.findByText(/ningún dueño o administrador tiene la verificación en dos pasos activa/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /equipo/i })).toHaveAttribute('href', '/users');
    expect(screen.getByRole('button', { name: 'Autorizar y revertir' })).toBeDisabled();
  });

  it('sin acceso a Equipo no enlaza a una pantalla que no puede abrir', async () => {
    permisos.negar.add('team.view');
    getReverseAuthorizers.mockResolvedValue([]);
    renderDialog();
    await screen.findByText(/ningún dueño o administrador/i);
    expect(screen.queryByRole('link', { name: /equipo/i })).not.toBeInTheDocument();
  });

  it('sin autorizadores, a quien no es dueño le dice que pida el código al dueño o a otro administrador', async () => {
    sesion.user = { is_tenant_owner: false };
    getReverseAuthorizers.mockResolvedValue([]);
    renderDialog();
    expect(
      await screen.findByText('Pide el código al dueño o a otro administrador con 2FA activa.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/ningún dueño o administrador/i)).not.toBeInTheDocument();
  });
});
