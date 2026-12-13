import { useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { CustomerPicker } from '@/components/constructora/CustomerPicker';
import { useConstructoraMutation } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import type { SaleDetail } from '@/types/constructora';

/**
 * Co-comprador de la venta: se ve siempre; con `sales.create` (y la venta sin entregar ni cancelar) se
 * agrega con el buscador de clientes (sin el comprador) o se quita.
 */
export function SaleCoBuyer({ sale, canEdit }: { sale: SaleDetail; canEdit: boolean }) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const save = useConstructoraMutation((coBuyer: string | null) => constructoraAPI.setCoBuyer(sale.id, coBuyer));
  const co = sale.co_buyer_detail;

  function apply(coBuyer: string | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    save.mutate(coBuyer, {
      onSettled: () => { inFlight.current = false; },
      onSuccess: () => setAdding(false),
      onError: (err) => setError(constructoraError(err, 'No se pudo cambiar el co-comprador.')),
    });
  }

  if (co) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-forest-900">{co.name}{co.id_number ? <span className="cf-mono text-sage-600"> · {co.id_number}</span> : null}</span>
        {canEdit && (
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={save.isPending} onClick={() => apply(null)}>Quitar</button>
        )}
        {error && <p className="cf-error w-full" role="alert">{error}</p>}
      </div>
    );
  }
  if (!canEdit) return <span className="text-sage-600">—</span>;
  if (!adding) {
    return <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setAdding(true)}><Plus aria-hidden="true" />Agregar co-comprador</button>;
  }
  return (
    <div className="w-full max-w-sm">
      <CustomerPicker
        id="sale-co-buyer"
        label="Co-comprador"
        value={null}
        excludeId={sale.customer}
        error={error ?? undefined}
        onChange={(c) => c && apply(c.id)}
      />
      <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm mt-2" disabled={save.isPending} onClick={() => { setAdding(false); setError(null); }}>Cancelar</button>
    </div>
  );
}
