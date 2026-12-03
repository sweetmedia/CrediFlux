import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/** Cliente de pruebas: sin reintentos ni caché compartida entre tests. */
export function newQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
}

/** `render` dentro de un `QueryClientProvider`; devuelve también el cliente. */
export function renderWithQuery(ui: ReactElement) {
  const client = newQueryClient();
  const result = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return { ...result, client };
}

/**
 * Valor de `useAuth()` para `vi.mock('@/lib/contexts/AuthContext')`: dueño del tenant por omisión
 * (puede todo) con el módulo activo; `permissions`/`modules` se pisan por test.
 */
export function authValue(over: { modules?: string[] | null; permissions?: string[]; owner?: boolean } = {}) {
  const { modules = ['loans', 'constructora'], permissions = [], owner = false } = over;
  return {
    isAuthenticated: true,
    isLoading: false,
    user: { id: 1, first_name: 'Ana', last_name: 'Gerente', is_tenant_owner: owner, permissions },
    tenant: {
      id: 1,
      name: 'martinsa',
      business_name: 'Martinsa',
      subscription_plan: 'basic',
      is_active: true,
      ...(modules ? { modules } : {}),
    },
    refreshTenant: async () => {},
  };
}
