import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileSignature, RotateCw } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { customersAPI, type CustomerListItem, type GuaranteedLoan } from '@/lib/api/customers';
import type { Customer } from '@/types';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';
import type { LoanDraft } from '../schema';
import { GroupError, SecHead, fieldA11y, iniciales } from './ui';

/** Ficha del cliente (GET /customers/:id/) con la mora y las garantías que da. */
export type CustomerProfile = Customer & { in_arrears?: boolean; guarantor_of?: GuaranteedLoan[] };

export interface ProfileState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  data: CustomerProfile | null;
  retry: () => void;
}

const LOAN_STATUS: Record<string, string> = {
  pending: 'pendiente',
  approved: 'aprobado',
  active: 'al día',
  defaulted: 'en mora',
  paid: 'saldado',
  written_off: 'castigado',
  rejected: 'rechazado',
};

function Estado({ c }: { c: Pick<CustomerListItem, 'status' | 'in_arrears'> }) {
  if (c.status === 'blacklisted') return <span className="cf-badge cf-badge--vencido">Lista negra</span>;
  if (c.in_arrears) return <span className="cf-badge cf-badge--mora">En mora</span>;
  if (c.status === 'inactive') return <span className="cf-badge cf-badge--inactivo">Inactivo</span>;
  return <span className="cf-badge cf-badge--activo">Activo</span>;
}

interface Props {
  draft: LoanDraft;
  errors: Record<string, string>;
  profile: ProfileState;
  fromContract: boolean;
  /** Aviso sobre el cliente (p. ej. el del borrador ya no existe). */
  notice?: string | null;
  onSelect: (c: { id: string; full_name: string }) => void;
  onClear: () => void;
}

