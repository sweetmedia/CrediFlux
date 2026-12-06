import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export interface SplitButtonOption {
  label: string;
  onSelect: () => void;
}

/**
 * Botón con acción por defecto y un menú para elegir otra variante
 * (p. ej. el formato de un impreso). El clic en el cuerpo hace lo de siempre;
 * la flecha abre las opciones.
 */
export function SplitButton({
  children,
  onClick,
  menuLabel,
  options,
}: {
  children: ReactNode;
  onClick: () => void;
  /** Nombre accesible de la flecha que abre el menú. */
  menuLabel: string;
  options: SplitButtonOption[];
}) {
  const [open, setOpen] = useState(false);
  const raiz = useRef<HTMLSpanElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const fuera = (e: MouseEvent) => {
      if (raiz.current && !raiz.current.contains(e.target as Node)) setOpen(false);
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', tecla);
    return () => {
      document.removeEventListener('mousedown', fuera);
      document.removeEventListener('keydown', tecla);
    };
  }, [open]);

  return (
    <span ref={raiz} className="relative inline-flex">
      <button type="button" className="cf-btn cf-btn--secondary rounded-r-none" onClick={onClick}>
        {children}
      </button>
      <button
        type="button"
        className="cf-btn cf-btn--secondary rounded-l-none border-l-0 px-2"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronDown aria-hidden="true" />
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          className="absolute right-0 top-full z-20 mt-1 min-w-[10rem] rounded-md border border-sage-200 bg-white py-1 shadow-md"
        >
          {options.map((o) => (
            <button
              key={o.label}
              type="button"
              role="menuitem"
              className="block w-full px-3 py-1.5 text-left text-[12px] text-forest-900 hover:bg-sage-50"
              onClick={() => {
                setOpen(false);
                o.onSelect();
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}
