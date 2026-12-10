import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useSource } from './use-source';
import { ArrowLeft, FileText, MessageCircle, Pencil, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { SplitButton } from '@/components/cf/SplitButton';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { customersAPI, referencesAPI, type CustomerReference } from '@/lib/api/customers';
import { paymentsAPI, schedulesAPI } from '@/lib/api/loans';
import { contractsAPI, type Contract } from '@/lib/api/contracts';
import { auditAPI, type AuditLog } from '@/lib/api/audit';
import { apiFieldErrors } from '@/lib/api/errors';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { useCan } from '@/lib/permissions';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import { simboloMoneda } from '@/lib/utils/currency';
import type { Customer, LoanPayment, LoanSchedule } from '@/types';
import { CUSTOMER_LABELS, EMPLOYMENT_OPTIONS, HOUSING_OPTIONS, MARITAL_OPTIONS, RELATIONSHIP_OPTIONS, labelOf } from '../new/schema';
import { CUSTOMER_STATUS, LOAN_STATUS, amount, diasHasta, edad, fecha, iniciales, money, telRD, waNumber } from '../format';
import {
  ActivityPanel,
  ContractsPanel,
  DocumentsPanel,
  LoansPanel,
  NotesPanel,
  PaymentsPanel,
  SourceGate,
  type CustomerLoan,
} from './tabs';
import { resumenCartera, kpiMontos } from './resumen';
import { totalPorMoneda, formatMontos } from '@/lib/utils/montos';
import ClienteMovil from './ClienteMovil';
import { useIsMobile } from '@/components/layout/useIsMobile';

type Tab = 'loans' | 'payments' | 'docs' | 'contracts' | 'activity' | 'notes';

interface Detail extends Customer {
  in_arrears?: boolean;
  guarantor_of?: { customer_id: string; customer_name: string; loan_id?: string; loan_number?: string; status?: string }[];
}

function Fila({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? 'font-mono tabular-nums' : undefined}>{children}</dd>
    </div>
  );
}

function Rail({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="cf-rail-h">
        <span>{title}</span>
        {action}
      </div>
      {children}
    </section>
  );
}

function scoreKpi(score: number | null | undefined): KpiItem {
  if (!score) return { label: 'Score crediticio', value: '—', hint: 'sin score registrado' };
  return {
    label: 'Score crediticio',
    value: (
      <>
        {score} <span className="cf-kpi__of">/ 850</span>
      </>
    ),
    hint: (
      <span className="cf-score" style={{ '--cf-score': `${Math.max(0, Math.min(100, ((score - 300) / 550) * 100))}%` } as CSSProperties}>
        <span />
      </span>
    ),
  };
}

