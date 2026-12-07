import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { CustomerPicker } from '@/components/constructora/CustomerPicker';
import { SellerSelect } from '@/components/constructora/SellerSelect';
import type { PickedCustomer, WizardState } from '@/lib/constructora/sale-wizard';

export interface LeadInfo {
  name: string;
  phone: string;
  /** «Residencial Gabriel III · Ed. 2 · 502» o vacío si pidió cualquiera. */
  unit: string;
}

interface StepCustomerProps {
  state: WizardState;
  onChange: (patch: Partial<WizardState>) => void;
  lead?: LeadInfo | null;
  /** Mensaje del servidor que devolvió al paso 1 y, si se sabe, el campo al que pertenece. */
  error?: { message: string; fields: Partial<Record<'customer' | 'co_buyer' | 'seller', string>> } | null;
}

/** Paso 1: comprador, co-comprador opcional y vendedor. */
export function StepCustomer({ state, onChange, lead, error }: StepCustomerProps) {
  const [addingCo, setAddingCo] = useState(!!state.coBuyer);
  const pickCustomer = (customer: PickedCustomer | null) =>
    // El co-comprador no puede ser el mismo cliente: si se elige como comprador, se quita de ahí.
    onChange({ customer, ...(customer && state.coBuyer?.id === customer.id ? { coBuyer: null } : {}) });

  return (
    <div className="grid grid-cols-12 gap-y-12 lg:gap-x-12">
      <section className="col-span-12 min-w-0 lg:col-span-7">
        <div className="cf-sec__head" style={{ marginBottom: 20 }}>
          <div className="cf-sec__eyebrow">Paso 01</div>
          <h2 className="cf-sec__title">¿Quién compra?</h2>
          <p className="cf-sec__desc">Busca al cliente por nombre o documento. Si todavía no existe, créalo y vuelve aquí.</p>
        </div>

        {error && <Alert variant="destructive" className="mb-5" role="alert"><AlertDescription>{error.message}</AlertDescription></Alert>}

        {lead && (
          <Alert className="mb-5">
            <AlertDescription>
              Venta para el prospecto <b>{lead.name}</b>{lead.phone ? ` (${lead.phone})` : ''}
              {lead.unit ? `, que pidió ${lead.unit}` : ''}. Al confirmar, el prospecto queda como convertido.
            </AlertDescription>
          </Alert>
        )}

        <CustomerPicker id="sale-customer" label="Cliente" value={state.customer} onChange={pickCustomer} initialSearch={lead?.name ?? ''} error={error?.fields.customer} />

        <div className="mt-8 cf-field">
          <span className="cf-label">Co-comprador</span>
          {state.coBuyer || addingCo ? (
            <div>
              <CustomerPicker
                id="sale-cobuyer"
                label="Co-comprador"
                value={state.coBuyer}
                excludeId={state.customer?.id ?? null}
                error={error?.fields.co_buyer}
                onChange={(coBuyer) => onChange({ coBuyer })}
              />
              <button
                type="button"
                className="cf-btn cf-btn--ghost cf-btn--sm mt-2"
                onClick={() => { setAddingCo(false); onChange({ coBuyer: null }); }}
              >
                Quitar co-comprador
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-4 rounded border border-dashed border-forest-900/25 px-4 py-3 text-[13px]">
              <span className="flex-1 text-sage-600">Si compran dos personas (pareja, socios), ambos figuran en el contrato y en el estado de cuenta.</span>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setAddingCo(true)}>Agregar co-comprador</button>
            </div>
          )}
        </div>
      </section>

      <aside className="col-span-12 min-w-0 lg:col-span-5">
        <div className="cf-card" style={{ padding: 22 }}>
          <div className="font-mono text-[10px] uppercase tracking-widest text-sage-600">Vendedor</div>
          <div className="mt-3">
            <SellerSelect value={state.seller} onChange={(seller) => onChange({ seller })} error={error?.fields.seller} />
          </div>
        </div>
      </aside>
    </div>
  );
}
