import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import type { Lead, Project } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/auth', () => ({ authAPI: { getTeamMembers: vi.fn() } }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: { listLeads: vi.fn(), listProjects: vi.fn(), createLead: vi.fn(), updateLead: vi.fn() },
}));

import LeadsPage from '@/app/constructora/leads/page';
import { authAPI } from '@/lib/api/auth';
import { constructoraAPI } from '@/lib/api/constructora';
import { timeAgo } from '@/lib/constructora/dates';

const NOW = new Date('2026-04-10T15:00:00Z');
const VIEW = ['constructora.leads.view'];
const MANAGE = [...VIEW, 'constructora.leads.manage', 'constructora.sales.create', 'constructora.sales.view'];

const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();

function lead(over: Partial<Lead> = {}): Lead {
  return {
    id: 'l1', project: 'p1', project_name: 'Residencial Gabriel III', unit: 'u1', unit_label: 'Ed. 2 · 502',
    name: 'Miguel Ángel Rosario', phone: '829-555-0142', email: '', message: '', source: 'web',
    origin: 'martinsa.com.do', status: 'nuevo', assigned_to: null, assigned_to_name: null, sale: null,
    sale_number: null, contacted_at: null, discard_reason: '', created_at: hoursAgo(1), updated_at: hoursAgo(1),
    ...over,
  };
}

const project: Project = { id: 'p1', name: 'Residencial Gabriel III', code: 'GAB' } as Project;

function mockLeads(results: Lead[], count = results.length) {
  vi.mocked(constructoraAPI.listLeads).mockResolvedValue({ count, next: null, previous: null, results } as never);
}

const show = () => renderWithQuery(<MemoryRouter><LeadsPage /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  auth.current = authValue({ permissions: MANAGE });
  vi.mocked(constructoraAPI.listProjects).mockResolvedValue({ count: 1, next: null, previous: null, results: [project] } as never);
  vi.mocked(authAPI.getTeamMembers).mockResolvedValue({
    results: [{ id: 7, full_name: 'Carlos Tejada', is_active: true }, { id: 8, full_name: 'Baja Inactiva', is_active: false }],
  } as never);
  vi.mocked(constructoraAPI.updateLead).mockResolvedValue({} as never);
});

afterEach(() => vi.useRealTimers());

describe('timeAgo', () => {
  it('cuenta minutos, horas y días desde el «ahora» que recibe', () => {
    const now = NOW.getTime();
    expect(timeAgo(hoursAgo(1), now)).toBe('hace 1 hora');
    expect(timeAgo(hoursAgo(13), now)).toBe('hace 13 horas');
    expect(timeAgo(hoursAgo(48), now)).toBe('hace 2 días');
    expect(timeAgo(new Date(now - 5 * 60000).toISOString(), now)).toBe('hace 5 minutos');
  });
});

