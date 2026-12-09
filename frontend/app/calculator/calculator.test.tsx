import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calculateLoan = vi.fn();
const downloadSimulationPdf = vi.fn();
vi.mock('@/lib/api/loans', () => ({
  loansAPI: {
    calculateLoan: (...a: unknown[]) => calculateLoan(...a),
    downloadSimulationPdf: (...a: unknown[]) => downloadSimulationPdf(...a),
  },
}));

const getSettings = vi.fn();
vi.mock('@/lib/api/tenants', () => ({
  tenantsAPI: { getSettings: (...a: unknown[]) => getSettings(...a) },
}));

vi.mock('@/lib/contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { id: 7, first_name: 'Ramón' }, tenant: { id: 3 } }),
}));

const permisos = vi.hoisted(() => ({ negar: new Set<string>() }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => !permisos.negar.has(code) }));

import CalculatorPage from '@/app/calculator/page';
import { emptyDraft, todayISO } from '@/app/loans/new/schema';

type Args = {
  principal_amount: string;
  interest_rate: string;
  term: number;
  payment_frequency: string;
  amortization_method: string;
  legal_fees: string;
  legal_fees_condition: string;
  start_date: string;
};

/** Cuotas de prueba: la primera y la última fijas, las del medio iguales a la primera. */
function cronograma(n: number, primera: number, ultima: number) {
  return Array.from({ length: n }, (_, i) => {
    const pago = i === n - 1 ? ultima : primera;
    return {
      installment_number: i + 1,
      due_date: `2027-${String((i % 12) + 1).padStart(2, '0')}-05`,
      payment: pago.toFixed(2),
      principal: (pago * 0.8).toFixed(2),
      interest: (pago * 0.2).toFixed(2),
      balance: Math.max(0, 100000 - (i + 1) * 8333.33).toFixed(2),
    };
  });
}

const RESULTADOS: Record<string, { first: number; last: number; interest: number }> = {
  saldo_insoluto: { first: 11833.33, last: 8625.04, interest: 22750 },
  french: { first: 10348.08, last: 10348.08, interest: 24176.96 },
  flat: { first: 11833.33, last: 11833.33, interest: 42000 },
};

function responder(args: Args) {
  const r = RESULTADOS[args.amortization_method];
  const financiado = args.legal_fees_condition === 'financed';
  return Promise.resolve({
    payment_amount: r.first.toFixed(2),
    total_interest: r.interest.toFixed(2),
    total_loan: (100000 + r.interest).toFixed(2),
    total_disbursed: financiado ? '100000.00' : '97000.00',
    schedule: cronograma(args.term, r.first, r.last),
  });
}

function renderPage() {
  const router = createMemoryRouter([{ path: '/calculator', element: <CalculatorPage /> }], {
    initialEntries: ['/calculator'],
  });
  return render(<RouterProvider router={router} />);
}

const kpi = (label: string) => screen.getByText(label, { selector: '.cf-kpi__label' }).closest('.cf-kpi') as HTMLElement;

async function listo() {
  await waitFor(() => expect(within(kpi('Total a pagar')).getByText('122,750.00')).toBeInTheDocument());
}

beforeEach(() => {
  calculateLoan.mockReset();
  calculateLoan.mockImplementation(responder);
  getSettings.mockReset();
  getSettings.mockResolvedValue({ default_currency: 'DOP', allow_multiple_currencies: false, supported_currencies: [] });
  downloadSimulationPdf.mockReset();
  downloadSimulationPdf.mockResolvedValue(undefined);
  permisos.negar.clear();
});

