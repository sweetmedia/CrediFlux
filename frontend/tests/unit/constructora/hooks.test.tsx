import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { newQueryClient } from './helpers';

vi.mock('@/lib/api/constructora', () => ({
  constructoraAPI: { getSale: vi.fn().mockResolvedValue({ id: 's1' }), listSales: vi.fn() },
}));

import { useConstructoraMutation, useSale } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';

function wrapperFor(client = newQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe('hooks de Constructora', () => {
  it('las lecturas usan la clave [constructora, recurso, id] y no piden sin id', async () => {
    const { client, wrapper } = wrapperFor();
    const { result } = renderHook(() => useSale('s1'), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ id: 's1' }));
    expect(client.getQueryData(['constructora', 'sale', 's1'])).toEqual({ id: 's1' });

    vi.mocked(constructoraAPI.getSale).mockClear();
    renderHook(() => useSale(undefined), { wrapper });
    expect(constructoraAPI.getSale).not.toHaveBeenCalled();
  });

  it('una mutación correcta invalida todo [constructora]; una fallida no', async () => {
    const { client, wrapper } = wrapperFor();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const ok = renderHook(() => useConstructoraMutation(async (n: number) => n * 2), { wrapper });
    await act(async () => {
      await ok.result.current.mutateAsync(2);
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['constructora'] });

    invalidate.mockClear();
    const fail = renderHook(() => useConstructoraMutation(async () => Promise.reject(new Error('x'))), { wrapper });
    await act(async () => {
      await fail.result.current.mutateAsync().catch(() => {});
    });
    expect(invalidate).not.toHaveBeenCalled();
  });
});
