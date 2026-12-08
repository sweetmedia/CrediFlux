import { createContext, useContext, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { parseMoneyInput } from '@/components/ui/money-input';

/** Sin `settings.edit` o mientras se guarda, los campos de cada sección se bloquean. */
export const BloqueoPolitica = createContext(false);

/**
 * Sección numerada del DS («01», «02»…), con nombre accesible para la región.
 * `herramienta` (el segmentado de moneda) va en la cabecera, fuera del bloqueo:
 * en sólo lectura también se pueden ver los montos de cada moneda.
 */
export function Seccion({
  id,
  n,
  titulo,
  desc,
  ultima,
  herramienta,
  children,
}: {
  id: string;
  n: string;
  titulo: string;
  desc?: string;
  ultima?: boolean;
  herramienta?: ReactNode;
  children: ReactNode;
}) {
  const bloqueado = useContext(BloqueoPolitica);
  return (
    <section id={id} className="cf-sec scroll-mt-20" style={ultima ? { borderBottom: 0 } : undefined} aria-labelledby={`${id}-t`}>
      <div className="cf-sec__head">
        <div className="cf-sec__eyebrow">{n}</div>
        <h2 id={`${id}-t`} className="cf-sec__title">
          {titulo}
        </h2>
        {desc ? <p className="cf-sec__desc">{desc}</p> : null}
        {herramienta}
      </div>
      <fieldset disabled={bloqueado} className="m-0 min-w-0 border-0 p-0">
        {children}
      </fieldset>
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

/** Enteros: los dígitos hasta el primer carácter que no lo es («12.5» → «12»). Con decimales, dígitos y un punto. */
function limpiar(texto: string, decimales: number): string {
  if (decimales !== 0) return parseMoneyInput(texto, decimales);
  return /^\d*/.exec(texto.replace(/[,\s]/g, ''))?.[0] ?? '';
}

/** «RD$ 500,000.00»: miles y dos decimales, para el «Antes:» de un monto. */
export function montoAntes(valor: string, simbolo: string): string {
  const n = Number(valor);
  if (Number.isNaN(n)) return valor;
  return `${simbolo} ${n.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Tasa como se escribe, con al menos una decimal («5.00» → «5.0», «2.25» → «2.25»). */
export function tasaAntes(valor: string): string {
  const n = Number(valor);
  if (Number.isNaN(n)) return valor;
  const t = String(n);
  return t.includes('.') ? t : `${t}.0`;
}

/** Monto sin ceros de más para el texto corrido («25000.00» → «25,000»). */
export function montoCorto(valor: string): string {
  const n = Number(valor);
  return Number.isNaN(n) ? valor : n.toLocaleString('es-DO', { maximumFractionDigits: 2 });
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
  // Enteros: «.» o «,» corta el número; lo que se teclee después se ignora hasta borrar, pegar o salir del campo.
  const cortado = useRef(false);
  const alTeclear = (e: KeyboardEvent<HTMLInputElement>) => {
    if (decimales !== 0) return;
    if (e.key === '.' || e.key === ',') {
      e.preventDefault();
      cortado.current = true;
    } else if (e.key === 'Backspace' || e.key === 'Delete') cortado.current = false;
    else if (cortado.current && /^\d$/.test(e.key)) e.preventDefault();
  };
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
      onBlur={() => {
        setFoco(false);
        cortado.current = false;
      }}
      onKeyDown={alTeclear}
      onPaste={() => {
        cortado.current = false;
      }}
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


/** Interruptor del DS (`cf-toggle`); el nombre accesible es la etiqueta. */
export function Interruptor({
  id,
  etiqueta,
  valor,
  onCambio,
  disabled,
  ...rest
}: {
  id: string;
  etiqueta: string;
  valor: boolean;
  onCambio: (v: boolean) => void;
  disabled?: boolean;
  'aria-describedby'?: string;
}) {
  return (
    <label className="cf-toggle">
      <input id={id} type="checkbox" checked={valor} disabled={disabled} aria-label={etiqueta} onChange={(e) => onCambio(e.target.checked)} {...rest} />
      <span className="cf-toggle__track" aria-hidden="true" />
    </label>
  );
}

/** Casilla del DS con su texto (`cf-check-label` + `cf-checkbox`). */
export function Casilla({
  id,
  etiqueta,
  valor,
  onCambio,
  disabled,
}: {
  id: string;
  etiqueta: string;
  valor: boolean;
  onCambio: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="cf-check-label" htmlFor={id}>
      <input id={id} type="checkbox" className="cf-checkbox" checked={valor} disabled={disabled} onChange={(e) => onCambio(e.target.checked)} />
      {etiqueta}
    </label>
  );
}
