/** Fechas del módulo. Llegan como `YYYY-MM-DD`: se formatean sin pasar por `Date` (que las corre un día por la zona horaria). */
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function parts(iso: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** «dic 2029»; vacío si no hay fecha. */
export function formatMonthYear(iso: string | null | undefined): string {
  const p = iso ? parts(iso) : null;
  return p ? `${MONTHS[p[1] - 1]} ${p[0]}` : '';
}

/** «12 abr 2026»; vacío si no hay fecha. */
export function formatShortDate(iso: string | null | undefined): string {
  const p = iso ? parts(iso) : null;
  return p ? `${p[2]} ${MONTHS[p[1] - 1]} ${p[0]}` : '';
}

/** «12 abr» (sin año); vacío si no hay fecha. */
export function formatDayMonth(iso: string | null | undefined): string {
  const p = iso ? parts(iso) : null;
  return p ? `${p[2]} ${MONTHS[p[1] - 1]}` : '';
}

/** «AAAA-MM-DD» de `now` (ms) en la hora local: las fechas del módulo son fechas locales, no UTC. */
export function localIsoDate(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** «hace 2 horas», «hace 3 días», contado desde `now` (ms); una fecha futura o ilegible es «hace un momento». */
export function timeAgo(iso: string | null | undefined, now: number): string {
  const then = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return '';
  const minutes = Math.floor((now - then) / 60000);
  if (minutes < 1) return 'hace un momento';
  if (minutes < 60) return `hace ${plural(minutes, 'minuto', 'minutos')}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${plural(hours, 'hora', 'horas')}`;
  return `hace ${plural(Math.floor(hours / 24), 'día', 'días')}`;
}

/** «hoy 9:42», «ayer 21:30» o «08 abr 2026», en la hora local; vacío si no hay fecha. */
export function formatArrival(iso: string | null | undefined, now: number): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date(now)) - day(d)) / 86400000);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (diff === 0) return `hoy ${time}`;
  if (diff === 1) return `ayer ${time}`;
  return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Días de calendario de `fromIso` a `toIso` («AAAA-MM-DD»); negativo si `toIso` es anterior. Sin pasar por la zona horaria. */
export function daysBetween(fromIso: string, toIso: string): number {
  const day = (iso: string) => {
    const p = parts(iso);
    return p ? Math.floor(Date.UTC(p[0], p[1] - 1, p[2]) / 86_400_000) : NaN;
  };
  return day(toIso) - day(fromIso);
}

/** «vence hoy», «vence en 3 días» o «venció hace 2 días» según `today` («AAAA-MM-DD»). */
export function holdCountdown(expiresOn: string, today: string): string {
  const days = daysBetween(today, expiresOn);
  if (days === 0) return 'vence hoy';
  return days > 0 ? `vence en ${plural(days, 'día', 'días')}` : `venció hace ${plural(-days, 'día', 'días')}`;
}
