import { createElement, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSettings = vi.hoisted(() => vi.fn());
const updateSettings = vi.hoisted(() => vi.fn());
const puede = vi.hoisted(() => ({ editar: true }));
vi.mock('@/lib/api/tenants', () => ({ tenantsAPI: { getSettings, updateSettings } }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (code: string) => code !== 'settings.edit' || puede.editar }));
vi.mock('@/lib/contexts/AuthContext', () => ({ useAuth: () => ({ refreshTenant: vi.fn().mockResolvedValue(undefined) }) }));

import { ETIQUETAS, iguales, useBorradorPolitica } from './useBorradorPolitica';

let qc: QueryClient;
function montar() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
  return renderHook(() => useBorradorPolitica(), { wrapper });
}

async function cargado(datos: Record<string, unknown>) {
  getSettings.mockResolvedValue(datos);
  const r = montar();
  await waitFor(() => expect(r.result.current.borrador).not.toBeNull());
  return r;
}

beforeEach(() => {
  vi.clearAllMocks();
  puede.editar = true;
  updateSettings.mockResolvedValue({});
});

describe('iguales', () => {
  it('compara números como decimales y vacío como null', () => {
    expect(iguales('2.5', '2.50')).toBe(true);
    expect(iguales(2.5, '2.50')).toBe(true);
    expect(iguales('', null)).toBe(true);
    expect(iguales('0', null)).toBe(false);
    expect(iguales('3', '4')).toBe(false);
    expect(iguales('monthly', 'monthly')).toBe(true);
    expect(iguales(true, false)).toBe(false);
  });
});

describe('ETIQUETAS', () => {
  it('van en minúscula', () => {
    expect(ETIQUETAS.default_interest_rate).toBe('tasa por defecto');
    expect(ETIQUETAS.max_interest_rate).toBe('tasa máxima');
    expect(ETIQUETAS.grace_period_days).toBe('días de gracia');
    expect(ETIQUETAS.late_fee_fixed_amount).toBe('monto de mora');
    for (const e of Object.values(ETIQUETAS)) expect(e).toBe(e.toLowerCase());
  });
});

describe('useBorradorPolitica', () => {
  it('no cuenta como cambio el mismo valor con otro formato', async () => {
    const { result } = await cargado({ default_interest_rate: '2.50' });
    act(() => result.current.set('default_interest_rate', '2.5'));
    expect(result.current.cambios).toEqual([]);
  });

  it('vaciar un tope es un cambio a null y guarda null', async () => {
    const { result } = await cargado({ default_interest_rate: '5.00', max_interest_rate: '8.00' });
    act(() => result.current.set('max_interest_rate', ''));
    expect(result.current.cambios).toEqual([{ campo: 'max_interest_rate', etiqueta: 'tasa máxima' }]);
    expect(result.current.antes('max_interest_rate')).toBe('8.00');
    await act(() => result.current.guardar());
    expect(updateSettings).toHaveBeenCalledWith({ max_interest_rate: null });
  });

  it('descartar vuelve a lo cargado', async () => {
    const { result } = await cargado({ grace_period_days: 5 });
    act(() => result.current.set('grace_period_days', '3'));
    expect(result.current.cambios).toHaveLength(1);
    act(() => result.current.descartar());
    expect(result.current.cambios).toEqual([]);
    expect(result.current.borrador?.grace_period_days).toBe('5');
  });

  it('guardar manda sólo lo cambiado e invalida el resumen del índice', async () => {
    const { result } = await cargado({ default_interest_rate: '5.00', max_interest_rate: '8.00', grace_period_days: 5, late_fee_type: 'fixed' });
    const invalidar = vi.spyOn(qc, 'invalidateQueries');
    act(() => {
      result.current.set('max_interest_rate', '4.5');
      result.current.set('grace_period_days', '3');
    });
    await act(() => result.current.guardar());
    expect(updateSettings).toHaveBeenCalledWith({ max_interest_rate: 4.5, grace_period_days: 3 });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['settings-summary'] });
    await waitFor(() => expect(result.current.cambios).toEqual([]));
  });

  it('400 conserva el borrador y expone el error por campo', async () => {
    const { result } = await cargado({ max_interest_rate: '8.00' });
    const err = { response: { status: 400, data: { max_interest_rate: ['La tasa máxima no puede ser menor que la mínima.'] } } };
    updateSettings.mockRejectedValue(err);
    act(() => result.current.set('max_interest_rate', '1'));
    await act(() => result.current.guardar());
    expect(result.current.borrador?.max_interest_rate).toBe('1');
    expect(result.current.cambios).toHaveLength(1);
    expect(result.current.error).toBe(err);
    expect(result.current.errores.max_interest_rate).toBe('La tasa máxima no puede ser menor que la mínima.');
  });

  it('sin settings.edit es de sólo lectura y no guarda', async () => {
    puede.editar = false;
    const { result } = await cargado({ grace_period_days: 5 });
    expect(result.current.soloLectura).toBe(true);
    act(() => result.current.set('grace_period_days', '3'));
    await act(() => result.current.guardar());
    expect(updateSettings).not.toHaveBeenCalled();
  });
});

describe('validación y «antes» de los números obligatorios', () => {
  it('vaciar un número que el backend no admite vacío da «Obligatorio.» y no guarda', async () => {
    const { result } = await cargado({ default_loan_term_months: 24, min_loan_amount: '100.00', grace_period_days: 3, reminder_days_before: 3 });
    act(() => {
      for (const k of ['default_loan_term_months', 'min_loan_amount', 'grace_period_days', 'reminder_days_before', 'default_interest_rate'] as const) result.current.set(k, '');
    });
    await act(() => result.current.guardar());
    expect(updateSettings).not.toHaveBeenCalled();
    for (const k of ['default_loan_term_months', 'min_loan_amount', 'grace_period_days', 'reminder_days_before']) expect(result.current.errores[k]).toBe('Obligatorio.');
  });

  it('los topes que no admiten null muestran «vacío», no «sin tope», como valor anterior', async () => {
    const { result } = await cargado({ min_loan_amount: null, max_loan_term_months: null, max_loan_amount: null });
    act(() => {
      result.current.set('min_loan_amount', '100');
      result.current.set('max_loan_term_months', '60');
      result.current.set('max_loan_amount', '9');
    });
    expect(result.current.antes('min_loan_amount')).toBe('vacío');
    expect(result.current.antes('max_loan_term_months')).toBe('vacío');
    expect(result.current.antes('max_loan_amount')).toBe('sin tope');
  });
});