export default function CustomerDetailPage() {
  const monedaDefecto = useConfig().config.currency;
  const params = useParams();
  const id = params.id as string;
  const can = useCan();
  const movil = useIsMobile();

  const [customer, setCustomer] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('loans');

  const verPrestamos = can('loans.view');
  const verPagos = can('payments.view');
  const verContratos = can('contracts.view');
  const verBitacora = can('settings.audit');

  const cargarCliente = useCallback(async () => {
    try {
      setCustomer((await customersAPI.getCustomer(id)) as Detail);
    } catch (err) {
      setError(apiFieldErrors(err, {}).summary ?? 'No se pudo cargar el cliente.');
    }
  }, [id]);

  useEffect(() => {
    setError(null);
    void cargarCliente();
  }, [cargarCliente]);

  // Cada fuente con su estado: un fallo se ve como error con «Reintentar», no como lista vacía.
  const loansSrc = useSource<CustomerLoan[]>(
    verPrestamos ? async () => (await customersAPI.getCustomerLoans(id)) as unknown as CustomerLoan[] : null,
    [],
    id,
  );
  const loans = loansSrc.data;
  const resumen = useMemo(() => resumenCartera(loans), [loans]);
  const abiertos = resumen.abiertos;
  const loansKey = `${id}:${loansSrc.status}:${loans.map((l) => l.id).join(',')}`;

  const schedulesSrc = useSource<Record<string, LoanSchedule[]>>(
    loansSrc.status === 'ok'
      ? async () =>
          Object.fromEntries(
            await Promise.all(
              abiertos.map(async (l) => [l.id, (await schedulesAPI.getSchedules({ loan: l.id, page_size: 500 })).results ?? []] as const),
            ),
          )
      : null,
    {},
    loansKey,
  );
  const contractsSrc = useSource<Contract[]>(
    verContratos && loansSrc.status === 'ok'
      ? async () => (await Promise.all(loans.map(async (l) => (await contractsAPI.getContracts({ loan: l.id })).results ?? []))).flat()
      : null,
    [],
    loansKey,
  );
  const paymentsSrc = useSource<{ results: LoanPayment[]; count: number }>(
    verPagos
      ? async () => {
          const r = await paymentsAPI.getPayments({ loan__customer: id, page_size: 50 });
          return { results: r.results ?? [], count: r.count ?? 0 };
        }
      : null,
    { results: [], count: 0 },
    id,
  );
  const referencesSrc = useSource<CustomerReference[]>(async () => (await referencesAPI.list(id)) ?? [], [], id);
  const logsSrc = useSource<AuditLog[]>(
    verBitacora ? async () => (await auditAPI.getLogs({ object_id: id, page_size: 30 })).results ?? [] : null,
    [],
    id,
  );
  const payments = paymentsSrc.data.results;
  // Los contratos se piden por préstamo: sin préstamos cargados, manda el estado de los préstamos.
  const contratosStatus = !verContratos ? 'denied' : loansSrc.status !== 'ok' ? loansSrc.status : contractsSrc.status;
  const paymentsTotal = paymentsSrc.data.count;

  /** Abre la ventana al hacer clic (si no, Safari/iOS la bloquea) y le pone el PDF al llegar. */
  const abrirEstadoDeCuenta = async (incluirIncumplidos = false) => {
    const ventana = window.open('', '_blank');
    if (ventana) ventana.opener = null;
    try {
      const blob = await customersAPI.getStatementPdf(id, incluirIncumplidos);
      const url = URL.createObjectURL(blob);
      if (ventana && !ventana.closed) {
        ventana.location.href = url;
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = `estado-de-cuenta-${customer?.customer_id ?? id}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast.info('El navegador no abrió otra pestaña: el estado de cuenta se descargó.');
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      ventana?.close();
      toast.error('No se pudo abrir el estado de cuenta.');
    }
  };

  const kpis = useMemo<KpiItem[]>(() => {
    const { exposicion, pagado, proxima, dias } = resumen;
    const score = customer?.credit_score;
    const conPagos = loans.filter((l) => Number(l.total_paid) > 0).length;

    if (loansSrc.status !== 'ok') {
      const hint =
        loansSrc.status === 'loading' ? 'Cargando…' : loansSrc.status === 'error' ? 'No se pudieron cargar los préstamos' : 'Sin permiso para ver préstamos';
      return [
        { label: 'Exposición actual', value: '—', hint },
        { label: 'Pagado acumulado', value: '—', hint },
        { label: 'Próxima cuota', value: '—', hint },
        { label: 'Puntualidad', value: '—', hint: 'todavía no se mide en CrediFlux' },
        scoreKpi(customer?.credit_score),
      ];
    }
    return [
      {
        label: 'Exposición actual',
        ...kpiMontos(exposicion, monedaDefecto),
        hint: abiertos.length ? `${abiertos.length} ${abiertos.length === 1 ? 'préstamo activo' : 'préstamos activos'}` : 'sin préstamos activos',
      },
      {
        label: 'Pagado acumulado',
        ...kpiMontos(pagado, monedaDefecto),
        hint: paymentsSrc.status === 'ok' && paymentsTotal ? `en ${paymentsTotal} pagos · ${conPagos} ${conPagos === 1 ? 'préstamo' : 'préstamos'}` : undefined,
      },
      proxima
        ? {
            label: 'Próxima cuota',
            currency: simboloMoneda(proxima.currency),
            value: amount(proxima.payment_amount),
            tone: dias < 0 ? 'overdue' : undefined,
            hint: `${fecha(proxima.next_payment_date)} · ${dias < 0 ? `vencida hace ${-dias} ${-dias === 1 ? 'día' : 'días'}` : dias === 0 ? 'hoy' : `en ${dias} ${dias === 1 ? 'día' : 'días'}`}`,
          }
        : { label: 'Próxima cuota', value: '—', hint: 'sin cuotas pendientes' },
      { label: 'Puntualidad', value: '—', hint: 'todavía no se mide en CrediFlux' },
      scoreKpi(score),
    ];
  }, [abiertos, resumen, loans, loansSrc.status, customer?.credit_score, verPagos, paymentsTotal, monedaDefecto]);

  if (error && !customer) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          <div role="alert" className="cf-empty">
            <p className="cf-empty__title">No se pudo abrir el cliente</p>
            <p className="cf-empty__text">{error}</p>
            <div className="cf-empty__actions">
              <Link href="/customers" className="cf-btn cf-btn--secondary">
                Volver a clientes
              </Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (!customer) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy="true">
        <p className="mx-auto max-w-[1400px] py-16 text-center text-[13px] text-sage-600">Cargando cliente…</p>
      </main>
    );
  }

  if (movil) {
    return (
      <ClienteMovil
        customer={customer}
        loans={loans}
        loansStatus={loansSrc.status}
        onRetryLoans={loansSrc.retry}
        resumen={resumen}
        canEdit={can('customers.edit')}
        canCreateLoan={can('loans.create')}
        canStatement={can('customers.statement')}
        onEstadoCuenta={() => void abrirEstadoDeCuenta()}
      />
    );
  }

  // La opción de incluir incumplidos se ofrece salvo que ya se sepa que ningún préstamo lo está.
  const conIncumplidos = loansSrc.status !== 'ok' || loans.some((l) => l.status === 'defaulted');
  const nombre = customer.full_name || `${customer.first_name} ${customer.last_name}`.trim();
  const estado =
    customer.in_arrears && customer.status === 'active'
      ? { label: 'En mora', badge: 'cf-badge--mora' }
      : CUSTOMER_STATUS[customer.status] ?? { label: customer.status, badge: 'cf-badge--inactivo' };
  const oficial = abiertos.find((l) => l.loan_officer_name)?.loan_officer_name;
  const whatsapp = waNumber(customer.alternate_phone || customer.phone);
  // Cuota / ingreso: sólo con las cuotas en la moneda del ingreso (sin ese dato, la por defecto).
  const monedaIngreso = customer.monthly_income_currency ?? monedaDefecto;
  const cuotas = totalPorMoneda(abiertos, (l) => l.currency, (l) => l.payment_amount);
  const cuotaMensual = Number(cuotas[monedaIngreso] ?? 0);
  const cuotasOtraMoneda = Object.fromEntries(Object.entries(cuotas).filter(([c, v]) => c !== monedaIngreso && Number(v) !== 0));
  const ingreso = Number(customer.monthly_income || 0);
  const ratio = ingreso > 0 && cuotaMensual > 0 ? (cuotaMensual / ingreso) * 100 : null;
  // Las cuotas en otra moneda se ven aunque no haya razón (no hay cuotas en la moneda del ingreso).
  const hayOtraMoneda = Object.keys(cuotasOtraMoneda).length > 0;
  const years = edad(customer.date_of_birth);
  const docs = customer.documents ?? [];

  const tabs = [
    { id: 'loans', label: 'Préstamos', count: loansSrc.status === 'ok' ? loans.length : undefined },
    { id: 'payments', label: 'Pagos', count: paymentsSrc.status === 'ok' ? paymentsTotal : undefined },
    { id: 'docs', label: 'Documentos', count: docs.length },
    { id: 'contracts', label: 'Contratos', count: contractsSrc.status === 'ok' ? contractsSrc.data.length : undefined },
    { id: 'activity', label: 'Actividad' },
    { id: 'notes', label: 'Notas' },
  ];

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <Link href="/customers" className="inline-flex items-center gap-1.5 text-[12px] text-sage-600 hover:text-forest-900 transition-colors mb-5">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Clientes
        </Link>

        <header className="cf-client-head cf-rule-b">
          <div className="flex items-end gap-5 min-w-0">
            <span className="cf-avatar cf-avatar--sage cf-client-head__avatar" aria-hidden="true">
              {iniciales(nombre)}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-3 mb-3 font-mono text-[10px] uppercase tracking-widest text-sage-600">
                <span>{customer.customer_id}</span>
                <span className="h-px w-6 bg-forest-900/20" aria-hidden="true" />
                <span>Cliente desde {fecha(customer.created_at)}</span>
              </div>
              <div className="flex items-baseline gap-3 flex-wrap">
                <h1 className="cf-client-head__name">{nombre}</h1>
                {customer.nickname ? <span className="text-[15px] text-sage-600">«{customer.nickname}»</span> : null}
                <span className={`cf-badge ${estado.badge}`}>{estado.label}</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-sage-700">
                <span className="font-mono tabular-nums">{formatDisplayIDNumber(customer.id_number, customer.id_type)}</span>
                {customer.phone ? (
                  <>
                    <span className="text-sage-300" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{telRD(customer.alternate_phone || customer.phone)}</span>
                  </>
                ) : null}
                {customer.city ? (
                  <>
                    <span className="text-sage-300" aria-hidden="true">·</span>
                    <span>{customer.city}</span>
                  </>
                ) : null}
                {oficial ? (
                  <>
                    <span className="text-sage-300" aria-hidden="true">·</span>
                    <span>Oficial: {oficial}</span>
                  </>
                ) : null}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {whatsapp ? (
              <a href={`https://wa.me/${whatsapp}`} target="_blank" rel="noopener noreferrer" className="cf-btn cf-btn--secondary" title="Escribir por WhatsApp">
                <MessageCircle aria-hidden="true" />
                WhatsApp
              </a>
            ) : null}
            {can('customers.statement') ? (
              conIncumplidos ? (
                <SplitButton
                  onClick={() => void abrirEstadoDeCuenta()}
                  menuLabel="Opciones del estado de cuenta"
                  options={[{ label: 'Incluir préstamos en incumplimiento', onSelect: () => void abrirEstadoDeCuenta(true) }]}
                >
                  <FileText aria-hidden="true" />
                  Estado de cuenta
                </SplitButton>
              ) : (
                <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void abrirEstadoDeCuenta()}>
                  <FileText aria-hidden="true" />
                  Estado de cuenta
                </button>
              )
            ) : null}
            {can('customers.edit') ? (
              <Link href={`/customers/${id}/edit`} className="cf-btn cf-btn--secondary">
                <Pencil aria-hidden="true" />
                Editar
              </Link>
            ) : null}
            {can('loans.create') ? (
              <Link href={`/loans/new?customer=${id}`} className="cf-btn cf-btn--primary">
                <Plus aria-hidden="true" />
                Nuevo préstamo
              </Link>
            ) : null}
          </div>
        </header>

        <div className="py-8 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-10 pt-8">
          <section className="lg:col-span-2 min-w-0">
            <div className="max-w-full overflow-x-auto">
              <StatusTabs label="Secciones del cliente" tabs={tabs} value={tab} onChange={(t) => setTab(t as Tab)} />
            </div>
            <div role="tabpanel" aria-label={tabs.find((t) => t.id === tab)?.label} className="pt-6">
              {tab === 'loans'
                ? loansSrc.status !== 'ok' ? (
                    <SourceGate status={loansSrc.status} what="los préstamos" onRetry={loansSrc.retry} denied="Su usuario no tiene permiso para ver préstamos." />
                  ) : (
                    <LoansPanel
                      customerId={id}
                      loans={loans}
                      schedules={schedulesSrc.data}
                      schedulesStatus={schedulesSrc.status}
                      onRetrySchedules={schedulesSrc.retry}
                      canCreateLoan={can('loans.create')}
                      canPay={can('payments.create')}
                    />
                  )
                : null}
              {tab === 'payments'
                ? paymentsSrc.status !== 'ok' ? (
                    <SourceGate status={paymentsSrc.status} what="los pagos" onRetry={paymentsSrc.retry} denied="Su usuario no tiene permiso para ver pagos." />
                  ) : <PaymentsPanel payments={payments} total={paymentsTotal} />
                : null}
              {tab === 'docs' ? (
                <DocumentsPanel customerId={id} documents={docs} canUpload={can('customers.edit')} onUploaded={() => void cargarCliente()} />
              ) : null}
              {tab === 'contracts'
                ? contratosStatus !== 'ok' ? (
                    <SourceGate
                      status={contratosStatus}
                      what="los contratos"
                      onRetry={loansSrc.status === 'error' ? loansSrc.retry : contractsSrc.retry}
                      denied="Su usuario no tiene permiso para ver contratos."
                    />
                  ) : <ContractsPanel contracts={contractsSrc.data} />
                : null}
              {tab === 'activity'
                ? logsSrc.status !== 'ok' ? (
                    <SourceGate status={logsSrc.status} what="la actividad" onRetry={logsSrc.retry} denied="La bitácora la ven quienes tienen acceso a auditoría." />
                  ) : <ActivityPanel logs={logsSrc.data} labels={CUSTOMER_LABELS} />
                : null}
              {tab === 'notes' ? (
                <NotesPanel
                  customerId={id}
                  notes={customer.notes ?? ''}
                  canEdit={can('customers.edit')}
                  onSaved={(notes) => setCustomer((c) => (c ? { ...c, notes } : c))}
                />
              ) : null}
            </div>
          </section>

          <aside className="space-y-9 min-w-0">
            <Rail
              title="Datos personales"
              action={can('customers.edit') ? <Link href={`/customers/${id}/edit`}>Editar</Link> : undefined}
            >
              <dl className="cf-dl">
                <Fila label="Cédula" mono>
                  {formatDisplayIDNumber(customer.id_number, customer.id_type)}
                </Fila>
                {customer.date_of_birth ? (
                  <Fila label="Nacimiento">
                    <span className="font-mono">{fecha(customer.date_of_birth)}</span>
                    {years !== null ? <span className="text-sage-600"> · {years} años</span> : null}
                  </Fila>
                ) : null}
                {customer.marital_status ? <Fila label="Estado civil">{labelOf(MARITAL_OPTIONS, customer.marital_status)}</Fila> : null}
                {customer.alternate_phone ? <Fila label="Celular" mono>{telRD(customer.alternate_phone)}</Fila> : null}
                {customer.phone ? <Fila label="Teléfono" mono>{telRD(customer.phone)}</Fila> : null}
                {customer.email ? (
                  <Fila label="Correo">
                    <span className="break-all">{customer.email}</span>
                  </Fila>
                ) : null}
                <Fila label="Dirección">
                  {[customer.address_line1, customer.sector, customer.city].filter(Boolean).join(', ') || '—'}
                </Fila>
              </dl>
            </Rail>

            <Rail title="Laboral y capacidad">
              <dl className="cf-dl">
                {customer.occupation ? <Fila label="Ocupación">{customer.occupation}</Fila> : null}
                {customer.employer_name ? <Fila label="Empleador">{customer.employer_name}</Fila> : null}
                {customer.employment_status ? (
                  <Fila label="Situación">{labelOf(EMPLOYMENT_OPTIONS, customer.employment_status)}</Fila>
                ) : null}
                {customer.supervisor_name ? <Fila label="Supervisor">{customer.supervisor_name}</Fila> : null}
                {customer.housing_type ? <Fila label="Vivienda">{labelOf(HOUSING_OPTIONS, customer.housing_type)}</Fila> : null}
                <Fila label="Ingreso mensual" mono>
                  {ingreso > 0 ? money(ingreso, monedaIngreso, 0) : '—'}
                </Fila>
              </dl>
              {ratio !== null || hayOtraMoneda ? (
                <div className="mt-4">
                  {ratio !== null ? (
                    <>
                      <div className="flex justify-between text-[11px] mb-1.5">
                        <span className="text-sage-600">Cuota / ingreso</span>
                        <span className="font-mono font-medium tabular-nums text-forest-700">{ratio.toLocaleString('es-DO', { maximumFractionDigits: 1 })}%</span>
                      </div>
                      <div className="cf-meter" aria-hidden="true">
                        <span style={{ width: `${Math.min(100, ratio)}%` }} />
                      </div>
                    </>
                  ) : null}
                  <p className="mt-1.5 text-[11px] text-sage-600">
                    Cuotas de préstamos activos:{' '}
                    {cuotaMensual > 0 ? (
                      <span className="font-mono tabular-nums">{money(cuotaMensual, monedaIngreso, 0)}</span>
                    ) : null}
                    {hayOtraMoneda ? (
                      <span className="font-mono tabular-nums">
                        {cuotaMensual > 0 ? ' + ' : ''}
                        {formatMontos(cuotasOtraMoneda, monedaDefecto)} en otra moneda
                      </span>
                    ) : null}
                  </p>
                </div>
              ) : null}
            </Rail>

            {customer.guarantor_of?.length ? (
              <Rail title="Garante de otros clientes">
                {customer.guarantor_of.map((g) => {
                  const st = g.status ? LOAN_STATUS[g.status] : undefined;
                  return (
                    <Link
                      key={`${g.customer_id}-${g.loan_id ?? ''}`}
                      href={g.loan_id ? `/loans/${g.loan_id}` : `/customers/${g.customer_id}`}
                      className="cf-guarantee"
                    >
                      <span className="cf-avatar cf-avatar--md cf-avatar--sage" aria-hidden="true">
                        {iniciales(g.customer_name)}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-[13px] font-medium">{g.customer_name}</span>
                        {g.loan_number ? <span className="block font-mono text-[10px] text-sage-600">{g.loan_number}</span> : null}
                      </span>
                      {st ? <span className={`cf-badge ${st.badge}`}>{st.label}</span> : null}
                    </Link>
                  );
                })}
              </Rail>
            ) : null}

            <Rail title="Referencias">
              <SourceGate compact status={referencesSrc.status} what="las referencias" onRetry={referencesSrc.retry} denied="" />
              {referencesSrc.status !== 'ok' ? null : referencesSrc.data.length ? (
                <dl className="cf-dl">
                  {referencesSrc.data.map((r) => (
                    <Fila key={r.id} label={r.full_name}>
                      <span className="text-sage-600">{labelOf(RELATIONSHIP_OPTIONS, r.relationship) || r.relationship_display} · </span>
                      <span className="font-mono">{telRD(r.phone)}</span>
                    </Fila>
                  ))}
                </dl>
              ) : (
                <p className="pt-3 text-[12px] text-sage-600">Sin referencias registradas.</p>
              )}
            </Rail>

            <Rail title="Sistema">
              <dl className="cf-dl">
                <Fila label="Registrado" mono>
                  {fecha(customer.created_at)}
                </Fila>
                <Fila label="Actualizado" mono>
                  {fecha(customer.updated_at)}
                </Fila>
              </dl>
            </Rail>
          </aside>
        </div>
      </div>
    </main>
  );
}
