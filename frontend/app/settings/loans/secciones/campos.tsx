import { useState, type ReactNode } from 'react';
import { parseMoneyInput } from '@/components/ui/money-input';

/** Sección numerada del DS («01», «02»…), con nombre accesible para la región. */
export function Seccion({
  id,
  n,
  titulo,
  desc,
  ultima,
  children,
}: {
  id: string;
  n: string;
  titulo: string;
  desc?: string;
  ultima?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} className="cf-sec scroll-mt-20" style={ultima ? { borderBottom: 0 } : undefined} aria-labelledby={`${id}-t`}>
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">{n}</div>
        <h2 id={`${id}-t`} className="cf-sec__title">
          {titulo}
        </h2>
        {desc ? <p className="cf-sec__desc">{desc}</p> : null}
      </div>
      {children}
    </section>
  );
}

const minusculaInicial = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Texto bajo la etiqueta: «Antes: X · ayuda» si cambió, si no la ayuda sola. */
export function ayudaDe(antes: string | null, ayuda?: string): string | undefined {
  if (antes == null) return ayuda;
  return ayuda ? `Antes: ${antes} · ${minusculaInicial(ayuda)}` : `Antes: ${antes}`;
}

export interface FilaA11y {
  'aria-describedby'?: string;
}

/**
 * Fila etiqueta | control de las políticas. Con `htmlFor` la etiqueta es un
 * `<label>` del único control; en filas de dos campos («Monto … a …») cada
 * campo lleva su propio `aria-label` y la etiqueta es texto.
 */
export function Fila({
  id,
  etiqueta,
  htmlFor,
  ayuda,
  cambiada,
  errores = [],
  children,
}: {
  id: string;
  etiqueta: string;
  htmlFor?: string;
  ayuda?: string;
  cambiada?: boolean;
  errores?: (string | undefined)[];
  children: (a11y: FilaA11y) => ReactNode;
}) {
  const ayudaId = ayuda ? `${id}-ayuda` : undefined;
  const mensajes = errores.filter((e): e is string => !!e);
  const errorId = mensajes.length ? `${id}-error` : undefined;
  const describedBy = [ayudaId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`cf-set-row${cambiada ? ' cf-changed' : ''}`}>
      <div className="cf-set-row__l">
        {htmlFor ? <label htmlFor={htmlFor}>{etiqueta}</label> : <span id={`${id}-l`}>{etiqueta}</span>}
        {ayuda ? (
          <span id={ayudaId} className="cf-set-row__h">
            {ayuda}
          </span>
        ) : null}
      </div>
      <div className="cf-set-row__c">
        {children({ 'aria-describedby': describedBy })}
        {mensajes.length ? (
          <p id={errorId} className="cf-error" role="alert">
            {mensajes.join(' ')}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Deja sólo dígitos (enteros) o dígitos y un punto con N decimales. */
function limpiar(texto: string, decimales: number): string {
  return decimales === 0 ? texto.replace(/\D/g, '') : parseMoneyInput(texto, decimales);
}

/**
 * Campo numérico del DS (`cf-input--mono`). Vacío = sin valor. Con `monto`
 * muestra separador de miles y dos decimales fuera de foco, como `MoneyInput`.
 */
export function CampoNumero({
  id,
  valor,
  onCambio,
  decimales = 2,
  monto,
  invalido,
  placeholder,
  disabled,
  ...rest
}: {
  id: string;
  valor: string;
  onCambio: (v: string) => void;
  decimales?: number;
  monto?: boolean;
  invalido?: boolean;
  placeholder?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
}) {
  const [foco, setFoco] = useState(false);
  const n = Number(valor);
  const mostrado =
    monto && !foco && valor !== '' && !Number.isNaN(n)
      ? n.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : valor;
  return (
    <input
      id={id}
      type="text"
      inputMode={decimales === 0 ? 'numeric' : 'decimal'}
      autoComplete="off"
      className="cf-input cf-input--mono cf-set-row__num"
      value={mostrado}
      placeholder={placeholder}
      disabled={disabled}
      aria-invalid={invalido ? true : undefined}
      onFocus={() => setFoco(true)}
      onBlur={() => setFoco(false)}
      onChange={(e) => onCambio(limpiar(e.target.value, decimales))}
      {...rest}
    />
  );
}

/** Lista desplegable de línea del DS. */
export function Selector({
  id,
  valor,
  opciones,
  onCambio,
  disabled,
  ...rest
}: {
  id: string;
  valor: string;
  opciones: Record<string, string>;
  onCambio: (v: string) => void;
  disabled?: boolean;
  'aria-describedby'?: string;
}) {
  return (
    <select id={id} className="cf-select-line" value={valor} disabled={disabled} onChange={(e) => onCambio(e.target.value)} {...rest}>
      {Object.entries(opciones).map(([v, etiqueta]) => (
        <option key={v} value={v}>
          {etiqueta}
        </option>
      ))}
    </select>
  );
}

/** Unidad o símbolo al lado de un campo («meses», «% mensual», «RD$»). */
export function Unidad({ children }: { children: ReactNode }) {
  return <span className="cf-set-row__u">{children}</span>;
}
