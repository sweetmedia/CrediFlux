import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, BadgePercent, Check, FileText, Receipt, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { SplitButton } from '@/components/cf/SplitButton';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { VoidLateFeeWaiverDialog, WaiveLateFeeDialog, cuotasConMora } from '@/components/loans/WaiveLateFeeDialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { guarantorsAPI, loansAPI, type LoanGuarantor } from '@/lib/api/loans';
import { auditAPI, type AuditLog } from '@/lib/api/audit';
import { billingAPI } from '@/lib/api/billing';
import type { Invoice } from '@/types/billing';
import { apiFieldErrors } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { simboloMoneda } from '@/lib/utils/currency';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import type { LateFeeWaiver, Loan, LoanPayment } from '@/types';
import { useSource } from '../../customers/[id]/use-source';
import { SourceGate } from '../../customers/[id]/tabs';
import { LOAN_LABELS } from '../new/schema';
import { FREQUENCY_LABEL, LOAN_TYPE_LABEL, METHOD_DESC, amount, cuandoVence, diasHasta, fecha, loanBadge, money, tasa } from '../format';
import { ActivityPanel, AmortizationPanel, ComprobantesPanel, DocumentsPanel, GuaranteesPanel, PaymentsPanel, WaiversPanel } from './tabs';
import PrestamoMovil, { type AccionPrestamo, type PrestamoDetalle } from './PrestamoMovil';

type Tab = 'amort' | 'pays' | 'guar' | 'docs' | 'act';
type Accion = AccionPrestamo;

type LoanDetail = PrestamoDetalle;

const ABIERTO = ['active', 'defaulted'];

/** Mensaje en español de un error de approve/reject/disburse (`{error}` o campos DRF). */
function mensajeDe(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: unknown } } | null)?.response?.data as Record<string, unknown> | undefined;
  if (data && typeof data.error === 'string' && data.error.trim()) return data.error;
  return apiFieldErrors(err, LOAN_LABELS).summary ?? fallback;
}

function Fila({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? 'font-mono tabular-nums' : undefined}>{children}</dd>
    </div>
  );
}

function Rail({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <div className="cf-rail-h">
        <span>{title}</span>
      </div>
      {children}
    </section>
  );
}

