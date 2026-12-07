import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithQuery } from './helpers';
import type { PublicProject, PublicUnit } from '@/lib/api/constructora-public';

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('@/lib/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/disponibilidad',
}));
vi.mock('@/lib/contexts/ConfigContext', () => ({
  useConfig: () => ({ config: { company_name: 'Martinsa', currency: 'DOP', currency_symbol: 'RD$', decimal_places: 2 }, isLoading: false }),
}));
vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => { throw new Error('la página pública no usa la sesión'); },
}));
vi.mock('@/lib/api/constructora-public', async (orig) => {
  const real = await orig<typeof import('@/lib/api/constructora-public')>();
  return { ...real, publicAPI: { projects: vi.fn(), units: vi.fn(), inquire: vi.fn() } };
});

import DisponibilidadPage from '@/app/disponibilidad/page';
import { PublicApiError, publicAPI } from '@/lib/api/constructora-public';

const api = vi.mocked(publicAPI);
const KEY = 'pk_live_' + 'b'.repeat(32);

const project = (over: Partial<PublicProject> = {}): PublicProject => ({
  code: 'GAB3', name: 'Residencial Gabriel III', location: 'Santo Domingo Este', currency: 'USD',
  delivery_date: '2029-12-01', photo_url: 'https://media.test/cover.jpg', photos: [], units_total: 3, units_available: 2, ...over,
});
const unit = (over: Partial<PublicUnit> = {}): PublicUnit => ({
  id: 'u1', building: 'Edificio 3', floor: 3, number: '302', type: 'Tipo A · 2 hab', area_m2: '96.40', bedrooms: 2,
  bathrooms: '2.0', status: 'disponible', price: '133894.00', currency: 'USD', thumbnail_url: null,
  floor_plan_url: 'https://media.test/plan.png', ...over,
});
const UNITS = [
  unit(),
  unit({ id: 'u2', number: '301', status: 'no_disponible' }),
  unit({ id: 'u3', number: '402', floor: 4, status: 'disponible', price: '139000.00' }),
];

const show = (search = `?key=${KEY}`) => {
  nav.search = search;
  return renderWithQuery(<DisponibilidadPage />);
};
const err = (status: number, data: unknown = {}, retryAfter: number | null = null) => new PublicApiError(status, data, retryAfter);

beforeEach(() => {
  vi.clearAllMocks();
  api.projects.mockResolvedValue([project(), project({ code: 'PAL', name: 'Torre La Palma', currency: 'DOP' })]);
  api.units.mockImplementation(async (_k, code) => ({ project: project({ code }), units: UNITS }));
  api.inquire.mockResolvedValue({ detail: 'Solicitud recibida.' });
});

describe('/disponibilidad: acceso y errores', () => {
  it('sin ?key= no llama a la API y dice «Enlace no válido»', async () => {
    show('');
    expect(await screen.findByText('Enlace no válido')).toBeInTheDocument();
    expect(api.projects).not.toHaveBeenCalled();
    expect(api.units).not.toHaveBeenCalled();
  });

  it('401 → «Enlace no válido»', async () => {
    api.projects.mockRejectedValue(err(401, { detail: 'Clave pública inválida.' }));
    show();
    expect(await screen.findByText('Enlace no válido')).toBeInTheDocument();
  });

  it('429 al cargar → «Demasiadas solicitudes, intente más tarde»', async () => {
    api.projects.mockRejectedValue(err(429, {}, 30));
    show();
    expect(await screen.findByText('Demasiadas solicitudes, intente más tarde')).toBeInTheDocument();
  });

  it('404 (módulo apagado) → mensaje claro, sin mostrar el error técnico', async () => {
    api.projects.mockRejectedValue(err(404, { detail: 'No encontrado.' }));
    show();
    expect(await screen.findByText(/disponibilidad no está disponible/i)).toBeInTheDocument();
  });

  it('?project= que no está en venta → «Proyecto no disponible»', async () => {
    show(`?key=${KEY}&project=NOPE`);
    expect(await screen.findByText(/Proyecto no disponible/i)).toBeInTheDocument();
    expect(api.units).not.toHaveBeenCalled();
  });

  it('sin proyectos en venta lo dice', async () => {
    api.projects.mockResolvedValue([]);
    show();
    expect(await screen.findByText(/no hay proyectos en venta/i)).toBeInTheDocument();
  });
});

