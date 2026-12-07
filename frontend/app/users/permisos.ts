import type { Role } from '@/lib/api/roles';
import type { PermissionCatalogGroup } from '@/lib/permissions';

export interface FilaModulo {
  key: string;
  label: string;
  /** «Todo», las etiquetas de lo que tiene, o «—». */
  valor: string;
  /** Lo que no tiene: «Todo», las etiquetas o «—». */
  falta: string;
  tipo: 'todo' | 'algo' | 'nada';
  tiene: number;
  total: number;
}

/**
 * Por módulo del catálogo: lo que el rol puede («Todo», las etiquetas o «—») y lo que no.
 * `cuenta` / `total` son los de «n de N permisos» (N sale del catálogo del servidor).
 * `todos` da por tenidos todos los permisos (el dueño).
 */
export function resumenModulos(role: Pick<Role, 'permissions'>, catalogo: PermissionCatalogGroup[], todos = false) {
  const tiene = new Set(role.permissions);
  let total = 0;
  let cuenta = 0;
  const filas: FilaModulo[] = catalogo.map((g) => {
    const propios = g.permissions.filter((p) => todos || tiene.has(p.code));
    const faltan = g.permissions.filter((p) => !(todos || tiene.has(p.code)));
    total += g.permissions.length;
    cuenta += propios.length;
    const completo = propios.length === g.permissions.length;
    return {
      key: g.key,
      label: g.label,
      valor: propios.length === 0 ? '—' : completo ? 'Todo' : propios.map((p) => p.label).join(' · '),
      falta: faltan.length === 0 ? '—' : propios.length === 0 ? 'Todo' : faltan.map((p) => p.label).join(' · '),
      tipo: propios.length === 0 ? 'nada' : completo ? 'todo' : 'algo',
      tiene: propios.length,
      total: g.permissions.length,
    };
  });
  return { filas, total, cuenta };
}
