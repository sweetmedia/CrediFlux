import type { User } from '@/types';

export type VistaDashboard = 'gerencia' | 'cobranza';

type Quien = Pick<User, 'is_tenant_owner'> & { role: string };

const GERENCIA = ['admin', 'manager'];
const COBRANZA = ['collection_supervisor', 'collector'];

const esGerencia = (user: Quien) => !!user.is_tenant_owner || GERENCIA.includes(user.role);

/**
 * Dashboard de entrada: el dueño, admin y manager ven Gerencia; collector y
 * collection_supervisor con `collections.view`, Cobranza; cualquier otro rol (cajero,
 * consulta, roles propios) ve Gerencia, recortada por los bloques que mande el servidor.
 */
export function elegirDashboard(user: Quien, can: (c: string) => boolean): VistaDashboard {
  if (esGerencia(user)) return 'gerencia';
  if (COBRANZA.includes(user.role) && can('collections.view')) return 'cobranza';
  return 'gerencia';
}

/** Quien entra a Gerencia por su rol y además ve cobranza puede alternar entre los dos. */
export function puedeAlternar(user: Quien, can: (c: string) => boolean): boolean {
  return esGerencia(user) && can('collections.view');
}
