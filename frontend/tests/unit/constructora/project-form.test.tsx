import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authValue, renderWithQuery } from './helpers';
import type { Project, ProjectSummary } from '@/types/constructora';

const auth = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: { saveProject: vi.fn(), projectsSummary: vi.fn() },
}));

import { ProjectForm } from '@/components/constructora/ProjectForm';
import { constructoraAPI } from '@/lib/api/constructora';

const base: Project = {
  id: 'p1', name: 'Torre La Palma', code: 'PAL', location: 'Santiago', photo: null,
  currency: 'USD', status: 'en_venta', delivery_date: '2030-06-30',
  default_initial_pct: '25.00', default_reservation: '1000.00', default_signing: '2000.00',
  default_installments: 40, base_price: '156000.00', price_per_floor: '3000.00', min_installment: '400.00',
  publish_price: false, notify_channel: 'email', commission_enabled: true, commission_type: 'porcentaje',
  commission_value: '3.00', commission_earned_on: 'al_firmar', notify_buyer: false, photos: [],
  created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z',
};

function summaryRow(total: number): ProjectSummary[] {
  return [{
    project: 'p1', currency: 'USD', units: { total, disponible: total, bloqueada: 0, vendida: 0 },
    min_available_price: null, sold_amount: null, active_sales: null, receivable: null,
    overdue_amount: null, overdue_count: null,
  }];
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.current = authValue({ permissions: ['constructora.projects.manage'] });
  vi.mocked(constructoraAPI.projectsSummary).mockResolvedValue(summaryRow(0) as never);
});

const show = (project?: Project, onSaved = vi.fn()) => {
  renderWithQuery(<MemoryRouter><ProjectForm project={project} onSaved={onSaved} /></MemoryRouter>);
  return onSaved;
};

describe('ProjectForm', () => {
  it('envía FormData sin los campos de configuración y llama onSaved', async () => {
    vi.mocked(constructoraAPI.saveProject).mockResolvedValue({ ...base, id: 'new' } as never);
    const onSaved = show();
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Torre Nueva' } });
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'tn' } });
    fireEvent.change(screen.getByLabelText('Ubicación'), { target: { value: 'Santiago' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));

    await waitFor(() => expect(constructoraAPI.saveProject).toHaveBeenCalledTimes(1));
    const [id, body] = vi.mocked(constructoraAPI.saveProject).mock.calls[0];
    expect(id).toBeNull();
    expect(body).toBeInstanceOf(FormData);
    const fd = body as FormData;
    expect(fd.get('name')).toBe('Torre Nueva');
    expect(fd.get('code')).toBe('TN');
    expect(fd.get('currency')).toBe('USD');
    expect(fd.get('default_initial_pct')).toBe('25');
    expect(fd.get('default_installments')).toBe('40');
    expect(fd.has('photo')).toBe(false);
    for (const key of ['publish_price', 'notify_channel', 'notify_buyer', 'commission_enabled',
      'commission_type', 'commission_value', 'commission_earned_on']) {
      expect(fd.has(key)).toBe(false);
    }
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 'new' })));
  });

  it('edita con PATCH al id y no toca la configuración del proyecto', async () => {
    vi.mocked(constructoraAPI.saveProject).mockResolvedValue(base as never);
    show(base);
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Torre La Palma II' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(constructoraAPI.saveProject).toHaveBeenCalled());
    const [id, body] = vi.mocked(constructoraAPI.saveProject).mock.calls[0];
    expect(id).toBe('p1');
    const fd = body as FormData;
    expect(fd.get('name')).toBe('Torre La Palma II');
    expect(fd.get('base_price')).toBe('156000.00');
    expect(fd.has('publish_price')).toBe(false);
    expect(fd.has('commission_enabled')).toBe(false);
    expect(fd.has('notify_buyer')).toBe(false);
  });

  it('un 400 con code sale bajo el campo Código', async () => {
    vi.mocked(constructoraAPI.saveProject).mockRejectedValue({
      response: { status: 400, data: { code: ['Ya existe un proyecto con ese código.'] } },
    });
    show();
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'PAL' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    const msg = await screen.findByText('Ya existe un proyecto con ese código.');
    expect(msg.id).toBe('project-code-error');
    expect(screen.getByLabelText('Código')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Código')).toHaveAttribute('aria-describedby', expect.stringContaining('project-code-error'));
  });

  it('deshabilita el botón mientras guarda', async () => {
    let resolve: (v: unknown) => void = () => {};
    vi.mocked(constructoraAPI.saveProject).mockReturnValue(new Promise((r) => { resolve = r; }) as never);
    show();
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'X1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Guardando/ })).toBeDisabled());
    resolve(base);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Crear proyecto' })).toBeEnabled());
  });

  it('la moneda queda bloqueada si el proyecto tiene unidades', async () => {
    vi.mocked(constructoraAPI.projectsSummary).mockResolvedValue(summaryRow(12) as never);
    show(base);
    await waitFor(() => expect(screen.getByLabelText('Moneda')).toBeDisabled());
    expect(screen.getByText(/ya tiene unidades/)).toBeInTheDocument();
  });

  it('la moneda se puede cambiar si no hay unidades', async () => {
    show(base);
    await waitFor(() => expect(constructoraAPI.projectsSummary).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText('Moneda')).toBeEnabled());
  });

  it('un proyecto nuevo nace planificado; «Guardar como borrador» fuerza planificado aunque se haya elegido otro estado', async () => {
    vi.mocked(constructoraAPI.saveProject).mockResolvedValue({ ...base, id: 'new' } as never);
    show();
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Torre Nueva' } });
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'tn' } });
    expect(screen.getByLabelText('Estado')).toHaveValue('planificado');
    expect(screen.queryByText(/API pública desde que se crea/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    await waitFor(() => expect(constructoraAPI.saveProject).toHaveBeenCalledTimes(1));
    expect((vi.mocked(constructoraAPI.saveProject).mock.calls[0][1] as FormData).get('status')).toBe('planificado');

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'en_venta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar como borrador' }));
    await waitFor(() => expect(constructoraAPI.saveProject).toHaveBeenCalledTimes(2));
    expect((vi.mocked(constructoraAPI.saveProject).mock.calls[1][1] as FormData).get('status')).toBe('planificado');
  });

  it('elegir «En venta» en un proyecto nuevo avisa que se publica desde que se crea y «Crear proyecto» manda en_venta', async () => {
    vi.mocked(constructoraAPI.saveProject).mockResolvedValue({ ...base, id: 'new' } as never);
    show();
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Torre Nueva' } });
    fireEvent.change(screen.getByLabelText('Código'), { target: { value: 'tn' } });
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'en_venta' } });
    expect(screen.getByText('En venta: el proyecto aparece en la página de disponibilidad y en la API pública desde que se crea.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crear proyecto' }));
    await waitFor(() => expect(constructoraAPI.saveProject).toHaveBeenCalled());
    expect((vi.mocked(constructoraAPI.saveProject).mock.calls[0][1] as FormData).get('status')).toBe('en_venta');
  });

  it('el borrador exige nombre y código, y editar no ofrece «Guardar como borrador»', async () => {
    const first = show();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar como borrador' }));
    expect(await screen.findByText('Indica el nombre del proyecto.')).toBeInTheDocument();
    expect(constructoraAPI.saveProject).not.toHaveBeenCalled();
    void first;
  });
});

describe('ProjectForm — edición', () => {
  it('editar no ofrece «Guardar como borrador» ni el aviso de publicación', () => {
    show(base);
    expect(screen.queryByText(/API pública desde que se crea/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar como borrador' })).not.toBeInTheDocument();
  });
});