describe('Calculadora', () => {
  it('con los valores por defecto calcula los métodos distintos en paralelo con 12 cuotas y gastos deducidos', async () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Calculadora' })).toBeInTheDocument();
    expect(screen.getByText('Herramienta — simulación, no crea nada')).toBeInTheDocument();
    expect(screen.getByLabelText('Monto del préstamo')).toHaveValue('100,000.00');
    expect(screen.getByLabelText('Fecha de inicio')).toHaveAttribute('type', 'date');
    expect(screen.getByRole('radio', { name: 'Mensual' })).toBeChecked();

    await listo();
    // Saldo insoluto y alemán son el mismo cálculo en el servidor: se piden 3 métodos.
    expect(calculateLoan).toHaveBeenCalledTimes(3);
    const metodos = calculateLoan.mock.calls.map(([a]) => (a as Args).amortization_method).sort();
    expect(metodos).toEqual(['flat', 'french', 'saldo_insoluto']);
    for (const [a] of calculateLoan.mock.calls) {
      expect(a).toMatchObject({
        principal_amount: '100000.00',
        interest_rate: '3.5',
        term: 12,
        payment_frequency: 'monthly',
        legal_fees: '3000.00',
        legal_fees_condition: 'deducted',
        start_date: todayISO(),
      });
    }
  });

  it('los KPI muestran el método elegido (saldo insoluto: la cuota baja)', async () => {
    renderPage();
    await listo();
    const cuota = kpi('Primera cuota');
    expect(within(cuota).getByText('11,833.33')).toBeInTheDocument();
    expect(cuota).toHaveTextContent('baja hasta RD$ 8,625.04');
    expect(kpi('Total interés')).toHaveTextContent('22,750.00');
    expect(kpi('Total interés')).toHaveTextContent('22.8 % del capital');
    expect(kpi('Desembolso neto')).toHaveTextContent('97,000.00');
    expect(kpi('Desembolso neto')).toHaveTextContent('menos RD$ 3,000.00 de gastos');
  });

  it('la tabla de métodos se ordena por interés y tocar «Francés» cambia los KPI y la amortización', async () => {
    renderPage();
    await listo();
    const tabla = screen.getByRole('table', { name: /Mismo préstamo/ });
    const filas = within(tabla).getAllByRole('row').slice(1);
    expect(filas.map((f) => within(f).getAllByRole('cell')[0].textContent)).toEqual(['Saldo insoluto', 'Francés', 'Flat']);
    expect(filas[0]).toHaveAttribute('aria-selected', 'true');
    expect(within(tabla).getByRole('columnheader', { name: /Interés/ })).toHaveAttribute('aria-sort', 'ascending');

    await userEvent.click(within(filas[1]).getByRole('button', { name: 'Francés' }));

    const cuota = kpi('Cuota');
    expect(within(cuota).getByText('10,348.08')).toBeInTheDocument();
    expect(cuota).toHaveTextContent('12 cuotas iguales');
    expect(kpi('Total a pagar')).toHaveTextContent('124,176.96');
    expect(screen.getByLabelText('Método')).toHaveValue('french');
    const nuevas = within(screen.getByRole('table', { name: /Mismo préstamo/ })).getAllByRole('row').slice(1);
    expect(nuevas[1]).toHaveAttribute('aria-selected', 'true');
    expect(nuevas[0]).toHaveAttribute('aria-selected', 'false');

    const amort = screen.getByRole('table', { name: /Tabla de amortización/ });
    const primera = within(amort).getAllByRole('row')[1];
    expect(primera).toHaveTextContent('10,348.08');
    expect(within(amort).getAllByRole('row')).toHaveLength(1 + 12 + 1);
    expect(within(amort).getByText('Totales')).toBeInTheDocument();
    // Ningún cálculo nuevo: los tres métodos ya estaban calculados.
    expect(calculateLoan).toHaveBeenCalledTimes(3);
  });

  it('con gastos financiados el desembolso neto dice «gastos financiados»', async () => {
    renderPage();
    await listo();
    await userEvent.selectOptions(screen.getByLabelText('Gastos'), 'financed');
    await waitFor(() => expect(kpi('Desembolso neto')).toHaveTextContent('100,000.00'));
    expect(kpi('Desembolso neto')).toHaveTextContent('gastos financiados');
    expect(kpi('Total a pagar')).toHaveTextContent('incluye RD$ 3,000.00 de gastos');
    expect(calculateLoan).toHaveBeenLastCalledWith(expect.objectContaining({ legal_fees_condition: 'financed' }));
  });

  it('cambiar la frecuencia vuelve a calcular con esa frecuencia', async () => {
    renderPage();
    await listo();
    calculateLoan.mockClear();
    await userEvent.click(screen.getByRole('radio', { name: 'Quincenal' }));
    await waitFor(() => expect(calculateLoan).toHaveBeenCalledTimes(3));
    expect(calculateLoan).toHaveBeenLastCalledWith(expect.objectContaining({ payment_frequency: 'biweekly', term: 12 }));
  });

  it('monto 0: error junto al campo y ninguna llamada', async () => {
    renderPage();
    await listo();
    calculateLoan.mockClear();
    const monto = screen.getByLabelText('Monto del préstamo');
    await userEvent.clear(monto);
    await userEvent.type(monto, '0');
    expect(await screen.findByText('Escribe un monto mayor que cero.')).toBeInTheDocument();
    expect(monto).toHaveAttribute('aria-invalid', 'true');
    await new Promise((r) => setTimeout(r, 450));
    expect(calculateLoan).not.toHaveBeenCalled();
  });

  it('tasa vacía: «Escribe la tasa mensual.»', async () => {
    renderPage();
    await listo();
    await userEvent.clear(screen.getByLabelText('Tasa mensual'));
    expect(await screen.findByText('Escribe la tasa mensual.')).toBeInTheDocument();
  });

  it('601 cuotas: «Entre 1 y 600 cuotas.» y ninguna llamada', async () => {
    renderPage();
    await listo();
    calculateLoan.mockClear();
    const cuotas = screen.getByLabelText('Cuotas');
    await userEvent.clear(cuotas);
    await userEvent.type(cuotas, '601');
    expect(await screen.findByText('Entre 1 y 600 cuotas.')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 450));
    expect(calculateLoan).not.toHaveBeenCalled();
  });

  async function escribir(etiqueta: string, valor: string) {
    const campo = screen.getByLabelText(etiqueta);
    await userEvent.clear(campo);
    await userEvent.type(campo, valor);
    return campo;
  }

  async function sinLlamadas() {
    await new Promise((r) => setTimeout(r, 450));
    expect(calculateLoan).not.toHaveBeenCalled();
  }

  it.each(['3.12345', '1000', '1500.5'])('tasa %s: «Usa una tasa menor que 1000 con hasta 4 decimales.» y ninguna llamada', async (valor) => {
    renderPage();
    await listo();
    calculateLoan.mockClear();
    const tasa = await escribir('Tasa mensual', valor);
    expect(await screen.findByText('Usa una tasa menor que 1000 con hasta 4 decimales.')).toBeInTheDocument();
    expect(tasa).toHaveAttribute('aria-invalid', 'true');
    await sinLlamadas();
  });

  it('tasa 999.9999 es válida', async () => {
    renderPage();
    await listo();
    calculateLoan.mockClear();
    await escribir('Tasa mensual', '999.9999');
    await waitFor(() => expect(calculateLoan).toHaveBeenLastCalledWith(expect.objectContaining({ interest_rate: '999.9999' })));
    expect(screen.queryByText('Usa una tasa menor que 1000 con hasta 4 decimales.')).not.toBeInTheDocument();
  });

  it('gastos negativos: «Los gastos no pueden ser negativos.» y ninguna llamada', async () => {
    renderPage();
    await listo();
    calculateLoan.mockClear();
    const gastos = await escribir('Gastos legales', '-500');
    expect(await screen.findByText('Los gastos no pueden ser negativos.')).toBeInTheDocument();
    expect(gastos).toHaveAttribute('aria-invalid', 'true');
    await sinLlamadas();
  });

  it('gastos deducidos iguales o mayores que el monto: error y ninguna llamada', async () => {
    renderPage();
    await listo();
    calculateLoan.mockClear();
    const gastos = await escribir('Gastos legales', '100000');
    expect(
      await screen.findByText('Los gastos deducidos no pueden ser iguales o mayores que el monto.'),
    ).toBeInTheDocument();
    expect(gastos).toHaveAttribute('aria-invalid', 'true');
    await sinLlamadas();
  });

  it('los mismos gastos financiados sí se calculan', async () => {
    renderPage();
    await listo();
    await userEvent.selectOptions(screen.getByLabelText('Gastos'), 'financed');
    calculateLoan.mockClear();
    await escribir('Gastos legales', '100000');
    await waitFor(() => expect(calculateLoan).toHaveBeenCalled());
    expect(screen.queryByText('Los gastos deducidos no pueden ser iguales o mayores que el monto.')).not.toBeInTheDocument();
  });

  it('si falla el cálculo ofrece reintentar', async () => {
    calculateLoan.mockImplementation(() => Promise.reject(new Error('boom')));
    renderPage();
    const reintentar = await screen.findByRole('button', { name: 'Reintentar' });
    calculateLoan.mockImplementation(responder);
    await userEvent.click(reintentar);
    await listo();
  });

  it('sin el permiso de calculadora no calcula', async () => {
    permisos.negar.add('loans.calculator');
    renderPage();
    expect(screen.getByText(/No tienes permiso para usar la calculadora/)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 450));
    expect(calculateLoan).not.toHaveBeenCalled();
  });

  describe('acciones', () => {
    it('«Crear préstamo con estos términos» lleva los parámetros exactos que lee el préstamo nuevo', async () => {
      renderPage();
      await listo();
      const crear = screen.getByRole('link', { name: 'Crear préstamo con estos términos' });
      expect(crear).toHaveAttribute(
        'href',
        `/loans/new?principal=100000.00&rate=3.5&term=12&frequency=monthly&method=saldo_insoluto&start_date=${todayISO()}`,
      );

      await userEvent.click(screen.getByRole('radio', { name: 'Quincenal' }));
      await userEvent.selectOptions(screen.getByLabelText('Método'), 'french');
      await waitFor(() => expect(within(kpi('Cuota')).getByText('10,348.08')).toBeInTheDocument());
      expect(screen.getByRole('link', { name: 'Crear préstamo con estos términos' })).toHaveAttribute(
        'href',
        `/loans/new?principal=100000.00&rate=3.5&term=12&frequency=biweekly&method=french&start_date=${todayISO()}`,
      );
    });

    it('los gastos legales no viajan al préstamo nuevo: el borrador no tiene esos campos', async () => {
      expect(Object.keys(emptyDraft())).not.toContain('legal_fees');
      expect(Object.keys(emptyDraft())).not.toContain('legal_fees_condition');
      renderPage();
      await listo();
      const href = screen.getByRole('link', { name: 'Crear préstamo con estos términos' }).getAttribute('href')!;
      expect(href).not.toContain('legal_fees');
    });

    it('sin loans.create no aparece «Crear préstamo con estos términos»', async () => {
      permisos.negar.add('loans.create');
      renderPage();
      await listo();
      expect(screen.queryByText('Crear préstamo con estos términos')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeEnabled();
    });

    it('«Enviar por WhatsApp» abre wa.me con el texto codificado', async () => {
      const abrir = vi.spyOn(window, 'open').mockImplementation(() => null);
      renderPage();
      await listo();
      await userEvent.click(screen.getByRole('button', { name: 'Enviar por WhatsApp' }));

      const texto = [
        'Simulación de préstamo',
        'Monto: RD$ 100,000.00',
        'Tasa: 3.5 % mensual',
        'Cuotas: 12 mensuales',
        'Método: Saldo insoluto',
        'Primera cuota: RD$ 11,833.33 (baja hasta RD$ 8,625.04)',
        'Total a pagar: RD$ 122,750.00',
        '',
        'Simulación: no es una oferta ni un contrato.',
      ].join('\n');
      expect(abrir).toHaveBeenCalledWith(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener,noreferrer');
      abrir.mockRestore();
    });

    it('con un método de cuota fija el WhatsApp dice «Cuota»', async () => {
      const abrir = vi.spyOn(window, 'open').mockImplementation(() => null);
      renderPage();
      await listo();
      await userEvent.selectOptions(screen.getByLabelText('Método'), 'flat');
      await userEvent.click(screen.getByRole('button', { name: 'Enviar por WhatsApp' }));
      const url = abrir.mock.calls[0][0] as string;
      const texto = decodeURIComponent(url.replace('https://wa.me/?text=', ''));
      expect(texto).toContain('Método: Flat\nCuota: RD$ 11,833.33\nTotal a pagar: RD$ 142,000.00');
      abrir.mockRestore();
    });

    it('«Descargar PDF» pide la simulación del método elegido con su nombre de archivo', async () => {
      renderPage();
      await listo();
      await userEvent.click(screen.getByRole('button', { name: 'Descargar PDF' }));
      expect(downloadSimulationPdf).toHaveBeenCalledWith(
        {
          principal_amount: '100000.00',
          interest_rate: '3.5',
          term: 12,
          payment_frequency: 'monthly',
          amortization_method: 'saldo_insoluto',
          legal_fees: '3000.00',
          legal_fees_condition: 'deducted',
          start_date: todayISO(),
        },
        `simulacion-100000.00-${todayISO()}.pdf`,
      );
    });

    it('con datos inválidos las acciones quedan deshabilitadas', async () => {
      renderPage();
      await listo();
      await userEvent.clear(screen.getByLabelText('Tasa mensual'));
      expect(screen.getByRole('button', { name: 'Descargar PDF' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Enviar por WhatsApp' })).toBeDisabled();
      expect(screen.queryByRole('link', { name: 'Crear préstamo con estos términos' })).not.toBeInTheDocument();
    });
  });

  describe('moneda', () => {
    it('con una sola moneda admitida no hay selector y todo dice RD$', async () => {
      renderPage();
      await listo();
      expect(screen.queryByLabelText('Moneda')).not.toBeInTheDocument();
      for (const [a] of calculateLoan.mock.calls) expect(a).not.toHaveProperty('currency');
    });

    it('con DOP y USD ofrece el selector; al elegir USD prefijos, resultados y petición usan US$', async () => {
      getSettings.mockResolvedValue({
        default_currency: 'DOP',
        allow_multiple_currencies: true,
        supported_currencies: ['USD'],
      });
      renderPage();
      const selector = await screen.findByLabelText('Moneda');
      expect(within(selector).getAllByRole('option').map((o) => o.textContent)).toEqual(['RD$ · DOP', 'US$ · USD']);
      await listo();

      calculateLoan.mockClear();
      await userEvent.selectOptions(selector, 'USD');

      await waitFor(() => expect(calculateLoan).toHaveBeenCalledTimes(3));
      for (const [a] of calculateLoan.mock.calls) expect(a).toMatchObject({ currency: 'USD' });
      await waitFor(() => expect(kpi('Primera cuota')).toHaveTextContent('baja hasta US$ 8,625.04'));
      expect(kpi('Desembolso neto')).toHaveTextContent('menos US$ 3,000.00 de gastos');
      expect(screen.getByLabelText('Monto del préstamo').closest('.cf-input-group')).toHaveTextContent('US$');
      expect(screen.getByRole('columnheader', { name: /Cuota US\$/ })).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Resultado' })).not.toHaveTextContent('RD$');
    });

    it('el PDF lleva la moneda elegida', async () => {
      getSettings.mockResolvedValue({
        default_currency: 'DOP',
        allow_multiple_currencies: true,
        supported_currencies: ['USD'],
      });
      renderPage();
      await userEvent.selectOptions(await screen.findByLabelText('Moneda'), 'USD');
      await listo();
      await userEvent.click(screen.getByRole('button', { name: /Descargar PDF/ }));
      expect(downloadSimulationPdf.mock.calls[0][0]).toMatchObject({ currency: 'USD' });
    });

    it('«Crear préstamo con estos términos» lleva la moneda elegida si no es la por defecto', async () => {
      getSettings.mockResolvedValue({
        default_currency: 'DOP',
        allow_multiple_currencies: true,
        supported_currencies: ['USD'],
      });
      renderPage();
      const selector = await screen.findByLabelText('Moneda');
      await listo();
      const enlace = () => screen.getByRole('link', { name: 'Crear préstamo con estos términos' }).getAttribute('href')!;
      expect(new URLSearchParams(enlace().split('?')[1]).has('currency')).toBe(false);
      await userEvent.selectOptions(selector, 'USD');
      await waitFor(() => expect(new URLSearchParams(enlace().split('?')[1]).get('currency')).toBe('USD'));
    });

    it('si la moneda por defecto es USD, todo dice US$ sin elegir nada', async () => {
      getSettings.mockResolvedValue({ default_currency: 'USD', allow_multiple_currencies: false, supported_currencies: [] });
      renderPage();
      await waitFor(() => expect(screen.getByLabelText('Monto del préstamo').closest('.cf-input-group')).toHaveTextContent('US$'));
    });
  });
});
