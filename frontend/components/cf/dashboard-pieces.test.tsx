import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { KpiStrip } from '@/components/cf/KpiStrip';
import { AlertList } from '@/components/cf/AlertList';
import { PeriodTabs } from '@/components/cf/PeriodTabs';
import { BarChart } from '@/components/cf/charts/BarChart';
import { HBars } from '@/components/cf/charts/HBars';
import { formatMoney } from '@/lib/utils/currency';
import { apiClient } from '@/lib/api/client';
import { dashboardAPI } from '@/lib/api/loans';

vi.mock('@/lib/api/client', () => ({ apiClient: { get: vi.fn().mockResolvedValue({}) } }));

const conRouter = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);
const dinero = (v: number) => formatMoney(v, 'RD$ ');

describe('KpiStrip (dashboard)', () => {
  it('«¿Cómo se calcula?» abre y cierra', async () => {
    const user = userEvent.setup();
    render(
      <KpiStrip
        items={[{ label: 'PAR30', value: '2.3', how: <>Saldo con más de 30 días ÷ cartera bruta.</> }]}
      />,
    );
    const summary = screen.getByText('¿Cómo se calcula?');
    const details = summary.closest('details') as HTMLDetailsElement;
    expect(details).toHaveClass('db-how');
    expect(details.open).toBe(false);
    await user.click(summary);
    expect(details.open).toBe(true);
    expect(screen.getByText('Saldo con más de 30 días ÷ cartera bruta.')).toBeVisible();
    await user.click(summary);
    expect(details.open).toBe(false);
  });

  it('delta `bad` lleva clase de tono y texto', () => {
    render(<KpiStrip items={[{ label: 'Eficiencia', value: '93.8', delta: { text: '−1.8 pts', tone: 'bad' } }]} />);
    const delta = screen.getByText('−1.8 pts');
    expect(delta).toHaveClass('db-kpi__bad');
  });

  it('KPI vacío muestra título, texto y enlace (sin número)', () => {
    const { container } = conRouter(
      <KpiStrip
        items={[
          {
            label: 'Meta de cobro',
            chip: 'Por decidir',
            empty: {
              title: 'Define tu meta de cobro mensual',
              text: 'Con una meta verás el avance del mes.',
              action: { label: 'Definir meta', href: '/settings/loans' },
            },
          },
        ]}
      />,
    );
    expect(screen.getByText('Define tu meta de cobro mensual')).toHaveClass('db-empty__t');
    expect(screen.getByText('Con una meta verás el avance del mes.')).toHaveClass('db-empty__d');
    expect(screen.getByRole('link', { name: 'Definir meta' })).toHaveAttribute('href', '/settings/loans');
    expect(screen.getByText('Por decidir')).toHaveClass('db-chip');
    expect(container.querySelector('.cf-kpi__number')).toBeNull();
  });

  it('los usos actuales no cambian', () => {
    const { container } = render(<KpiStrip items={[{ label: 'Mora', value: '18', hint: 'préstamos', tone: 'overdue' }]} />);
    expect(screen.getByText('18')).toHaveClass('cf-kpi__number', 'cf-kpi__number--overdue');
    expect(container.querySelector('.db-how, .db-empty')).toBeNull();
    expect(container.querySelector('.cf-kpi-strip')?.className).toBe('cf-kpi-strip');
  });
});

describe('BarChart', () => {
  const series = [
    { key: 'programado', label: 'Programado', tone: 'sage' as const },
    { key: 'cobrado', label: 'Cobrado', tone: 'forest' as const },
  ];
  const data = [
    { mes: '2026-10', programado: '1000.00', cobrado: '900.00', parcial: false },
    { mes: '2026-11', programado: '3000.00', cobrado: '2500.00', parcial: false },
    { mes: '2026-12', programado: '2000.00', cobrado: '500.00', parcial: true },
  ];

  it('con 3 meses pinta 6 barras y la tabla de datos tiene 3 filas ordenables', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <BarChart
        series={series}
        data={data}
        xKey="mes"
        xHeader="Mes"
        ariaLabel="Cuotas programadas contra cobradas por mes"
        format={dinero}
        partialKey="parcial"
      />,
    );
    expect(screen.getByRole('img', { name: 'Cuotas programadas contra cobradas por mes' })).toBeInTheDocument();
    expect(container.querySelectorAll('rect.db-bar')).toHaveLength(6);
    expect(container.querySelectorAll('rect.db-bar--sage')).toHaveLength(3);
    expect(container.querySelectorAll('rect.db-bar--forest')).toHaveLength(3);
    // Tooltip por grupo con <title>, montos con el formateador del proyecto.
    const titles = Array.from(container.querySelectorAll('svg title')).map((t) => t.textContent);
    expect(titles[1]).toContain('Programado RD$ 3,000.00');
    expect(titles[1]).toContain('Cobrado RD$ 2,500.00');
    expect(titles[2]).toContain('parcial');

    const details = screen.getByText('Ver los datos del gráfico').closest('details') as HTMLDetailsElement;
    await user.click(screen.getByText('Ver los datos del gráfico'));
    expect(details.open).toBe(true);
    const table = within(details).getByRole('table');
    const filas = () => within(table).getAllByRole('row').slice(1);
    expect(filas()).toHaveLength(3);

    await user.click(within(table).getByRole('button', { name: /Cobrado/ }));
    expect(filas()[0]).toHaveTextContent('RD$ 500.00');
    await user.click(within(table).getByRole('button', { name: /Cobrado/ }));
    expect(filas()[0]).toHaveTextContent('RD$ 2,500.00');
  });

  it('apilado: una columna por grupo con las series una sobre otra', () => {
    const { container } = render(<BarChart series={series} data={data} xKey="mes" ariaLabel="Apilado" stacked />);
    const bars = Array.from(container.querySelectorAll('rect.db-bar'));
    expect(bars).toHaveLength(6);
    // Las dos barras del primer grupo comparten x.
    expect(bars[0].getAttribute('x')).toBe(bars[1].getAttribute('x'));
  });

  it('serie vacía o en cero muestra «Sin datos para este periodo»', () => {
    const { container, rerender } = render(<BarChart series={series} data={[]} xKey="mes" ariaLabel="Vacío" />);
    expect(screen.getByText('Sin datos para este periodo')).toBeInTheDocument();
    expect(container.querySelector('rect.db-bar')).toBeNull();
    rerender(
      <BarChart
        series={series}
        data={[{ mes: '2026-12', programado: '0.00', cobrado: 0 }]}
        xKey="mes"
        ariaLabel="Ceros"
      />,
    );
    expect(screen.getByText('Sin datos para este periodo')).toBeInTheDocument();
    expect(screen.queryByText('Ver los datos del gráfico')).toBeNull();
  });
});

