import Link from '@/lib/navigation/link';
import { MBar, MEstado, MIniciales, MKpi, MKpis, MRow, MSection } from '@/components/mobile';
import type { Customer } from '@/types';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import { LOAN_TYPE_LABEL, loanBadge } from '@/app/loans/format';
import { amount, fecha, money, telRD } from '../format';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { simboloMoneda } from '@/lib/utils/currency';
import { kpiMontos, type ResumenCartera } from './resumen';
import type { SourceStatus } from './use-source';
import { INTEREST_TYPE, type CustomerLoan } from './tabs';

export interface ClienteDetalle extends Customer {
  in_arrears?: boolean;
  guarantor_of?: { customer_id: string; customer_name: string; loan_id?: string; loan_number?: string; status?: string }[];
}

export interface ClienteMovilProps {
  customer: ClienteDetalle;
  loans: CustomerLoan[];
  loansStatus: SourceStatus;
  onRetryLoans: () => void;
  /** Lo mismo que calcula la ficha de escritorio para sus KPIs. */
  resumen: ResumenCartera;
  canEdit: boolean;
  canCreateLoan: boolean;
  canStatement: boolean;
  onEstadoCuenta: () => void;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** «ene 2025» a partir de un ISO; vacío si no se puede leer. */
function mesAnio(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})/.exec(iso ?? '');
  return m ? `${MESES[Number(m[2]) - 1] ?? ''} ${m[1]}`.trim() : '';
}

const dias = (n: number) => `${n} ${n === 1 ? 'día' : 'días'}`;

function Rd({ n, moneda }: { n: number | string; moneda: string }) {
  return <><span className="m-kpi__c">{simboloMoneda(moneda)}</span>{amount(n)}</>;
}

function Dato({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="m-dato">
      <span className="m-dato__l">{label}</span>
      <span className={mono ? 'm-dato__v m-dato__v--mono' : 'm-dato__v'}>{children}</span>
    </div>
  );
}

function estadoPrestamo(l: CustomerLoan) {
  const { label } = loanBadge(l);
  const tono = l.in_arrears ? 'mora' : l.status === 'active' ? 'ok' : l.status === 'pending' || l.status === 'approved' ? 'info' : 'neutro';
  return <MEstado tono={tono}>{label}</MEstado>;
}

