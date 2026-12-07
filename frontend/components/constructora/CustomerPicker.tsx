import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { customersAPI } from '@/lib/api/customers';
import { constructoraError, forbiddenMessage } from '@/lib/constructora/errors';
import Link from '@/lib/navigation/link';
import type { PickedCustomer } from '@/lib/constructora/sale-wizard';

interface CustomerPickerProps {
  value: PickedCustomer | null;
  onChange: (customer: PickedCustomer | null) => void;
  /** Texto del campo y de los avisos («Cliente», «Co-comprador»). */
  label: string;
  id: string;
  /** Un cliente que no se puede elegir (el comprador, en el co-comprador). */
  excludeId?: string | null;
  /** Texto con el que arranca la búsqueda (el nombre del prospecto). */
  initialSearch?: string;
  /** Mensaje del servidor sobre este campo (un 400 al confirmar la venta). */
  error?: string;
}

/**
 * Busca clientes en el servidor (300 ms de espera después de teclear). Un cliente nuevo no se da
 * de alta aquí: «Crear cliente» abre el formulario de clientes en otra pestaña.
 */
export function CustomerPicker({ value, onChange, label, id, excludeId, initialSearch = '', error }: CustomerPickerProps) {
  const [search, setSearch] = useState(initialSearch);
  const term = useDebouncedValue(search.trim(), 300);
  const query = useQuery({
    queryKey: ['customers', 'picker', term],
    queryFn: () => customersAPI.getCustomers({ search: term, page_size: 8 }, { skipForbiddenRedirect: true }),
    enabled: !value && term.length >= 2,
    staleTime: 30_000,
  });
  const results = (query.data?.results ?? []).filter((c) => c.id !== excludeId);

  if (value) {
    return (
      <div>
        <div className="flex items-center gap-4 rounded border border-forest-700/40 bg-forest-50 px-4 py-3" aria-label={label}>
          <span className="flex-1">
            <span className="block text-[14px] font-medium text-forest-900">{value.name}</span>
            <span className="block text-[12px] text-sage-600">{label}</span>
          </span>
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => onChange(null)}>Cambiar</button>
        </div>
        {error && <p className="cf-error mt-1" role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <div>
      <label className="cf-label" htmlFor={id}>{label}</label>
      <input
        id={id}
        type="search"
        className="cf-input cf-input--large"
        placeholder="Nombre, cédula o pasaporte"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        autoComplete="off"
      />
      {error && <p className="cf-error mt-1" role="alert">{error}</p>}
      {term.length >= 2 && (
        <div className="mt-2 rounded border border-forest-900/10 bg-white" role="listbox" aria-label={`Resultados de ${label}`}>
          {query.isLoading && <p className="px-4 py-3 text-[13px] text-sage-600" role="status">Buscando…</p>}
          {query.error && <p className="px-4 py-3 text-[13px] text-flame-700" role="alert">{forbiddenMessage(query.error, 'customers.view', 'los clientes') ?? constructoraError(query.error, 'No se pudo buscar.')}</p>}
          {!query.isLoading && !query.error && results.length === 0 && (
            <p className="px-4 py-3 text-[13px] text-sage-600">Ningún cliente coincide con «{term}».</p>
          )}
          {results.map((c) => (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={false}
              className="block w-full border-b border-forest-900/[0.06] px-4 py-2.5 text-left last:border-b-0 hover:bg-forest-50"
              onClick={() => onChange({ id: c.id, name: c.full_name })}
            >
              <span className="block text-[14px] text-forest-900">{c.full_name}</span>
              <span className="cf-table__sub cf-mono">{[c.id_number, c.phone].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
        </div>
      )}
      <p className="mt-2 text-[12px] text-sage-600">
        ¿No está?{' '}
        <Link href="/customers/new" target="_blank" rel="noopener noreferrer" className="underline hover:text-forest-900">Crear cliente</Link>
        {' '}y vuelve a buscarlo.
      </p>
    </div>
  );
}