describe('Prospectos', () => {
  it('calcula los KPI de la lista con un solo «ahora»: sin contactar son los nuevos de más de 24 h', async () => {
    mockLeads([
      lead({ id: 'a', created_at: hoursAgo(1) }),
      lead({ id: 'b', name: 'Yesenia Batista', created_at: hoursAgo(50) }),
      lead({ id: 'c', name: 'Francisco', status: 'contactado', created_at: hoursAgo(70) }),
      lead({ id: 'd', name: 'Ramón', status: 'convertido', sale: 's1', sale_number: 'VT-1', updated_at: hoursAgo(5) }),
      lead({ id: 'e', name: 'Viejo', status: 'convertido', sale: 's2', updated_at: '2026-03-02T10:00:00Z' }),
    ]);
    show();
    await screen.findByText('Yesenia Batista');
    const kpi = (label: string) => screen.getByText(label, { selector: '.cf-kpi__label' }).closest('.cf-kpi') as HTMLElement;
    expect(within(kpi('Nuevos')).getByText('2')).toBeInTheDocument();
    expect(within(kpi('Sin contactar')).getByText('1')).toBeInTheDocument();
    expect(within(kpi('Contactados')).getByText('1')).toBeInTheDocument();
    expect(within(kpi('Convertidos este mes')).getByText('1')).toBeInTheDocument();
    expect(screen.getAllByText('hace 2 días')).toHaveLength(1 + 1); // 50 h y 70 h
    expect(screen.getByText('Sin contactar', { selector: '.cf-badge' })).toBeInTheDocument();
  });

  it('las pestañas filtran por estado y el filtro de proyecto va al servidor', async () => {
    mockLeads([lead(), lead({ id: 'x', name: 'Luis Mota', status: 'descartado', discard_reason: 'ya vendida' })]);
    show();
    await screen.findByText('Luis Mota');
    fireEvent.click(screen.getByRole('tab', { name: /Descartados/ }));
    expect(screen.getByText('Luis Mota')).toBeInTheDocument();
    expect(screen.queryByText('Miguel Ángel Rosario')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Residencial Gabriel III' }));
    await waitFor(() => expect(constructoraAPI.listLeads).toHaveBeenLastCalledWith(expect.objectContaining({ project: 'p1', page_size: 500 })));
  });

  it('avisa cuando hay más prospectos de los recibidos', async () => {
    mockLeads([lead()], 731);
    show();
    expect(await screen.findByText('Mostrando 1 de 731 — filtra para ver el resto')).toBeInTheDocument();
  });

  it('sin leads.manage no hay acciones de edición ni «Nuevo prospecto»', async () => {
    auth.current = authValue({ permissions: VIEW });
    mockLeads([lead()]);
    show();
    await screen.findByText('Miguel Ángel Rosario');
    for (const name of ['Nuevo prospecto', 'Marcar contactado', 'Asignar', 'Descartar', 'Iniciar venta']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'WhatsApp' })).toBeInTheDocument();
  });

  it('un prospecto convertido no ofrece editar y lleva a su venta', async () => {
    mockLeads([lead({ status: 'convertido', sale: 's9', sale_number: 'VT-9' })]);
    show();
    await screen.findByText('Miguel Ángel Rosario');
    for (const name of ['Marcar contactado', 'Asignar', 'Descartar', 'Iniciar venta']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('link', { name: 'Ver venta' })).toHaveAttribute('href', '/constructora/sales/s9');
  });

  it('«Iniciar venta» va a Nueva venta con ?lead=', async () => {
    mockLeads([lead({ id: 'abc-1' })]);
    show();
    expect(await screen.findByRole('link', { name: 'Iniciar venta' })).toHaveAttribute('href', '/constructora/sales/new?lead=abc-1');
  });

  it('el enlace de WhatsApp usa sólo dígitos', async () => {
    mockLeads([lead({ phone: '+1 (718) 555-0119' })]);
    show();
    const link = await screen.findByRole('link', { name: 'WhatsApp' });
    expect(link).toHaveAttribute('href', 'https://wa.me/17185550119');
  });

  it('un mensaje con HTML se ve como texto literal', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    mockLeads([lead({ message: evil, origin: '<b>evil.com</b>' })]);
    const { container } = show();
    expect(await screen.findByText(evil)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.queryByRole('link', { name: /evil/ })).not.toBeInTheDocument();
  });

  it('«Marcar contactado» manda el estado', async () => {
    mockLeads([lead()]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar contactado' }));
    await waitFor(() => expect(constructoraAPI.updateLead).toHaveBeenCalledWith('l1', { status: 'contactado' }));
  });

  it('descartar sin motivo no envía; con motivo sí', async () => {
    mockLeads([lead()]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar prospecto' }));
    expect(await within(dialog).findByText('Indica el motivo del descarte.')).toBeInTheDocument();
    expect(constructoraAPI.updateLead).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Motivo'), { target: { value: '  No responde  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar prospecto' }));
    await waitFor(() => expect(constructoraAPI.updateLead).toHaveBeenCalledWith('l1', { status: 'descartado', discard_reason: 'No responde' }));
  });

  it('«Asignar» ofrece sólo usuarios activos y manda el elegido', async () => {
    mockLeads([lead()]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Asignar' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Carlos Tejada' });
    expect(within(dialog).queryByRole('option', { name: 'Baja Inactiva' })).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Atiende'), { target: { value: '7' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Asignar' }));
    await waitFor(() => expect(constructoraAPI.updateLead).toHaveBeenCalledWith('l1', { assigned_to: 7 }));
  });

  it('el 400 «Indique un teléfono o un correo.» se ve en el formulario de alta', async () => {
    mockLeads([]);
    vi.mocked(constructoraAPI.createLead).mockRejectedValue({
      response: { status: 400, data: { detail: 'Indique un teléfono o un correo.' } },
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Nuevo prospecto' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Residencial Gabriel III' });
    fireEvent.change(within(dialog).getByLabelText('Proyecto'), { target: { value: 'p1' } });
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Ana Pérez' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear prospecto' }));
    expect(await within(dialog).findByText('Indique un teléfono o un correo.')).toBeInTheDocument();
    expect(constructoraAPI.createLead).toHaveBeenCalledWith(expect.objectContaining({ project: 'p1', name: 'Ana Pérez' }));
  });

  it('sin leads.view muestra el aviso', async () => {
    auth.current = authValue({ permissions: [] });
    show();
    expect(await screen.findByText('No tienes permiso para ver esta sección.')).toBeInTheDocument();
    expect(constructoraAPI.listLeads).not.toHaveBeenCalled();
  });
});