export function Cliente({ draft, errors, profile, fromContract, notice, onSelect, onClear }: Props) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CustomerListItem[]>([]);
  const [searching, setSearching] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [intento, setIntento] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    const mine = ++seq.current;
    if (term.length < 2) {
      setResults([]);
      setSearching('idle');
      return;
    }
    setSearching('loading');
    const t = window.setTimeout(() => {
      customersAPI.getCustomers({ search: term, page_size: 8 }).then(
        (r) => {
          if (mine !== seq.current) return;
          setResults(r.results ?? []);
          setSearching('ok');
        },
        () => mine === seq.current && setSearching('error'),
      );
    }, 300);
    return () => window.clearTimeout(t);
  }, [q, intento]);

  const p = profile.data;
  const nombre = p?.full_name || draft.customer_name;
  const avisos: string[] = [];
  if (p) {
    if (p.status === 'blacklisted') avisos.push('Está en lista negra.');
    if (p.in_arrears) avisos.push('Tiene un préstamo en mora.');
    if (p.status === 'inactive') avisos.push('El cliente está inactivo.');
    if (p.active_loans > 0) avisos.push(`Ya tiene ${p.active_loans} préstamo${p.active_loans === 1 ? '' : 's'} vigente${p.active_loans === 1 ? '' : 's'}.`);
    for (const g of p.guarantor_of ?? []) {
      avisos.push(`Es garante de ${g.customer_name}${g.loan_number ? ` · ${g.loan_number}` : ''}${g.status ? ` · ${LOAN_STATUS[g.status] ?? g.status}` : ''}.`);
    }
  }

  return (
    <div>
      <SecHead n={1} title="Cliente" desc="Busca por nombre, cédula, correo o teléfono. Si no existe, regístralo primero con la consulta al padrón." />

      {fromContract ? (
        <div className="record mb-6 flex items-start gap-2 text-[13px]">
          <FileSignature aria-hidden="true" className="h-4 w-4 mt-0.5 shrink-0 text-forest-700" />
          <span>Vas a generar el contrato junto con la solicitud.</span>
        </div>
      ) : null}

      {notice ? (
        <p role="status" className="record mb-6 text-[13px]">
          {notice}
        </p>
      ) : null}

      {draft.customer ? (
        <>
        <div
          id="customer"
          tabIndex={-1}
          className="opt"
          style={{ cursor: 'default' }}
          aria-label="Cliente elegido"
          aria-invalid={errors.customer ? true : undefined}
          aria-describedby={errors.customer ? 'customer-error' : undefined}
        >
          <div className="flex items-center gap-4">
            <span className="cf-avatar cf-avatar--md cf-avatar--sage">{iniciales(nombre || '?')}</span>
            <div className="flex-1 min-w-0">
              <div className="opt__title truncate">{nombre || 'Cliente elegido'}</div>
              {p ? (
                <div className="opt__desc cf-mono truncate">
                  {[p.id_number, p.phone, p.customer_id].filter(Boolean).join(' · ')}
                </div>
              ) : null}
            </div>
            {p ? <Estado c={{ status: p.status, in_arrears: !!p.in_arrears }} /> : null}
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={onClear}>
              Cambiar
            </button>
          </div>
        </div>
        <GroupError id="customer" error={errors.customer} />
        </>
      ) : (
        <>
          <div className="cf-field">
            <label className="cf-label" htmlFor="customer">
              Buscar cliente
            </label>
            <input
              {...fieldA11y('customer', errors.customer)}
              className="cf-input"
              autoComplete="off"
              value={q}
              placeholder="Nombre, cédula, correo o teléfono"
              onChange={(e) => setQ(e.target.value)}
            />
            <GroupError id="customer" error={errors.customer} />
          </div>
          <div className="mt-4 space-y-2" role="radiogroup" aria-label="Resultados">
            {searching === 'loading' ? <p className="text-[12px] text-sage-600" aria-live="polite">Buscando…</p> : null}
            {searching === 'error' ? (
              <p role="alert" className="text-[12px] text-sage-700">
                No se pudo buscar.{' '}
                <button type="button" className="underline" onClick={() => setIntento((n) => n + 1)}>
                  Reintentar
                </button>
              </p>
            ) : null}
            {searching === 'ok' && results.length === 0 ? <p className="text-[12px] text-sage-600">Ningún cliente coincide con «{q.trim()}».</p> : null}
            {results.map((c) => (
              <label key={c.id} className="opt">
                <input type="radio" name="customer" value={c.id} onChange={() => onSelect({ id: c.id, full_name: c.full_name })} />
                <div className="flex items-center gap-4">
                  <span className="cf-avatar cf-avatar--md">{iniciales(c.full_name)}</span>
                  <div className="flex-1 min-w-0">
                    <div className="opt__title truncate">{c.full_name}</div>
                    <div className="opt__desc cf-mono truncate">{[c.id_number, c.phone, c.customer_id].filter(Boolean).join(' · ')}</div>
                  </div>
                  <Estado c={c} />
                </div>
              </label>
            ))}
          </div>
          <Link
            href="/customers/new"
            className="inline-flex items-center gap-1.5 mt-4 text-[13px] text-forest-900 underline decoration-forest-900/25 underline-offset-4"
          >
            Registrar cliente nuevo →
          </Link>
        </>
      )}

      {draft.customer ? (
        <div className="mt-8">
          <div className="rail-h">
            <span>{nombre ? `${nombre.split(' ').slice(0, 2).join(' ')} · ` : ''}perfil de crédito</span>
            <Link href={`/customers/${draft.customer}`}>Ver perfil</Link>
          </div>
          {profile.status === 'loading' ? (
            <p className="pt-3 text-[12px] text-sage-600" aria-live="polite">
              Cargando el perfil…
            </p>
          ) : profile.status === 'error' ? (
            <p role="alert" className="pt-3 text-[12px] text-sage-700 flex items-center gap-2">
              No se pudo cargar el perfil del cliente.
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={profile.retry}>
                <RotateCw aria-hidden="true" /> Reintentar
              </button>
            </p>
          ) : p ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 border-b border-forest-900/[0.08]">
                <div className="py-4 pr-4 cf-rule-r min-w-0">
                  <div className="cf-eyebrow">Ingreso mensual</div>
                  <div className="mt-1.5 font-mono text-[17px] font-medium truncate">
                    {p.monthly_income ? formatMoney(p.monthly_income, `${simboloMoneda(p.monthly_income_currency ?? 'DOP')} `, 0) : '—'}
                  </div>
                </div>
                <div className="py-4 px-4 sm:cf-rule-r min-w-0">
                  <div className="cf-eyebrow">Score</div>
                  <div className="mt-1.5 font-mono text-[17px] font-medium">
                    {p.credit_score ?? '—'} {p.credit_score ? <span className="text-[12px] text-sage-500">/ 850</span> : null}
                  </div>
                </div>
                <div className="py-4 pr-4 sm:px-4 cf-rule-r min-w-0">
                  <div className="cf-eyebrow">Préstamos activos</div>
                  <div className="mt-1.5 font-mono text-[17px] font-medium">{p.active_loans ?? 0}</div>
                </div>
                <div className="py-4 px-4 min-w-0">
                  <div className="cf-eyebrow">Historial</div>
                  <div className="mt-1.5 font-mono text-[17px] font-medium">
                    {Math.max(0, (p.total_loans ?? 0) - (p.active_loans ?? 0))} anterior{(p.total_loans ?? 0) - (p.active_loans ?? 0) === 1 ? '' : 'es'}
                  </div>
                </div>
              </div>
              {avisos.length ? (
                <ul className="mt-3 space-y-1.5" aria-label="Avisos del cliente">
                  {avisos.map((a) => (
                    <li key={a} className="flex items-start gap-2 text-[12px] text-forest-900">
                      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 mt-0.5 shrink-0 text-flame-600" />
                      {a}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-[12px] text-sage-600">Sin alertas: no está en mora, ni en lista negra, ni como garante de otro cliente.</p>
              )}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
