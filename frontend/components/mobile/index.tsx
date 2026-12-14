import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Link from '@/lib/navigation/link';
import { cn } from '@/lib/utils';

export function MKpis({ children }: { children: ReactNode }) {
  return <div className="m-kpis">{children}</div>;
}

export function MKpi({ etiqueta, valor, nota, tono = 'normal' }: {
  etiqueta: string; valor: ReactNode; nota?: ReactNode; tono?: 'normal' | 'alerta';
}) {
  return (
    <div className="m-kpi">
      <div className="m-eyebrow">{etiqueta}</div>
      <div className="m-kpi__v"><span className={cn('m-kpi__n', tono === 'alerta' && 'm-kpi__n--alerta')}>{valor}</span></div>
      {nota != null && <div className="m-kpi__nota">{nota}</div>}
    </div>
  );
}

export function MSection({ titulo, accion, children }: {
  titulo: string; accion?: { label: string; href: string }; children: ReactNode;
}) {
  return (
    <section className="m-sec">
      <div className="m-sec__t">
        <h2>{titulo}</h2>
        {accion && <Link href={accion.href}>{accion.label}</Link>}
      </div>
      {children}
    </section>
  );
}

export function MRow({ href, inicio, titulo, detalle, fin, finDetalle }: {
  href?: string; inicio?: ReactNode; titulo: ReactNode; detalle?: ReactNode; fin?: ReactNode; finDetalle?: ReactNode;
}) {
  const contenido = (
    <>
      {inicio != null && <span className="m-row__ini">{inicio}</span>}
      <span className="m-row__cuerpo">
        <span className="m-row__t truncate">{titulo}</span>
        {detalle != null && <span className="m-row__d truncate">{detalle}</span>}
      </span>
      {(fin != null || finDetalle != null) && (
        <span className="m-row__fin">
          {fin != null && <span className="m-row__fin-t">{fin}</span>}
          {finDetalle != null && <span className="block">{finDetalle}</span>}
        </span>
      )}
    </>
  );
  return href ? <Link href={href} className="m-row">{contenido}</Link> : <div className="m-row">{contenido}</div>;
}

export function MChips({ children, label }: { children: ReactNode; label: string }) {
  return <div className="m-chips" role="tablist" aria-label={label}>{children}</div>;
}

export function MChip({ activo = false, contador, onClick, children }: {
  activo?: boolean; contador?: number; onClick: () => void; children: ReactNode;
}) {
  return (
    <button type="button" role="tab" aria-selected={activo} className="m-chip" onClick={onClick}>
      {children}
      {contador != null && <span className="m-chip__n">{contador}</span>}
    </button>
  );
}

export function MBar({ pct }: { pct: number }) {
  const ancho = Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0));
  return <div className="m-bar" aria-hidden="true"><i style={{ width: `${ancho}%` }} /></div>;
}

export function MSeg<T extends string>({ opciones, valor, onChange, label }: {
  opciones: { valor: T; label: string }[]; valor: T; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="m-seg" role="radiogroup" aria-label={label}>
      {opciones.map((o) => (
        <button key={o.valor} type="button" role="radio" aria-checked={o.valor === valor} className="m-seg__op" onClick={() => onChange(o.valor)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Barra de acción fija abajo. Marca el body (oculta el globo de IA) y deja un espaciador en el flujo. */
export function MSticky({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [alto, setAlto] = useState<number | null>(null);
  useEffect(() => {
    document.body.dataset.mSticky = '1';
    return () => { delete document.body.dataset.mSticky; };
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setAlto(el.offsetHeight || null);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setAlto(el.offsetHeight || null));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <>
      <div className="m-sticky-gap" style={alto ? { height: alto } : undefined} aria-hidden="true" />
      <div ref={ref} className="m-sticky">{children}</div>
    </>
  );
}

export function MEstado({ tono, children }: { tono: 'ok' | 'mora' | 'neutro' | 'info'; children: ReactNode }) {
  return <span className={`m-estado m-estado--${tono}`}>{children}</span>;
}

export function MBuscar({ valor, onChange, placeholder, label }: {
  valor: string; onChange: (v: string) => void; placeholder: string; label: string;
}) {
  return (
    <input type="search" className="m-search" aria-label={label} placeholder={placeholder} value={valor} onChange={(e) => onChange(e.target.value)} />
  );
}

/** Cabecera de orden de una lista: «Cliente ↑ · Balance ↕». El orden es el mismo que el de la tabla de escritorio. */
export function MOrden({ columnas, orden, onChange }: {
  columnas: { id: string; label: string }[];
  orden: { id: string; desc: boolean } | undefined;
  onChange: (o: { id: string; desc: boolean }) => void;
}) {
  return (
    <div className="m-orden">
      {columnas.map((c) => {
        const activo = orden?.id === c.id;
        return (
          <button
            key={c.id}
            type="button"
            className="m-orden__b"
            aria-label={c.label}
            aria-pressed={activo}
            onClick={() => onChange({ id: c.id, desc: activo ? !orden!.desc : false })}
          >
            {c.label} <span aria-hidden="true">{activo ? (orden!.desc ? '↓' : '↑') : '↕'}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Pie de lista: «{n} de {total}» y «Ver más» si hay otra página. */
export function MMas({ mostradas, total, onMas, cargando }: {
  mostradas: number; total: number; onMas?: () => void; cargando?: boolean;
}) {
  return (
    <div className="m-mas">
      <span className="m-eyebrow">{total ? `${mostradas} de ${total}` : 'Sin resultados'}</span>
      {onMas && (
        <button type="button" className="m-mas__b" disabled={cargando} onClick={onMas}>
          {cargando ? 'Cargando…' : 'Ver más'}
        </button>
      )}
    </div>
  );
}

export function MIniciales({ nombre, grande = false }: { nombre: string; grande?: boolean }) {
  const p = nombre.trim().split(/\s+/).filter(Boolean);
  const ini = ((p[0]?.[0] ?? '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
  return <span className={cn('m-ini', grande && 'm-ini--grande')} aria-hidden="true">{ini || '·'}</span>;
}
