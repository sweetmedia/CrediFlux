import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import type { Lead, Project } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/api/download', () => ({ downloadFile: vi.fn() }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: { listLeads: vi.fn(), listProjects: vi.fn(), createLead: vi.fn(), updateLead: vi.fn(), listTeam: vi.fn(),
    leadsExportUrl: () => '/api/constructora/leads/export/',
  },
}));

import LeadsPage from '@/app/constructora/leads/page';
import { constructoraAPI } from '@/lib/api/constructora';
import { timeAgo } from '@/lib/constructora/dates';
import { downloadFile } from '@/lib/api/download';
import { toast } from 'sonner';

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
  // Como el servidor: con `status` devuelve sólo esos; sin él, `count` es el total (puede ser mayor que lo recibido).
  vi.mocked(constructoraAPI.listLeads).mockImplementation((async (params?: { status?: string }) => {
    const rows = params?.status ? results.filter((l) => l.status === params.status) : results;
    return { count: params?.status ? rows.length : count, next: null, previous: null, results: rows };
  }) as never);
}

const show = () => renderWithQuery(<MemoryRouter><LeadsPage /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  auth.current = authValue({ permissions: MANAGE });
  vi.mocked(constructoraAPI.listProjects).mockResolvedValue({ count: 1, next: null, previous: null, results: [project] } as never);
  vi.mocked(constructoraAPI.listTeam).mockResolvedValue([
    { id: 7, full_name: 'Carlos Tejada', is_active: true }, { id: 8, full_name: 'Baja Inactiva', is_active: false },
  ] as never);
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
    expect(screen.getAllByText('hace 2 días')).toHaveLength(2); // 50 h y 70 h
    expect(screen.getByText('Sin contactar', { selector: '.cf-badge' })).toBeInTheDocument();
  });

  it('cada pestaña pide su estado al servidor; «Abiertos» junta nuevo y contactado', async () => {
    mockLeads([
      lead(), lead({ id: 'c', name: 'Francisco', status: 'contactado' }),
      lead({ id: 'x', name: 'Luis Mota', status: 'descartado', discard_reason: 'ya vendida' }),
    ]);
    show();
    await screen.findByText('Luis Mota');
    const sent = () => vi.mocked(constructoraAPI.listLeads).mock.calls.map(([p]) => (p as { status?: string }).status);
    expect(sent()).toEqual([undefined]);

    fireEvent.click(screen.getByRole('tab', { name: /Descartados/ }));
    expect(await screen.findByText('Luis Mota')).toBeInTheDocument();
    expect(screen.queryByText('Miguel Ángel Rosario')).not.toBeInTheDocument();
    expect(sent()).toContain('descartado');

    fireEvent.click(screen.getByRole('tab', { name: /Abiertos/ }));
    expect(await screen.findByText('Francisco')).toBeInTheDocument();
    expect(screen.getByText('Miguel Ángel Rosario')).toBeInTheDocument();
    expect(screen.queryByText('Luis Mota')).not.toBeInTheDocument();
    expect(sent()).toEqual(expect.arrayContaining(['nuevo', 'contactado']));
  });

  it('el filtro de proyecto va al servidor', async () => {
    mockLeads([lead()]);
    show();
    await screen.findByText('Miguel Ángel Rosario');
    fireEvent.click(await screen.findByRole('button', { name: 'Residencial Gabriel III' }));
    await waitFor(() => expect(constructoraAPI.listLeads).toHaveBeenLastCalledWith(expect.objectContaining({ project: 'p1', page_size: 500 })));
  });

  it('con la lista truncada, KPI y contadores llevan «+» y se explica', async () => {
    mockLeads([lead()], 731);
    show();
    await screen.findByText('Miguel Ángel Rosario');
    const kpi = screen.getByText('Nuevos', { selector: '.cf-kpi__label' }).closest('.cf-kpi') as HTMLElement;
    expect(within(kpi).getByText('1+')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Todos/ })).toHaveTextContent('1+');
    expect(screen.getByText(/el «\+» marca que hay más/)).toBeInTheDocument();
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

  it('un número local de diez dígitos lleva el 1 de país en WhatsApp', async () => {
    mockLeads([lead({ phone: '829-555-0142' })]);
    show();
    expect(await screen.findByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', 'https://wa.me/18295550142');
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

  it('«Asignar» conserva a quien atiende aunque no esté en la lista y no lo desasigna por accidente', async () => {
    mockLeads([lead({ assigned_to: 99, assigned_to_name: 'Marleny Cruz' })]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Asignar' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Carlos Tejada' });
    expect(within(dialog).getByRole('option', { name: 'Marleny Cruz' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Atiende')).toHaveValue('99');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Asignar' }));
    await waitFor(() => expect(constructoraAPI.updateLead).toHaveBeenCalledWith('l1', { assigned_to: 99 }));
    expect(constructoraAPI.updateLead).not.toHaveBeenCalledWith('l1', { assigned_to: null });
  });

  it('«Sin asignar» explícito sí manda null', async () => {
    mockLeads([lead({ assigned_to: 7, assigned_to_name: 'Carlos Tejada' })]);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Asignar' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Carlos Tejada' });
    fireEvent.change(within(dialog).getByLabelText('Atiende'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Asignar' }));
    await waitFor(() => expect(constructoraAPI.updateLead).toHaveBeenCalledWith('l1', { assigned_to: null }));
  });

  it('«Asignar» queda deshabilitado mientras carga el equipo', async () => {
    mockLeads([lead()]);
    vi.mocked(constructoraAPI.listTeam).mockReturnValue(new Promise(() => {}) as never);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Asignar' }));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Cargando equipo…' });
    expect(submit).toBeDisabled();
    fireEvent.submit(within(dialog).getByLabelText('Atiende').closest('form')!);
    expect(constructoraAPI.updateLead).not.toHaveBeenCalled();
  });

  it('si el equipo no carga muestra el error (con el permiso si es 403) y no deja asignar', async () => {
    mockLeads([lead({ assigned_to: 7, assigned_to_name: 'Carlos Tejada' })]);
    vi.mocked(constructoraAPI.listTeam).mockRejectedValue({ response: { status: 403, data: {} } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Asignar' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/No tienes permiso para ver al equipo/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Asignar' })).toBeDisabled();
    expect(constructoraAPI.updateLead).not.toHaveBeenCalled();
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

describe('Prospectos — exportar', () => {
  it('descarga el CSV con proyecto, búsqueda y el estado de la pestaña (sin page_size)', async () => {
    vi.mocked(downloadFile).mockResolvedValue(undefined);
    mockLeads([lead()]);
    show();
    await screen.findByText('Miguel Ángel Rosario');
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    await waitFor(() => expect(downloadFile).toHaveBeenCalledWith('/api/constructora/leads/export/', {}, 'prospectos.csv'));

    fireEvent.click(screen.getByRole('button', { name: 'Residencial Gabriel III' }));
    fireEvent.click(screen.getByRole('tab', { name: /Convertidos/ }));
    await waitFor(() => expect(constructoraAPI.listLeads).toHaveBeenCalledWith(expect.objectContaining({ project: 'p1', status: 'convertido' })));
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    await waitFor(() =>
      expect(downloadFile).toHaveBeenLastCalledWith('/api/constructora/leads/export/', { project: 'p1', status: 'convertido' }, 'prospectos.csv'),
    );
  });

  it('se deshabilita mientras descarga y un 400 demasiadas_filas se muestra', async () => {
    let reject: (e: Error) => void = () => {};
    vi.mocked(downloadFile).mockReturnValue(new Promise((_, r) => { reject = r; }));
    mockLeads([lead()]);
    show();
    await screen.findByText('Miguel Ángel Rosario');
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    const busy = await screen.findByRole('button', { name: 'Exportando…' });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(downloadFile).toHaveBeenCalledTimes(1);
    reject(new Error('Hay más de 5,000 filas: filtra para exportar.'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Hay más de 5,000 filas: filtra para exportar.'));
    expect(await screen.findByRole('button', { name: 'Exportar' })).toBeEnabled();
  });

  it('en «Abiertos» el CSV pide los dos estados (nuevo,contactado) y no hay texto aclaratorio', async () => {
    vi.mocked(downloadFile).mockResolvedValue(undefined);
    mockLeads([lead()]);
    show();
    await screen.findByText('Miguel Ángel Rosario');
    fireEvent.click(screen.getByRole('tab', { name: /Abiertos/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Exportar' }));
    await waitFor(() =>
      expect(downloadFile).toHaveBeenLastCalledWith('/api/constructora/leads/export/', { status: 'nuevo,contactado' }, 'prospectos.csv'),
    );
    expect(screen.getByRole('button', { name: 'Exportar' })).not.toHaveAttribute('title');
  });
});