export default function LoanDetailPage() {
  const params = useParams();
  const id = params.id as string;
  const can = useCan();
  const movil = useIsMobile();

  const [loan, setLoan] = useState<LoanDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('amort');
  const [accion, setAccion] = useState<Accion | null>(null);
  const [motivo, setMotivo] = useState('');
  const [accionError, setAccionError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [condonar, setCondonar] = useState(false);
  const [anular, setAnular] = useState<LateFeeWaiver | null>(null);

  const cargar = useCallback(async () => {
    try {
      setLoan((await loansAPI.getLoan(id)) as unknown as LoanDetail);
      setLoadError(null);
    } catch (err) {
      setLoadError(apiFieldErrors(err, {}).summary ?? 'No se pudo cargar el préstamo.');
    }
  }, [id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const key = `${id}:${version}`;
  const paymentsSrc = useSource<LoanPayment[]>(can('payments.view') ? async () => (await loansAPI.getLoanPayments(id)) ?? [] : null, [], key);
  const invoicesSrc = useSource<{ items: Invoice[]; total: number }>(
    can('billing.view')
      ? async () => {
          // 500 es el máximo que admite la API por página; si hay más, el panel dice cuántos muestra.
          const [cobros, reversos] = await Promise.all([
            billingAPI.getInvoices({ loan: id, origin: 'cobro', page_size: 500 }),
            billingAPI.getInvoices({ loan: id, origin: 'reverso', page_size: 500 }),
          ]);
          const items = [...(cobros.results ?? []), ...(reversos.results ?? [])];
          return { items, total: Math.max(items.length, (cobros.count ?? 0) + (reversos.count ?? 0)) };
        }
      : null,
    { items: [], total: 0 },
    key,
  );
  const guarantorsSrc = useSource<LoanGuarantor[]>(async () => guarantorsAPI.list(id), [], key);
  const logsSrc = useSource<AuditLog[]>(
    can('settings.audit') ? async () => (await auditAPI.getLogs({ object_id: id, page_size: 30 })).results ?? [] : null,
    [],
    key,
  );

  const schedules = useMemo(() => loan?.payment_schedules ?? [], [loan]);
  // Condonaciones (vigentes y anuladas): sólo hay desde que existen cuotas.
  const waiversSrc = useSource<LateFeeWaiver[]>(schedules.length ? async () => (await loansAPI.getLateFeeWaivers(id)) ?? [] : null, [], key);
  const conMora = useMemo(() => cuotasConMora(schedules), [schedules]);
  const cuotaDe = useMemo(() => Object.fromEntries(schedules.map((s) => [s.id, s.installment_number])), [schedules]);

  const ejecutar = async (tipo: Accion): Promise<boolean> => {
    if (!loan) return true;
    setAccionError(null);
    const textos = {
      approve: ['Préstamo aprobado', 'No se pudo aprobar el préstamo.'],
      reject: ['Préstamo rechazado', 'No se pudo rechazar el préstamo.'],
      disburse: ['Préstamo desembolsado', 'No se pudo desembolsar el préstamo.'],
    } as const;
    try {
      if (tipo === 'approve') await loansAPI.approveLoan(loan.id);
      if (tipo === 'reject') await loansAPI.rejectLoan(loan.id, motivo.trim());
      if (tipo === 'disburse') await loansAPI.disburseLoan(loan.id);
      toast.success(textos[tipo][0]);
      setMotivo('');
      await cargar();
      setVersion((v) => v + 1);
    } catch (err) {
      setAccionError(mensajeDe(err, textos[tipo][1]));
    }
    return true;
  };

  /** Tras condonar o anular: préstamo (KPI y cronograma), condonaciones y actividad. */
  const refrescar = async () => {
    await cargar();
    setVersion((v) => v + 1);
  };

  const descargarTabla = async (formato?: 'carta' | 'ticket') => {
    try {
      await (formato ? loansAPI.downloadBalanceReport(id, formato) : loansAPI.downloadBalanceReport(id));
    } catch {
      toast.error('No se pudo descargar el balance de cuotas.');
    }
  };

  const imprimir = async (que: 'amortizacion' | 'intimacion' | 'desembolso') => {
    try {
      if (que === 'amortizacion') await loansAPI.downloadAmortization(id);
      else if (que === 'intimacion') await loansAPI.downloadIntimacion(id);
      else await loansAPI.downloadDisbursementTicket(id);
    } catch {
      toast.error(
        que === 'amortizacion'
          ? 'No se pudo descargar la tabla de amortización.'
          : que === 'intimacion'
            ? 'No se pudo descargar la intimación.'
            : 'No se pudo descargar el comprobante de desembolso.',
      );
    }
  };

  if (loadError && !loan) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          <div role="alert" className="cf-empty">
            <p className="cf-empty__title">No se pudo abrir el préstamo</p>
            <p className="cf-empty__text">{loadError}</p>
            <div className="cf-empty__actions">
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void cargar()}>
                Reintentar
              </button>
              <Link href="/loans" className="cf-btn cf-btn--ghost">
                Volver a préstamos
              </Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (!loan) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy="true">
        <p className="mx-auto max-w-[1400px] py-16 text-center text-[13px] text-sage-600">Cargando préstamo…</p>
      </main>
    );
  }

  const badge = loanBadge(loan, true);
  const tipo = LOAN_TYPE_LABEL[loan.loan_type] ?? loan.loan_type;
  const contrato = loan.contract ?? null;
  const firmadoCliente = Boolean(contrato?.customer_signed_at ?? loan.contract_is_signed);
  const total = schedules.length;
  const pagadas = schedules.filter((s) => s.status === 'paid').length;
  const proxima = [...schedules]
    .sort((a, b) => a.installment_number - b.installment_number)
    .find((s) => s.status !== 'paid' && s.status !== 'written_off');
  const avance = total ? Math.round((pagadas / total) * 100) : 0;
  const desembolsado = ABIERTO.includes(loan.status) || loan.status === 'paid' || loan.status === 'written_off';
  const docs = (contrato ? 1 : 0) + (total ? 1 : 0);
  const cliente = loan.customer_details;
  const nombre = loan.customer_name;

  const kpis: KpiItem[] = [
    {
      label: 'Balance pendiente',
      currency: simboloMoneda(loan.currency),
      value: desembolsado ? amount(loan.outstanding_balance) : '—',
      hint: desembolsado ? (
        <>
          de <span className="cf-kpi__delta-val">{amount(loan.total_amount)}</span> a pagar
        </>
      ) : (
        'se fija al desembolsar'
      ),
    },
    {
      label: 'Pagado',
      currency: simboloMoneda(loan.currency),
      value: amount(loan.total_paid),
      hint: total ? `${pagadas} de ${total} cuotas pagadas` : 'sin pagos',
    },
    proxima
      ? {
          label: 'Próxima cuota',
          currency: simboloMoneda(loan.currency),
          value: amount(proxima.balance ?? proxima.total_amount),
          tone: diasHasta(proxima.due_date) < 0 ? 'overdue' : undefined,
          hint: (
            <>
              <span className="cf-kpi__delta-val">
                {proxima.installment_number}/{total}
              </span>{' '}
              · {fecha(proxima.due_date)} · {cuandoVence(diasHasta(proxima.due_date))}
            </>
          ),
        }
      : { label: 'Próxima cuota', value: '—', hint: total ? 'sin cuotas pendientes' : 'las cuotas se generan al desembolsar' },
    {
      label: 'Mora y recargos',
      currency: simboloMoneda(loan.currency),
      value: amount(loan.late_fees),
      tone: loan.in_arrears ? 'overdue' : undefined,
      hint: loan.in_arrears
        ? loan.days_overdue
          ? `${loan.days_overdue} ${loan.days_overdue === 1 ? 'día' : 'días'} de atraso`
          : 'préstamo en mora'
        : desembolsado
          ? 'al día'
          : '—',
    },
    {
      label: 'Avance',
      value: (
        <>
          {avance}%
          {total ? <span className="cf-kpi__of ml-2">{`${pagadas} / ${total}`}</span> : null}
        </>
      ),
      hint:
        total && total <= 60 ? (
          <span className="cf-cuotas mt-3" style={{ gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }} aria-hidden="true">
            {Array.from({ length: total }, (_, i) => (
              <span key={i} className={i < pagadas ? 'cf-cuota cf-cuota--paid' : i === pagadas ? 'cf-cuota cf-cuota--next' : 'cf-cuota'} />
            ))}
          </span>
        ) : total ? (
          <span className="cf-meter mt-3 block" aria-hidden="true">
            <span style={{ width: `${avance}%` }} />
          </span>
        ) : (
          'sin cuotas todavía'
        ),
    },
  ];

  const tabs = [
    { id: 'amort', label: 'Amortización', count: total },
    { id: 'pays', label: 'Pagos', count: paymentsSrc.status === 'ok' ? paymentsSrc.data.length : undefined },
    {
      id: 'guar',
      label: 'Garantías y garantes',
      count: guarantorsSrc.status === 'ok' ? (loan.collaterals?.length ?? 0) + guarantorsSrc.data.length : undefined,
    },
    { id: 'docs', label: 'Documentos', count: docs },
    { id: 'act', label: 'Actividad' },
  ];

  const eyebrow = loan.disbursement_date && desembolsado
    ? `desembolsado ${fecha(loan.disbursement_date)}`
    : `solicitado ${fecha(loan.application_date)}`;

  const dialogos = (
    <>
      <WaiveLateFeeDialog
        open={condonar}
        onOpenChange={setCondonar}
        loanId={loan.id}
        loanNumber={loan.loan_number}
        cuotas={conMora}
        currency={loan.currency}
        onDone={async (r) => {
          const total = r.waivers.reduce((sum, w) => sum + Number(w.amount || 0), 0);
          toast.success(`Mora condonada · ${money(total, loan.currency)}`);
          await refrescar();
        }}
      />
      <VoidLateFeeWaiverDialog
        open={anular !== null}
        onOpenChange={(open) => !open && setAnular(null)}
        loanId={loan.id}
        waiver={anular}
        currency={loan.currency}
        onDone={async () => {
          toast.success('Condonación anulada');
          await refrescar();
        }}
      />
      <ConfirmDialog
        open={accion === 'approve'}
        onOpenChange={(open) => !open && setAccion(null)}
        title="¿Aprobar este préstamo?"
        description={`Se aprobará ${loan.loan_number}. Después, con el contrato firmado por el cliente, se podrá desembolsar.`}
        customer={nombre}
        amount={loan.principal_amount}
        confirmLabel="Aprobar préstamo"
        onConfirm={() => ejecutar('approve')}
      />
      <ConfirmDialog
        open={accion === 'disburse'}
        onOpenChange={(open) => !open && setAccion(null)}
        title="¿Desembolsar este préstamo?"
        description={`${loan.loan_number} pasará a activo y se generarán sus cuotas. Esta acción no se puede deshacer.`}
        customer={nombre}
        amount={loan.principal_amount}
        confirmLabel="Desembolsar"
        onConfirm={() => ejecutar('disburse')}
      />
      <ConfirmDialog
        open={accion === 'reject'}
        onOpenChange={(open) => {
          if (!open) {
            setAccion(null);
            setMotivo('');
          }
        }}
        title="¿Rechazar este préstamo?"
        description={`${loan.loan_number} quedará rechazado. Esta acción no se puede deshacer.`}
        customer={nombre}
        amount={loan.principal_amount}
        confirmLabel="Rechazar préstamo"
        variant="destructive"
        confirmDisabled={!motivo.trim()}
        onConfirm={() => ejecutar('reject')}
      >
        <div className="space-y-2">
          <Label htmlFor="rejection-notes">
            Motivo del rechazo <span className="font-normal text-fg-muted">(obligatorio)</span>
          </Label>
          <Textarea
            id="rejection-notes"
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            rows={3}
            placeholder="Ej.: ingresos insuficientes para la cuota solicitada"
          />
        </div>
      </ConfirmDialog>
    </>
  );

  if (movil) {
    return (
      <>
        <PrestamoMovil
          loan={loan}
          schedules={schedules}
          payments={paymentsSrc}
          guarantors={guarantorsSrc}
          logs={logsSrc}
          waivers={waiversSrc}
          cuotaDe={cuotaDe}
          can={can}
          hayMora={conMora.length > 0}
          firmadoCliente={firmadoCliente}
          accionError={accionError}
          onAccion={setAccion}
          onCondonar={() => setCondonar(true)}
          onAnular={setAnular}
          onEstadoCuenta={() => void descargarTabla()}
        />
        {dialogos}
      </>
    );
  }

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <Link href="/loans" className="mb-5 inline-flex items-center gap-1.5 text-[12px] text-sage-600 transition-colors hover:text-forest-900">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Préstamos
        </Link>

        <header className="cf-page-header">
          <div className="min-w-0">
            <div className="cf-page-header__eyebrow">
              Préstamo {tipo.toLowerCase()} &nbsp;—&nbsp; {eyebrow}
            </div>
            <div className="flex flex-wrap items-baseline gap-3">
              <h1 className="cf-page-header__title">{loan.loan_number}</h1>
              <span className={`cf-badge ${badge.cls}`}>{badge.label}</span>
            </div>
            <p className="cf-page-header__desc">
              <Link href={`/customers/${loan.customer}`} className="font-medium text-forest-900 hover:underline">
                {nombre}
              </Link>
              {cliente?.id_number ? (
                <>
                  {' · '}
                  <span className="cf-mono">{formatDisplayIDNumber(cliente.id_number, cliente.id_type ?? 'cedula')}</span>
                </>
              ) : null}
              {loan.loan_officer_name ? ` · Oficial: ${loan.loan_officer_name}` : null}
            </p>
          </div>
          <div className="cf-page-header__actions">
            {contrato && can('contracts.view') ? (
              <Link href={`/contracts/${contrato.id}`} className="cf-btn cf-btn--secondary">
                Contrato
              </Link>
            ) : null}
            {total ? (
              <>
                <SplitButton
                  onClick={() => void descargarTabla()}
                  menuLabel="Formato del balance de cuotas"
                  options={[
                    { label: 'Carta', onSelect: () => void descargarTabla('carta') },
                    { label: 'Ticket 80 mm', onSelect: () => void descargarTabla('ticket') },
                  ]}
                >
                  <FileText aria-hidden="true" />
                  Balance de cuotas
                </SplitButton>
                <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void imprimir('amortizacion')}>
                  <FileText aria-hidden="true" />
                  Tabla de amortización
                </button>
              </>
            ) : null}
            {desembolsado ? (
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void imprimir('desembolso')}>
                <Receipt aria-hidden="true" />
                Comprobante de desembolso
              </button>
            ) : null}
            {ABIERTO.includes(loan.status) && can('contracts.create') ? (
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void imprimir('intimacion')}>
                <FileText aria-hidden="true" />
                Intimación de pago
              </button>
            ) : null}
            {loan.status === 'pending' && can('loans.reject') ? (
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setAccion('reject')}>
                <X aria-hidden="true" />
                Rechazar
              </button>
            ) : null}
            {loan.status === 'pending' && can('loans.approve') ? (
              <button type="button" className="cf-btn cf-btn--primary" onClick={() => setAccion('approve')}>
                <Check aria-hidden="true" />
                Aprobar
              </button>
            ) : null}
            {loan.status === 'approved' && can('loans.disburse') ? (
              <button
                type="button"
                className="cf-btn cf-btn--primary"
                disabled={!firmadoCliente}
                title={firmadoCliente ? undefined : 'El cliente debe firmar el contrato antes del desembolso'}
                onClick={() => setAccion('disburse')}
              >
                <Send aria-hidden="true" />
                Desembolsar
              </button>
            ) : null}
            {ABIERTO.includes(loan.status) && conMora.length > 0 && can('late_fees.waive') ? (
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => setCondonar(true)}>
                <BadgePercent aria-hidden="true" />
                Condonar mora
              </button>
            ) : null}
            {ABIERTO.includes(loan.status) && can('payments.create') ? (
              <Link href={`/payments/new?loan=${loan.id}`} className="cf-btn cf-btn--primary">
                <Receipt aria-hidden="true" />
                Registrar pago
              </Link>
            ) : null}
          </div>
        </header>

        {accionError ? (
          <div role="alert" className="cf-alert-flame mt-4">
            <span>{accionError}</span>
          </div>
        ) : null}
        {loan.status === 'approved' && !firmadoCliente ? (
          <p className="mt-4 text-[12px] text-sage-700">
            El desembolso se habilita cuando el cliente firme el contrato{contrato ? ` ${contrato.contract_number}` : ''}.
          </p>
        ) : null}
        {loan.status === 'rejected' && loan.approval_notes ? (
          <p className="mt-4 text-[12px] text-sage-700">Motivo del rechazo: {loan.approval_notes}</p>
        ) : null}

        <div className="py-8 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        <div className="grid grid-cols-1 gap-10 pt-8 lg:grid-cols-[minmax(0,1fr)_340px]">
          <section className="min-w-0">
            <div className="max-w-full overflow-x-auto">
              <StatusTabs label="Secciones del préstamo" tabs={tabs} value={tab} onChange={(t) => setTab(t as Tab)} />
            </div>
            <div role="tabpanel" aria-label={tabs.find((t) => t.id === tab)?.label} className="pt-6">
              {tab === 'amort' ? (
                <AmortizationPanel
                  schedules={schedules}
                  principal={Number(loan.principal_amount)}
                  totalInterest={Number(loan.total_interest ?? 0)}
                  totalAmount={Number(loan.total_amount ?? 0)}
                  interestType={loan.interest_type}
                  status={loan.status}
                  currency={loan.currency}
                />
              ) : null}
              {tab === 'amort' && waiversSrc.status === 'ok' && waiversSrc.data.length ? (
                <WaiversPanel waivers={waiversSrc.data} canVoid={can('late_fees.waive')} onVoid={setAnular} />
              ) : null}
              {tab === 'amort' && waiversSrc.status === 'error' ? (
                <div className="mt-8">
                  <SourceGate compact status="error" what="las condonaciones de mora" onRetry={waiversSrc.retry} denied="" />
                </div>
              ) : null}
              {tab === 'pays'
                ? paymentsSrc.status !== 'ok' ? (
                    <SourceGate status={paymentsSrc.status} what="los pagos" onRetry={paymentsSrc.retry} denied="Su usuario no tiene permiso para ver pagos." />
                  ) : (
                    <PaymentsPanel payments={paymentsSrc.data} cuotaDe={cuotaDe} />
                  )
                : null}
              {tab === 'pays' && invoicesSrc.status === 'ok' ? <ComprobantesPanel invoices={invoicesSrc.data.items} total={invoicesSrc.data.total} /> : null}
              {tab === 'pays' && invoicesSrc.status === 'error' ? (
                <div className="mt-8">
                  <SourceGate compact status="error" what="los comprobantes fiscales" onRetry={invoicesSrc.retry} denied="" />
                </div>
              ) : null}
              {tab === 'guar' ? (
                <GuaranteesPanel
                  collaterals={loan.collaterals ?? []}
                  guarantors={guarantorsSrc.data}
                  guarantorsGate={
                    guarantorsSrc.status === 'ok' ? null : (
                      <SourceGate compact status={guarantorsSrc.status} what="los garantes" onRetry={guarantorsSrc.retry} denied="Su usuario no tiene permiso para ver los garantes." />
                    )
                  }
                />
              ) : null}
              {tab === 'docs' ? (
                <DocumentsPanel contract={contrato} canViewContract={can('contracts.view')} hasSchedule={total > 0} onDownloadSchedule={() => void descargarTabla()} />
              ) : null}
              {tab === 'act'
                ? logsSrc.status !== 'ok' ? (
                    <SourceGate status={logsSrc.status} what="la actividad" onRetry={logsSrc.retry} denied="La bitácora la ven quienes tienen acceso a auditoría." />
                  ) : (
                    <ActivityPanel logs={logsSrc.data} />
                  )
                : null}
            </div>
          </section>

          <aside className="min-w-0 space-y-9">
            <Rail title="Condiciones">
              <dl className="cf-dl">
                <Fila label="Tipo">{tipo}</Fila>
                <Fila label="Método">{METHOD_DESC[loan.interest_type] ?? loan.interest_type}</Fila>
                <Fila label="Tasa">
                  <span className="cf-mono">{tasa(loan.interest_rate)}</span> mensual
                </Fila>
                <Fila label="Plazo">
                  <span className="cf-mono">{loan.term_months}</span> {loan.term_months === 1 ? 'mes' : 'meses'}
                </Fila>
                <Fila label="Frecuencia">{FREQUENCY_LABEL[loan.payment_frequency] ?? loan.payment_frequency}</Fila>
                <Fila label="Desembolso" mono>
                  {fecha(loan.disbursement_date)}
                </Fila>
                <Fila label="Primer pago" mono>
                  {fecha(loan.first_payment_date)}
                </Fila>
                <Fila label="Vencimiento" mono>
                  {fecha(loan.maturity_date)}
                </Fila>
              </dl>
            </Rail>

            <Rail title="Totales del préstamo">
              <dl className="cf-dl">
                <Fila label="Capital" mono>
                  {money(loan.principal_amount, loan.currency)}
                </Fila>
                <Fila label="Interés" mono>
                  {money(loan.total_interest, loan.currency)}
                </Fila>
                <Fila label="Total a pagar" mono>
                  <span className="font-medium">{money(loan.total_amount, loan.currency)}</span>
                </Fila>
                <Fila label="Cuota" mono>
                  {money(loan.payment_amount, loan.currency)}
                </Fila>
                <Fila label="Mora acumulada" mono>
                  {money(loan.late_fees, loan.currency)}
                </Fila>
              </dl>
            </Rail>

            {loan.purpose ? (
              <Rail title="Propósito">
                <p className="py-3 text-[13px] text-sage-700">{loan.purpose}</p>
              </Rail>
            ) : null}

            <Rail title="Aprobación">
              <dl className="cf-dl">
                <Fila label="Oficial">{loan.loan_officer_name || '—'}</Fila>
                <Fila label="Solicitado" mono>
                  {fecha(loan.application_date)}
                </Fila>
                {loan.approved_by_name || loan.approval_date ? (
                  <Fila label="Aprobó">
                    {loan.approved_by_name || '—'} · <span className="cf-mono">{fecha(loan.approval_date)}</span>
                  </Fila>
                ) : null}
                {loan.rejected_by_name || loan.rejection_date ? (
                  <Fila label="Rechazó">
                    {loan.rejected_by_name || '—'} · <span className="cf-mono">{fecha(loan.rejection_date)}</span>
                  </Fila>
                ) : null}
              </dl>
            </Rail>
          </aside>
        </div>
      </div>

      {dialogos}
    </main>
  );
}