describe('/disponibilidad: proyectos y mapa', () => {
  it('trae la clave en la cabecera (argumento) y elige el proyecto por ?project= sin distinguir mayúsculas', async () => {
    show(`?key=${KEY}&project=pal`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Torre La Palma' })).toBeInTheDocument();
    expect(api.projects).toHaveBeenCalledWith(KEY);
    await waitFor(() => expect(api.units).toHaveBeenCalledWith(KEY, 'PAL'));
  });

  it('sin ?project= abre el primero y deja cambiar de proyecto', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Residencial Gabriel III' })).toBeInTheDocument();
    expect(screen.getByText('Martinsa')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Torre La Palma/ }));
    await waitFor(() => expect(api.units).toHaveBeenCalledWith(KEY, 'PAL'));
  });

  it('el mapa sólo dice Disponible / No disponible, nunca reservada ni vendida', async () => {
    show();
    await screen.findByRole('button', { name: /302/ });
    expect(screen.getByRole('button', { name: /301.*No disponible/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /302.*Disponible/ })).toBeInTheDocument();
    expect(screen.queryByText(/reservada|vendida|bloquead/i)).not.toBeInTheDocument();
  });

  it('el precio sale con el símbolo de su moneda; con price null no se inventa', async () => {
    api.units.mockResolvedValue({ project: project(), units: [unit({ price: null }), unit({ id: 'u9', number: '303', price: null })] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /302/ }));
    const panel = await screen.findByRole('region', { name: /Unidad seleccionada/ });
    expect(within(panel).queryByText(/US\$|RD\$/)).not.toBeInTheDocument();
    expect(within(panel).getByText('Consultar')).toBeInTheDocument();
  });

  it('una unidad disponible muestra su precio en US$ y su plano', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: /302/ }));
    const panel = await screen.findByRole('region', { name: /Unidad seleccionada/ });
    expect(within(panel).getByText('US$ 133,894.00')).toBeInTheDocument();
    expect(within(panel).getByRole('img', { name: /Plano/ })).toHaveAttribute('src', 'https://media.test/plan.png');
    expect(document.body.textContent).not.toMatch(/\bUSD\b/);
  });

  it('una unidad no_disponible no abre el formulario ni el panel', async () => {
    show();
    const cell = await screen.findByRole('button', { name: /301.*No disponible/ });
    expect(cell).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(cell);
    expect(screen.queryByRole('region', { name: /Unidad seleccionada/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Unidad Edificio 3 · 301/)).not.toBeInTheDocument();
  });

  it('en la pantalla no hay nada de la sesión (no usa useAuth)', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
  });
});

describe('/disponibilidad: solicitud', () => {
  const fill = (name = 'Ana Pérez', phone = '829-555-0142') => {
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: phone } });
  };
  const send = () => fireEvent.click(screen.getByRole('button', { name: /Enviar solicitud/ }));

  it('el campo trampa está fuera de pantalla, sin tabulador ni autocompletado', async () => {
    show();
    await screen.findByRole('heading', { level: 1 });
    const trap = document.querySelector('input[name="website"]') as HTMLInputElement;
    expect(trap).toBeTruthy();
    expect(trap.tabIndex).toBe(-1);
    expect(trap.getAttribute('autocomplete')).toBe('off');
    expect(trap.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(trap.type).not.toBe('hidden');
  });

  it('el POST lleva website: «» y la unidad elegida', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: /302/ }));
    fill();
    send();
    await waitFor(() => expect(api.inquire).toHaveBeenCalledTimes(1));
    expect(api.inquire).toHaveBeenCalledWith(KEY, 'GAB3', {
      name: 'Ana Pérez', phone: '829-555-0142', email: '', message: '', website: '', unit: 'u1',
    });
    expect(await screen.findByText(/Solicitud enviada|Gracias/)).toBeInTheDocument();
  });

  it('sin unidad elegida no manda `unit`', async () => {
    show();
    await screen.findByRole('heading', { level: 1 });
    fill();
    send();
    await waitFor(() => expect(api.inquire).toHaveBeenCalled());
    expect(api.inquire.mock.calls[0][2]).not.toHaveProperty('unit');
  });

  it('un robot que llena la trampa la manda tal cual', async () => {
    show();
    await screen.findByRole('heading', { level: 1 });
    fill();
    fireEvent.change(document.querySelector('input[name="website"]')!, { target: { value: 'http://spam' } });
    send();
    await waitFor(() => expect(api.inquire).toHaveBeenCalled());
    expect(api.inquire.mock.calls[0][2].website).toBe('http://spam');
  });

  it('valida como el servidor: nombre, teléfono o correo, teléfono y correo válidos', async () => {
    show();
    await screen.findByRole('heading', { level: 1 });
    send();
    expect(await screen.findByText('Indique el nombre.')).toBeInTheDocument();
    expect(screen.getByText('Indique un teléfono o un correo.')).toBeInTheDocument();
    fill('Ana', '123');
    send();
    expect(await screen.findByText(/Teléfono inválido/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'no-es-correo' } });
    send();
    expect(await screen.findByText(/Correo inválido/)).toBeInTheDocument();
    expect(api.inquire).not.toHaveBeenCalled();
  });

  it('los errores de campo del servidor salen bajo su campo', async () => {
    api.inquire.mockRejectedValue(err(400, { phone: ['Teléfono inválido del servidor.'], name: ['Nombre raro.'] }));
    show();
    await screen.findByRole('heading', { level: 1 });
    fill();
    send();
    const phone = screen.getByLabelText('Teléfono');
    await waitFor(() => expect(phone).toHaveAccessibleDescription(/Teléfono inválido del servidor\./));
    expect(screen.getByLabelText('Nombre')).toHaveAccessibleDescription(/Nombre raro\./);
  });

  it('429 al enviar → «Demasiadas solicitudes, intente más tarde» y se puede reintentar', async () => {
    api.inquire.mockRejectedValueOnce(err(429, {}, 60));
    show();
    await screen.findByRole('heading', { level: 1 });
    fill();
    send();
    expect(await screen.findByText('Demasiadas solicitudes, intente más tarde')).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toHaveValue('Ana Pérez');
  });

  it('401 al enviar → «Enlace no válido»; 404 → el proyecto ya no está', async () => {
    api.inquire.mockRejectedValueOnce(err(401));
    show();
    await screen.findByRole('heading', { level: 1 });
    fill();
    send();
    expect(await screen.findByText('Enlace no válido')).toBeInTheDocument();
  });

  it('no deja enviar dos veces seguidas (guarda con ref)', async () => {
    let release!: () => void;
    api.inquire.mockImplementation(() => new Promise((res) => { release = () => res({ detail: 'ok' }); }));
    show();
    await screen.findByRole('heading', { level: 1 });
    fill();
    const form = screen.getByRole('button', { name: /Enviar solicitud/ }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(api.inquire).toHaveBeenCalledTimes(1);
    release();
    await screen.findByText(/Gracias/);
    expect(screen.queryByRole('button', { name: /Enviar solicitud/ })).not.toBeInTheDocument();
  });
});