describe('HBars', () => {
  it('pinta una fila por tramo con su barra proporcional', () => {
    const { container } = render(
      <HBars
        ariaLabel="Mora por tramo"
        rows={[
          { label: '1–30 días', sub: '31 cuotas · 46.0 %', value: 'RD$ 98,300.00', pct: '46.0' },
          { label: '31–60 días', sub: '11 cuotas · 23.0 %', value: 'RD$ 62,150.00', pct: 23 },
        ]}
      />,
    );
    expect(screen.getByRole('list', { name: 'Mora por tramo' })).toBeInTheDocument();
    expect(screen.getByText('RD$ 98,300.00')).toBeInTheDocument();
    expect(screen.getByText('31 cuotas · 46.0 %')).toBeInTheDocument();
    const barras = container.querySelectorAll<HTMLElement>('.db-hbar__track > span');
    expect(barras[0].style.width).toBe('100%');
    expect(barras[1].style.width).toBe('50%');
  });

  it('sin valores muestra «Sin datos para este periodo»', () => {
    render(<HBars ariaLabel="Vacío" rows={[{ label: '1–30', value: 'RD$ 0.00', pct: null }]} />);
    expect(screen.getByText('Sin datos para este periodo')).toBeInTheDocument();
  });
});

describe('AlertList', () => {
  it('muestra la severidad como texto con icono, no sólo color', () => {
    const { container } = conRouter(
      <AlertList
        items={[
          {
            severity: 'urgente',
            title: '3 solicitudes por aprobar',
            href: '/loans?status=pending',
            text: 'La más antigua espera 2 días.',
            actions: [{ label: 'Revisar solicitudes', href: '/loans?status=pending' }],
          },
          { severity: 'seguimiento', title: '2 promesas rotas ayer', text: 'Llama hoy.' },
        ]}
      />,
    );
    const urgente = screen.getByText('Urgente');
    expect(urgente).toHaveClass('db-sev', 'db-sev--urg');
    expect(urgente.querySelector('svg')).not.toBeNull();
    expect(screen.getByText('Seguimiento')).toHaveClass('db-sev--rev');
    expect(screen.getByRole('link', { name: '3 solicitudes por aprobar' })).toHaveAttribute('href', '/loans?status=pending');
    expect(screen.getByRole('link', { name: 'Revisar solicitudes' })).toHaveClass('cf-btn');
    expect(container.querySelectorAll('li.db-att__item')).toHaveLength(2);
  });
});

describe('PeriodTabs', () => {
  const options = [
    { value: 'today', label: 'Hoy' },
    { value: 'month', label: 'Mes' },
    { value: 'quarter', label: 'Trimestre' },
  ];

  function Controlado({ onChange }: { onChange: (v: string) => void }) {
    const [v, setV] = useState('month');
    return (
      <PeriodTabs
        options={options}
        value={v}
        onChange={(n) => {
          setV(n);
          onChange(n);
        }}
      />
    );
  }

  it('manda el valor con las flechas del teclado', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlado onChange={onChange} />);
    expect(screen.getByRole('tablist', { name: 'Periodo' })).toHaveClass('db-seg');
    screen.getByRole('tab', { name: 'Mes' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith('quarter');
    expect(screen.getByRole('tab', { name: 'Trimestre' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Trimestre' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith('today');
    await user.keyboard('{ArrowLeft}');
    expect(onChange).toHaveBeenLastCalledWith('quarter');
  });
});

describe('dashboardAPI', () => {
  it('pide cada dashboard con su periodo', async () => {
    await dashboardAPI.getManager('quarter');
    expect(apiClient.get).toHaveBeenLastCalledWith('/api/loans/dashboard/manager/?period=quarter');
    await dashboardAPI.getCollections('week');
    expect(apiClient.get).toHaveBeenLastCalledWith('/api/loans/dashboard/collections/?period=week');
  });
});
