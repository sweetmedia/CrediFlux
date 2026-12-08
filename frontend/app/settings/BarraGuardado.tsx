import { Loader2 } from 'lucide-react';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { MSticky } from '@/components/mobile';
import { textoBarra } from './textoBarra';

/**
 * Barra «{n} cambios sin guardar · …» con «Descartar» y «Guardar cambios».
 * Quien la usa la monta sólo si hay cambios; en móvil va fija abajo (MSticky).
 */
export function BarraGuardado({
  etiquetas,
  guardando,
  onDescartar,
  onGuardar,
}: {
  etiquetas: string[];
  guardando: boolean;
  onDescartar: () => void;
  onGuardar: () => void;
}) {
  const movil = useIsMobile();
  const barra = (
    <div className={`cf-save-bar cf-edit-savebar${movil ? ' cf-save-bar--movil' : ''}`} role="region" aria-label="Cambios sin guardar">
      <span className="cf-save-bar__status">
        <span className="h-2 w-2 shrink-0 rounded-full bg-sun-500" aria-hidden="true" />
        <span className="truncate">{textoBarra(etiquetas)}</span>
      </span>
      <span className="cf-save-bar__actions">
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={guardando} onClick={onDescartar}>
          Descartar
        </button>
        <button type="button" className="cf-btn cf-btn--sun cf-btn--sm" disabled={guardando} onClick={onGuardar}>
          {guardando ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
          Guardar cambios
        </button>
      </span>
    </div>
  );
  return movil ? <MSticky>{barra}</MSticky> : barra;
}
