import { simboloMoneda } from '@/lib/utils/currency';

/**
 * Segmentado de moneda de una sección (02–05): con qué moneda se ven y escriben
 * sus montos. Sólo aparece si la financiera admite más de una; la de por defecto va primero.
 */
export function MonedaSeg({ monedas, valor, onCambio }: { monedas: string[]; valor: string; onCambio: (moneda: string) => void }) {
  if (monedas.length < 2) return null;
  return (
    <div className="cf-tabs mt-3" role="radiogroup" aria-label="Moneda de los montos">
      {monedas.map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={valor === m}
          className={`cf-tab cf-mono${valor === m ? ' active' : ''}`}
          onClick={() => onCambio(m)}
        >
          {simboloMoneda(m)}
        </button>
      ))}
    </div>
  );
}
