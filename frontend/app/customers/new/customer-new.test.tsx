import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createCustomer = vi.fn();
const guarantorCheck = vi.fn();
const createReference = vi.fn();
vi.mock('@/lib/api/customers', () => ({
  customersAPI: {
    createCustomer: (...a: unknown[]) => createCustomer(...a),
    guarantorCheck: (...a: unknown[]) => guarantorCheck(...a),
  },
  referencesAPI: { create: (...a: unknown[]) => createReference(...a) },
}));

const createPhone = vi.fn();
const createEmail = vi.fn();
vi.mock('@/lib/api/contacts', () => ({
  contactsAPI: {
    createPhone: (...a: unknown[]) => createPhone(...a),
    createEmail: (...a: unknown[]) => createEmail(...a),
  },
}));

const validateCedula = vi.fn();
vi.mock('@/lib/api/cedula', () => ({
  cedulaAPI: { validate: (...a: unknown[]) => validateCedula(...a) },
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

// jsdom no implementa scrollTo
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

import NewCustomerPage from '@/app/customers/new/page';

const SIN_GARANTIAS = { is_customer: false, customer_id: null, guarantor_of: [] };

function montar() {
  const router = createMemoryRouter(
    [
      { path: '/customers/new', element: <NewCustomerPage /> },
      { path: '/customers/:id', element: <p>detalle del cliente</p> },
      { path: '/customers', element: <p>lista</p> },
    ],
    { initialEntries: ['/customers/new'] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

/** Paso 1 con una cédula que no está en el padrón, y paso 2 escrito a mano. */
async function completarPasos1y2(usuario: ReturnType<typeof userEvent.setup>, { email = true } = {}) {
  await usuario.type(await screen.findByLabelText('Número de cédula'), '00112345678');
  await screen.findByText(/no se encontró en el padrón/i);
  await usuario.click(screen.getByRole('button', { name: /^continuar/i }));

  await usuario.type(await screen.findByLabelText(/^Nombres/), 'Ana María');
  await usuario.type(screen.getByLabelText(/^Primer apellido/), 'Ramírez');
  await usuario.type(screen.getByLabelText(/^Segundo apellido/), 'Guzmán');
  await usuario.type(screen.getByLabelText(/^Fecha de nacimiento/), '1988-03-12');
  await usuario.type(screen.getByLabelText('Teléfono'), '809-555-1234');
  if (email) await usuario.type(screen.getByLabelText('Email'), 'ana@ejemplo.com');
  await usuario.type(screen.getByLabelText('Lugar de nacimiento'), 'Moca');
  await usuario.type(screen.getByLabelText('Dirección actual'), 'Calle 5 #12');
  await usuario.type(screen.getByLabelText('Ciudad'), 'Santiago de los Caballeros');
  await usuario.selectOptions(screen.getByLabelText('Provincia'), 'Santiago');
  await usuario.click(screen.getByRole('button', { name: /^continuar/i }));
}

async function saltarAConfirmar(usuario: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: /información laboral/i });
  await usuario.click(screen.getByRole('button', { name: /^continuar/i }));
  await screen.findByRole('heading', { name: /referencias personales/i });
  await usuario.click(screen.getByRole('button', { name: /revisar y confirmar/i }));
  await screen.findByRole('heading', { name: /confirmar registro/i });
}

describe('nuevo cliente en 5 pasos (/customers/new)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    validateCedula.mockResolvedValue({ found: false, cedula: '00112345678' });
    guarantorCheck.mockResolvedValue(SIN_GARANTIAS);
    createCustomer.mockResolvedValue({ id: 'c-1' });
    createPhone.mockResolvedValue({});
    createEmail.mockResolvedValue({});
    createReference.mockResolvedValue({});
  });

  it('crea cliente sin datos laborales y no envía fechas vacías', async () => {
    const router = montar();
    const usuario = userEvent.setup();

    await completarPasos1y2(usuario);
    await saltarAConfirmar(usuario);
    await usuario.click(screen.getByRole('button', { name: /crear cliente/i }));

    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(1));
    const body = createCustomer.mock.calls[0][0];
    expect(body).not.toHaveProperty('employment_start_date');
    expect(body).not.toHaveProperty('monthly_income');
    expect(Object.values(body)).not.toContain('');
    expect(body).toMatchObject({
      id_type: 'cedula',
      id_number: '00112345678',
      first_name: 'Ana María',
      last_name: 'Ramírez Guzmán',
      date_of_birth: '1988-03-12',
      phone: '+18095551234',
      email: 'ana@ejemplo.com',
      state: 'Santiago',
      birth_place: 'Moca',
    });
    // Sin referencias escritas no se crea ninguna.
    expect(createReference).not.toHaveBeenCalled();
    expect(createPhone).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'c-1', phone: '+18095551234', phone_type: 'landline', is_primary: true }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers/c-1'));
    expect(toast.success).toHaveBeenCalledWith('Cliente creado');
  });

  it('sin email: no viaja la llave ni se crea el correo', async () => {
    montar();
    const usuario = userEvent.setup();

    await completarPasos1y2(usuario, { email: false });
    await saltarAConfirmar(usuario);
    await usuario.click(screen.getByRole('button', { name: /crear cliente/i }));

    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(1));
    expect(createCustomer.mock.calls[0][0]).not.toHaveProperty('email');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Cliente creado'));
    expect(createEmail).not.toHaveBeenCalled();
  });

  it('ingreso mensual y tipo de vivienda del paso laboral', async () => {
    montar();
    const usuario = userEvent.setup();

    await completarPasos1y2(usuario);
    await screen.findByRole('heading', { name: /información laboral/i });
    await usuario.type(screen.getByLabelText('Ingresos mensuales'), '25,000.50');
    await usuario.selectOptions(screen.getByLabelText('Tipo de vivienda'), 'alquilada');
    await usuario.click(screen.getByRole('button', { name: /^continuar/i }));
    await usuario.click(await screen.findByRole('button', { name: /revisar y confirmar/i }));
    await usuario.click(await screen.findByRole('button', { name: /crear cliente/i }));

    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(1));
    expect(createCustomer.mock.calls[0][0]).toMatchObject({ monthly_income: 25000.5, housing_type: 'alquilada' });
  });

  it('si fallan las referencias el cliente no se pierde: aviso y detalle', async () => {
    createReference.mockRejectedValue({ response: { status: 500, data: 'error' } });
    const router = montar();
    const usuario = userEvent.setup();

    await completarPasos1y2(usuario);
    await screen.findByRole('heading', { name: /información laboral/i });
    await usuario.click(screen.getByRole('button', { name: /^continuar/i }));
    await screen.findByRole('heading', { name: /referencias personales/i });
    await usuario.type(screen.getAllByLabelText('Nombre completo')[0], 'Juan Gómez');
    await usuario.type(screen.getAllByLabelText('Teléfono')[0], '829-555-0000');
    await usuario.selectOptions(screen.getAllByLabelText('Relación')[0], 'laboral');
    await usuario.click(screen.getByRole('button', { name: /revisar y confirmar/i }));
    await usuario.click(await screen.findByRole('button', { name: /crear cliente/i }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/customers/c-1'));
    expect(createReference).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'c-1', full_name: 'Juan Gómez', phone: '+18295550000', relationship: 'laboral' }),
    );
    expect(toast.warning).toHaveBeenCalledWith('Cliente creado, pero no se guardaron las referencias');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('sin conexión el aviso dice su propio mensaje, sin «Revise:»', async () => {
    createCustomer.mockRejectedValue(new Error('Network Error'));
    montar();
    const usuario = userEvent.setup();

    await completarPasos1y2(usuario);
    await saltarAConfirmar(usuario);
    await usuario.click(screen.getByRole('button', { name: /crear cliente/i }));

    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('No se pudo conectar con el servidor.');
    expect(aviso).not.toHaveTextContent(/revise/i);
    expect(screen.getByRole('heading', { name: /confirmar registro/i })).toBeInTheDocument();
  });

  it('un ingreso con signo o letras se marca en el paso laboral y no se reescribe', async () => {
    montar();
    const usuario = userEvent.setup();

    await completarPasos1y2(usuario);
    await screen.findByRole('heading', { name: /información laboral/i });
    const ingreso = screen.getByLabelText('Ingresos mensuales');
    await usuario.type(ingreso, '-5000');
    await usuario.click(screen.getByRole('button', { name: /^continuar/i }));

    expect(ingreso).toHaveAttribute('aria-invalid', 'true');
    expect(ingreso).toHaveValue('-5000');
    expect(screen.getByRole('heading', { name: /información laboral/i })).toBeInTheDocument();

    await usuario.clear(ingreso);
    await usuario.type(ingreso, '5k');
    await usuario.click(screen.getByRole('button', { name: /^continuar/i }));
    expect(ingreso).toHaveAttribute('aria-invalid', 'true');
  });

  it('error del servidor vuelve al paso del campo con etiqueta', async () => {
    createCustomer.mockRejectedValue({ response: { status: 400, data: { phone: ['El número no es válido.'] } } });
    const router = montar();
    const usuario = userEvent.setup();

    await completarPasos1y2(usuario);
    await saltarAConfirmar(usuario);
    await usuario.click(screen.getByRole('button', { name: /crear cliente/i }));

    const telefono = await screen.findByLabelText('Teléfono');
    expect(screen.getByRole('heading', { name: /datos personales/i })).toBeInTheDocument();
    expect(telefono).toHaveAttribute('aria-invalid', 'true');
    expect(telefono).toHaveAccessibleDescription('Teléfono: El número no es válido.');
    expect(screen.getByText(/no se pudo crear el cliente/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Revise: Teléfono: El número no es válido.');
    expect(screen.queryByText(/\bphone\b/)).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/customers/new');
  });

  it('cedula encontrada bloquea los campos del padrón', async () => {
    validateCedula.mockResolvedValue({
      found: true,
      cedula: '00156789014',
      nombres: 'Ana María',
      first_name: 'Ana',
      middle_name: 'María',
      apellido1: 'Ramírez',
      apellido2: 'Guzmán',
      nombre_completo: 'Ana María Ramírez Guzmán',
      fecha_nacimiento: '1988-03-12',
      sexo: 'F',
      estado_civil: 'S',
      lugar_nacimiento: 'Santiago de los Caballeros, R.D.',
    });
    montar();
    const usuario = userEvent.setup();

    await usuario.type(await screen.findByLabelText('Número de cédula'), '00156789014');
    expect(await screen.findByText(/identidad verificada en padrón jce/i)).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: /usar estos datos y continuar/i }));

    const nombres = await screen.findByLabelText(/^Nombres/);
    expect(nombres).toHaveValue('Ana María');
    expect(nombres).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/^Primer apellido/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/^Fecha de nacimiento/)).toHaveAttribute('readonly');
    const lugar = screen.getByLabelText(/^Lugar de nacimiento/);
    expect(lugar).toHaveValue('Santiago de los Caballeros, R.D.');
    expect(lugar).toHaveAttribute('readonly');
    // Lo que no viene del padrón se sigue escribiendo.
    expect(screen.getByLabelText('Teléfono')).not.toHaveAttribute('readonly');
  });

  it('aviso de garante', async () => {
    guarantorCheck.mockResolvedValue({
      is_customer: false,
      customer_id: null,
      guarantor_of: [
        { customer_id: 'c-9', customer_name: 'Juan Pérez', loan_id: 'l-1', loan_number: 'LN-2026-0142', status: 'active' },
      ],
    });
    montar();
    const usuario = userEvent.setup();

    await usuario.type(await screen.findByLabelText('Número de cédula'), '00112345678');

    expect(await screen.findByText(/es garante de un cliente existente/i)).toBeInTheDocument();
    expect(screen.getByText('Juan Pérez')).toBeInTheDocument();
    expect(screen.getByText(/LN-2026-0142/)).toBeInTheDocument();
    expect(guarantorCheck).toHaveBeenCalledWith('00112345678');
  });
});
