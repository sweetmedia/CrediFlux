/** Piezas y formatos compartidos por los dashboards de Gerencia y de Cobranza. */
import type { ReactNode } from 'react';
import Link from '@/lib/navigation/link';
import { aNumero } from '@/components/cf/charts/numbers';
import type { DashboardCuotasHoy } from '@/types';
import { amount, money } from '../customers/format';

export const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const MESES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

// --- Formatos -------------------------------------------------------------------------

/** «2.3 %»; sin base, «—». */
export function pct(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  return `${aNumero(v).toFixed(1)} %`;
}

export function cuenta(n: number, uno: string, varios: string): string {
  return `${n.toLocaleString('es-DO')} ${n === 1 ? uno : varios}`;
}

/** «18 préstamos (16 clientes)»: préstamos y los clientes distintos del mismo grupo. */
export function prestamosYClientes(prestamos: number, clientes: number): string {
  return `${cuenta(prestamos, 'préstamo', 'préstamos')} (${cuenta(clientes, 'cliente', 'clientes')})`;
}

/** Fecha «YYYY-MM-DD» sin pasar por la zona del navegador. */
export function partes(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return { y, m, d };
}

export function diaSemana(iso: string): string {
  const { y, m, d } = partes(iso);
  return DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export const mesNombre = (iso: string) => MESES[partes(iso).m - 1] ?? '';
export const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function hoyLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(
    d.getHours(),
  ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function saludo(hora: number): string {
  if (hora < 12) return 'Buenos días';
  if (hora < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

/** «Viernes 5 dic 2026 — Cobranza». */
export function eyebrow(ahora: string, vista: string): string {
  const { d, m, y } = partes(ahora);
  return `${diaSemana(ahora)} ${d} ${MESES_CORTO[m - 1]} ${y} — ${vista}`;
}

// --- Piezas ---------------------------------------------------------------------------

export function Seccion({
  id,
  num,
  title,
  question,
  link,
  children,
}: {
  id: string;
  num: string;
  title: string;
  question: ReactNode;
  link?: { label: string; href: string };
  children: ReactNode;
}) {
  return (
    <section className="db-sec" aria-labelledby={id}>
      <div className="db-sec__head">
        <div className="db-sec__lead">
          <span className="db-sec__num bg-sun-500" aria-hidden="true">
            {num}
          </span>
          <div>
            <h2 className="db-sec__title" id={id}>
              {title}
            </h2>
            <p className="db-sec__q">{question}</p>
          </div>
        </div>
        {link ? (
          <Link href={link.href} className="db-link">
            {link.label} →
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

export function Como({ children, formula }: { children: ReactNode; formula?: ReactNode }) {
  return (
    <>
      {children}
      {formula ? <span className="db-how__f">{formula}</span> : null}
    </>
  );
}

/** Enlace para alternar entre Gerencia y Cobranza (sólo a quien puede ver las dos). */
export function Alternar({ alternar }: { alternar?: { label: string; href: string } }) {
  if (!alternar) return null;
  return (
    <Link href={alternar.href} className="cf-btn cf-btn--secondary">
      {alternar.label}
    </Link>
  );
}

/** Cuotas que vencen hoy: medidor de lo cobrado y lista (las pendientes primero). */
export function CuotasHoy({
  cuotas,
  id,
  titulo,
  medidor,
  apilado = false,
  filas: maximo = 8,
  moneda,
}: {
  cuotas: DashboardCuotasHoy;
  id: string;
  titulo: string;
  /** Texto antes de «X de Y» en el medidor. */
  medidor: string;
  /** Medidor encima de la lista (columna lateral) en vez de al lado. */
  apilado?: boolean;
  filas?: number;
  /** Moneda de los montos (la de Gerencia, que filtra por una); sin ella, los montos van sin símbolo. */
  moneda?: string;
}) {
  const monto = (n: string | number, code?: string) => (code ? money(n, code, 2) : amount(n, 2));
  const total = aNumero(cuotas.total);
  const avance = total > 0 ? Math.round((aNumero(cuotas.cobrado) / total) * 100) : 0;
  const filas = cuotas.filas.slice(0, maximo);
  return (
    <section className="db-today" aria-labelledby={id}>
      <div className="db-panel__h">
        <h3 className="db-panel__t" id={id}>
          {titulo}
        </h3>
        <span className="db-panel__s">
          {cuotas.cuotas === 0
            ? 'Hoy no vence ninguna cuota'
            : `${cuenta(cuotas.cuotas, 'cuota vence', 'cuotas vencen')} hoy · ${cuenta(cuotas.cobradas, 'cobrada', 'cobradas')}`}
        </span>
      </div>
      {cuotas.cuotas > 0 ? (
        <div className={apilado ? 'db-today__body db-today__body--stack' : 'db-today__body'}>
          <div className="db-meter">
            <div className="db-meter__row">
              <span>
                {medidor} · <b>{monto(cuotas.cobrado, moneda)}</b> de <b>{monto(cuotas.total, moneda)}</b>
              </span>
              <b>{avance} %</b>
            </div>
            <div
              className="db-meter__bar"
              role="progressbar"
              aria-label="Cuotas de hoy cobradas"
              aria-valuenow={avance}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span style={{ width: `${Math.min(avance, 100)}%` }} />
            </div>
            <p className="db-note">Lo cobrado de las cuotas que vencen hoy, en caja y en campo.</p>
          </div>
          <ul className="db-list">
            {filas.map((f) => (
              <li className="db-due" key={`${f.loan_id}-${f.numero}`}>
                <Link href={`/loans/${f.loan_id}`} className="db-due__name">
                  {f.cliente}
                </Link>
                <span className="db-due__amt">{monto(f.monto, moneda && (f.moneda ?? moneda))}</span>
                <span className="db-due__meta">{f.numero}</span>
                {f.cobrada_a ? (
                  <span className="db-st db-st--ok">Cobrada {f.cobrada_a.slice(0, 5)}</span>
                ) : (
                  <span className="db-st db-st--wait">Pendiente</span>
                )}
              </li>
            ))}
            {cuotas.cuotas > filas.length ? (
              <li className="db-due db-due--more">
                <Link href="/collections" className="db-link db-link--sm">
                  Ver las {cuotas.cuotas} en la mesa de cobranza →
                </Link>
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
