/**
 * Módulos activos del tenant (`tenant.modules`: `['loans', 'constructora', …]`). Una sesión
 * guardada antes de que el backend los mandara no los trae: se trata como `['loans']` y se
 * refresca el tenant una vez para obtenerlos.
 */
import { useEffect, useRef } from 'react';
import { useAuth } from '@/lib/contexts/AuthContext';

const BASE_MODULES: readonly string[] = ['loans'];

export function hasModule(tenant: { modules?: string[] } | null | undefined, code: string): boolean {
  if (!tenant) return false;
  return (tenant.modules ?? BASE_MODULES).includes(code);
}

export function useModules(): string[] {
  const { tenant, refreshTenant } = useAuth();
  const modules = tenant?.modules;
  const asked = useRef(false);

  useEffect(() => {
    if (!tenant || modules || asked.current) return;
    asked.current = true;
    // Una sola vez por montaje; si falla se sigue con ['loans'] (el menú no se rompe).
    Promise.resolve(refreshTenant?.()).catch(() => {});
  }, [tenant, modules, refreshTenant]);

  return modules ?? (BASE_MODULES as string[]);
}
