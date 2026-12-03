/**
 * Módulos activos del tenant (`tenant.modules`: `['loans', 'constructora', …]`). Una sesión
 * guardada antes de que el backend los mandara no los trae: se trata como `['loans']` y se
 * refresca el tenant UNA vez (compartido por todos los consumidores: menú y páginas) para
 * obtenerlos. Mientras ese refresh está en curso `pending` es true, para que una página del
 * módulo muestre «Cargando» y no «No encontrado» a un tenant que sí lo tiene.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useAuth } from '@/lib/contexts/AuthContext';

const BASE_MODULES: readonly string[] = ['loans'];

export function hasModule(tenant: { modules?: string[] } | null | undefined, code: string): boolean {
  if (!tenant) return false;
  return (tenant.modules ?? BASE_MODULES).includes(code);
}

// Estado del refresh, a nivel de módulo: uno por sesión, no por componente.
type RefreshStatus = 'idle' | 'pending' | 'done';
let status: RefreshStatus = 'idle';
const listeners = new Set<() => void>();

function setStatus(next: RefreshStatus) {
  if (status === next) return;
  status = next;
  listeners.forEach((l) => l());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Sólo para pruebas: vuelve al estado inicial (sesión nueva). */
export function resetModulesRefresh() {
  setStatus('idle');
}

/**
 * `modules` (con `['loans']` si el tenant no los trae) y `pending` (true mientras el tenant
 * guardado no trae `modules` y el refresh no ha terminado). Sin `tenant` no hay nada que esperar.
 */
export function useModulesState(): { modules: string[]; pending: boolean } {
  const { tenant, refreshTenant } = useAuth();
  const refresh = useSyncExternalStore(subscribe, () => status, () => status);
  const modules = tenant?.modules;
  const stale = !!tenant && !modules;

  useEffect(() => {
    if (!tenant) {
      setStatus('idle'); // cerró sesión: la próxima sesión vieja vuelve a refrescar una vez
      return;
    }
    if (modules || status !== 'idle') return;
    setStatus('pending');
    Promise.resolve()
      .then(() => refreshTenant?.())
      .catch(() => {}) // sigue con ['loans']; el contexto ya registra el error
      .finally(() => setStatus('done'));
  }, [tenant, modules, refreshTenant]);

  return { modules: modules ?? (BASE_MODULES as string[]), pending: stale && refresh !== 'done' };
}

export function useModules(): string[] {
  return useModulesState().modules;
}
