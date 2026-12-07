import type { User } from '@/lib/api/users';
import { fechaCelda } from '@/app/customers/format';

export function nombreDe(u: Pick<User, 'full_name' | 'first_name' | 'last_name' | 'email'>): string {
  return u.full_name || `${u.first_name} ${u.last_name}`.trim() || u.email;
}

/** «hace 5 min», «hace 2 h», «hace 3 d»; pasados 30 días, la fecha. */
export function haceTiempo(iso: string | null | undefined, ahora: number = Date.now()): string {
  if (!iso) return 'Nunca';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 'Nunca';
  const min = Math.max(0, Math.floor((ahora - t) / 60000));
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.floor(h / 24);
  if (d <= 30) return `hace ${d} d`;
  return fechaCelda(iso);
}