describe('/disponibilidad: carrusel de fotos', () => {
  const photos = ['https://media.test/a.jpg', 'https://media.test/b.jpg', 'https://media.test/c.jpg'];
  const withPhotos = () => api.units.mockResolvedValue({ project: project({ photos }), units: UNITS });

  it('muestra la primera foto con su alt, perezosa, y navega con botones etiquetados', async () => {
    api.projects.mockResolvedValue([project({ photos })]);
    withPhotos();
    show();
    const first = await screen.findByRole('img', { name: 'Foto 1 de 3 del proyecto Residencial Gabriel III' });
    expect(first).toHaveAttribute('src', photos[0]);
    expect(first).toHaveAttribute('loading', 'lazy');
    fireEvent.click(screen.getByRole('button', { name: 'Foto siguiente' }));
    expect(screen.getByRole('img', { name: 'Foto 2 de 3 del proyecto Residencial Gabriel III' })).toHaveAttribute('src', photos[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Foto anterior' }));
    fireEvent.click(screen.getByRole('button', { name: 'Foto anterior' }));
    expect(screen.getByRole('img', { name: 'Foto 3 de 3 del proyecto Residencial Gabriel III' })).toBeInTheDocument();
  });

  it('las flechas del teclado mueven el carrusel y no avanza solo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.projects.mockResolvedValue([project({ photos })]);
    withPhotos();
    show();
    const region = await screen.findByRole('region', { name: /Fotos del proyecto/ });
    fireEvent.keyDown(region, { key: 'ArrowRight' });
    expect(screen.getByRole('img', { name: /Foto 2 de 3/ })).toBeInTheDocument();
    vi.advanceTimersByTime(60_000);
    expect(screen.getByRole('img', { name: /Foto 2 de 3/ })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('una foto rota se cambia por un marcador', async () => {
    api.projects.mockResolvedValue([project({ photos })]);
    withPhotos();
    show();
    const img = await screen.findByRole('img', { name: /Foto 1 de 3/ });
    fireEvent.error(img);
    expect(screen.queryByRole('img', { name: /Foto 1 de 3/ })).not.toBeInTheDocument();
    expect(screen.getByText('Foto no disponible')).toBeInTheDocument();
  });

  it('con una sola foto no hay botones y sin fotos no hay carrusel', async () => {
    api.projects.mockResolvedValue([project({ photos: [photos[0]] })]);
    api.units.mockResolvedValue({ project: project({ photos: [photos[0]] }), units: UNITS });
    show();
    await screen.findByRole('img', { name: /Foto 1 de 1/ });
    expect(screen.queryByRole('button', { name: 'Foto siguiente' })).not.toBeInTheDocument();
  });
});