/** Ficha del cliente en teléfono: contacto directo, KPIs, préstamos y datos. Los números los calcula la página. */
export default function ClienteMovil({ customer, loans, loansStatus, onRetryLoans, resumen, canEdit, canCreateLoan, canStatement, onEstadoCuenta }: ClienteMovilProps) {
  const nombre = customer.full_name || `${customer.first_name} ${customer.last_name}`.trim();
  const telefono = customer.alternate_phone || customer.phone;
  const digitos = (telefono ?? '').replace(/\D/g, '');
  const wa = digitos.length === 10 ? `1${digitos}` : digitos;
  const desde = mesAnio(customer.created_at);
  const monedaDefecto = useConfig().config.currency;
  const { exposicion, proxima, dias: diasProx } = resumen;
  const debe = kpiMontos(exposicion, monedaDefecto);
  const score = customer.credit_score;
  const ok = loansStatus === 'ok';
  const nota = loansStatus === 'loading' ? 'Cargando…' : loansStatus === 'error' ? 'No se pudo cargar' : 'Sin permiso';
  const trabajo = [customer.employer_name, customer.occupation].filter(Boolean).join(' · ');
  const direccion = [customer.address_line1, customer.sector, customer.city].filter(Boolean).join(', ');

  return (
    <main className="cf-root cf-screen px-4 pb-8 pt-4">
      <Link href="/customers" className="m-volver">‹ Clientes</Link>

      <div className="m-cliente-h">
        <MIniciales nombre={nombre} grande />
        <div className="min-w-0">
          <div className="m-eyebrow">{customer.customer_id}{desde ? ` · desde ${desde}` : ''}</div>
          <h1 className="m-cliente-h__n">{nombre}</h1>
          <div className="m-cliente-h__d">
            {customer.nickname ? `«${customer.nickname}» · ` : ''}
            <span className="font-mono">{formatDisplayIDNumber(customer.id_number, customer.id_type)}</span>
          </div>
        </div>
      </div>

      {wa ? (
        <div className="m-contacto">
          <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className="m-btn m-btn--sec">WhatsApp</a>
          <a href={`tel:${digitos}`} className="m-btn m-btn--sec">Llamar</a>
        </div>
      ) : null}

      <div className="mt-6">
        <MKpis>
          <MKpi etiqueta="Debe" valor={ok ? <>{debe.currency ? <span className="m-kpi__c">{debe.currency}</span> : null}{debe.value}</> : '—'} nota={ok ? undefined : nota} />
          {ok && proxima ? (
            <MKpi
              etiqueta="Próxima cuota"
              valor={<Rd n={proxima.payment_amount} moneda={proxima.currency} />}
              tono={diasProx < 0 ? 'alerta' : 'normal'}
              nota={`${fecha(proxima.next_payment_date)} · ${diasProx < 0 ? `vencida hace ${dias(-diasProx)}` : diasProx === 0 ? 'hoy' : `en ${dias(diasProx)}`}`}
            />
          ) : (
            <MKpi etiqueta="Próxima cuota" valor="—" nota={ok ? 'sin cuotas pendientes' : nota} />
          )}
          <MKpi etiqueta="Puntualidad" valor="—" nota="todavía no se mide en CrediFlux" />
          {score ? <MKpi etiqueta="Score" valor={score} nota="de 850" /> : <MKpi etiqueta="Score" valor="—" nota="sin score registrado" />}
        </MKpis>
      </div>

      <MSection titulo="Préstamos">
        {loansStatus === 'error' ? (
          <div role="alert" className="m-lista-vacio">
            <p>No se pudieron cargar los préstamos.</p>
            <button type="button" className="m-mas__b mt-3" onClick={onRetryLoans}>Reintentar</button>
          </div>
        ) : loansStatus === 'denied' ? (
          <p className="m-lista-vacio">Su usuario no tiene permiso para ver préstamos.</p>
        ) : loansStatus === 'loading' ? (
          <p className="m-lista-vacio" aria-live="polite">Cargando préstamos…</p>
        ) : loans.length === 0 ? (
          <p className="m-lista-vacio">Este cliente no tiene préstamos.</p>
        ) : (
          loans.map((l) => {
            const total = l.total_installments || 0;
            const pagadas = l.paid_installments || 0;
            const pct = total ? Math.round((pagadas / total) * 100) : 0;
            const tipo = LOAN_TYPE_LABEL[l.loan_type] ?? l.loan_type;
            const tasa = `${INTEREST_TYPE[l.interest_type] ?? l.interest_type} ${Number(l.interest_rate).toLocaleString('es-DO', { maximumFractionDigits: 2 })}%`;
            return (
              <Link key={l.id} href={`/loans/${l.id}`} className="m-prest">
                <span className="m-prest__h">
                  <span className="font-mono">{l.loan_number}</span>
                  {estadoPrestamo(l)}
                </span>
                <span className="m-prest__d">
                  {tipo}{total ? ` · ${total} × ${money(l.payment_amount, l.currency)}` : ''} · {tasa}
                </span>
                {total ? (
                  <>
                    <span className="m-prest__av"><span>{pagadas} de {total} pagadas</span><span>{pct}%</span></span>
                    <MBar pct={pct} />
                  </>
                ) : null}
              </Link>
            );
          })
        )}
      </MSection>

      <MSection titulo="Datos" accion={canEdit ? { label: 'Editar', href: `/customers/${customer.id}/edit` } : undefined}>
        {telefono ? <Dato label="Celular" mono>{telRD(telefono)}</Dato> : null}
        {trabajo ? <Dato label="Trabaja en">{trabajo}</Dato> : null}
        <Dato label="Dirección">{direccion || '—'}</Dato>
      </MSection>

      {customer.guarantor_of?.length ? (
        <MSection titulo="Es garante de">
          {customer.guarantor_of.map((g) => (
            <MRow
              key={`${g.customer_id}-${g.loan_id ?? ''}`}
              href={g.loan_id ? `/loans/${g.loan_id}` : `/customers/${g.customer_id}`}
              titulo={g.customer_name}
              detalle={g.loan_number}
            />
          ))}
        </MSection>
      ) : null}

      <div className="m-acciones">
        {canStatement ? <button type="button" className="m-btn m-btn--sec" onClick={onEstadoCuenta}>Estado de cuenta</button> : null}
        {canCreateLoan ? <Link href={`/loans/new?customer=${customer.id}`} className="m-btn">Nuevo préstamo</Link> : null}
      </div>
    </main>
  );
}
