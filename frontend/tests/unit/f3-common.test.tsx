import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { apiFieldErrors } from '@/lib/api/errors';
import { cleanPayload } from '@/lib/forms/clean-payload';
import { PageHeader } from '@/components/cf/PageHeader';
import { Stepper } from '@/components/cf/Stepper';
import { KpiStrip } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';

const axiosErr = (data: unknown, status = 400) => ({ isAxiosError: true, response: { status, data } });

describe('apiFieldErrors', () => {
  const labels = { employment_start_date: 'Fecha de ingreso al empleo' };

  it('mapea {campo:[msg]} con etiqueta en español', () => {
    const r = apiFieldErrors(axiosErr({ employment_start_date: ['Fecha inválida.'] }), labels);
    expect(r.fields.employment_start_date).toBe('Fecha inválida.');
    expect(r.summary?.startsWith('Fecha de ingreso al empleo:')).toBe(true);
  });

  it('acepta {campo: msg} y usa "Dato" sin etiqueta, nunca la llave cruda', () => {
    const r = apiFieldErrors(axiosErr({ raro_campo: 'Mal.' }), labels);
    expect(r.fields.raro_campo).toBe('Mal.');
    expect(r.summary).toContain('Dato:');
    expect(r.summary).not.toContain('raro_campo');
  });

  it('maneja detail y non_field_errors', () => {
    expect(apiFieldErrors(axiosErr({ detail: 'No permitido.' }, 403), {}).summary).toBe('No permitido.');
    expect(apiFieldErrors(axiosErr({ non_field_errors: ['Choque.'] }), {}).summary).toBe('Choque.');
  });

  it('un code con array es error de campo, no código', () => {
    const r = apiFieldErrors(axiosErr({ code: ['Ya existe'] }), { code: 'Código' });
    expect(r.code).toBeUndefined();
    expect(r.fields.code).toBe('Ya existe');
  });

  it('devuelve el code personalizado', () => {
    const r = apiFieldErrors(
      axiosErr({ contract_template: ['Falta plantilla.'], code: 'sin_plantilla' }),
      { contract_template: 'Plantilla de contrato' }
    );
    expect(r.code).toBe('sin_plantilla');
    expect(r.fields.contract_template).toBe('Falta plantilla.');
    expect(r.fields.code).toBeUndefined();
  });

  it('sin respuesta de red', () => {
    const r = apiFieldErrors({ isAxiosError: true, message: 'Network Error' }, {});
    expect(r.summary).toBe('No se pudo conectar con el servidor.');
    expect(r.fields).toEqual({});
  });
});

describe('cleanPayload', () => {
  it('quita vacíos, espacios y undefined; conserva 0 y false', () => {
    expect(cleanPayload({ a: '', b: ' ', c: 0, d: false, e: 'x', f: undefined })).toEqual({ c: 0, d: false, e: 'x' });
  });
});

describe('PageHeader', () => {
  it('renderiza eyebrow, título, subtítulo y acciones', () => {
    render(<PageHeader eyebrow="Cartera" title="Clientes" subtitle="Sub" actions={<button>Nuevo</button>} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Clientes' })).toBeInTheDocument();
    expect(screen.getByText('Cartera')).toBeInTheDocument();
    expect(screen.getByText('Sub')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nuevo' })).toBeInTheDocument();
  });
});

describe('Stepper', () => {
  it('marca el actual, permite volver y no saltar adelante', async () => {
    const onStep = vi.fn();
    render(<Stepper steps={['Cliente', 'Préstamo', 'Términos']} current={1} onStep={onStep} />);
    expect(screen.getByText('Préstamo').closest('[aria-current]')).toHaveAttribute('aria-current', 'step');
    await userEvent.click(screen.getByRole('button', { name: /Cliente/ }));
    expect(onStep).toHaveBeenCalledWith(0);
    expect(screen.queryByRole('button', { name: /Términos/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Préstamo/ })).toBeNull();
    await userEvent.click(screen.getByText('Términos'));
    expect(onStep).toHaveBeenCalledTimes(1);
  });
});

describe('KpiStrip', () => {
  it('fija columnas con variable CSS, no con gridTemplateColumns inline', () => {
    const { container } = render(<KpiStrip items={[{ label: 'A', value: 1 }, { label: 'B', value: 2 }, { label: 'C', value: 3 }]} />);
    const strip = container.querySelector('.cf-kpi-strip') as HTMLElement;
    expect(strip.style.getPropertyValue('--cf-kpi-cols')).toBe('3');
    expect(strip.style.gridTemplateColumns).toBe('');
  });

  it('muestra etiqueta, valor mono y tono vencido', () => {
    render(<KpiStrip items={[{ label: 'Mora', value: '18', hint: 'préstamos', tone: 'overdue' }]} />);
    expect(screen.getByText('Mora')).toBeInTheDocument();
    expect(screen.getByText('18')).toHaveClass('cf-kpi__number', 'cf-kpi__number--overdue');
    expect(screen.getByText('préstamos')).toBeInTheDocument();
  });
});

describe('StatusTabs', () => {
  it('usa roles de tab y notifica el cambio', async () => {
    const onChange = vi.fn();
    render(<StatusTabs tabs={[{ id: 'all', label: 'Todos', count: 4 }, { id: 'act', label: 'Activos', count: 2 }]} value="all" onChange={onChange} />);
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Todos/ })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('tab', { name: /Activos/ }));
    expect(onChange).toHaveBeenCalledWith('act');
  });
});
