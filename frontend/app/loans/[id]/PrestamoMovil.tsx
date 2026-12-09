import { useMemo, useState, type ReactNode } from 'react';
import Link from '@/lib/navigation/link';
import { MBar, MChip, MChips, MEstado, MSection, MSticky } from '@/components/mobile';
import type { AuditLog } from '@/lib/api/audit';
import type { LoanGuarantor } from '@/lib/api/loans';
import type { LateFeeWaiver, Loan, LoanPayment, LoanSchedule } from '@/types';
import { simboloMoneda } from '@/lib/utils/currency';
import { PAYMENT_METHOD } from '../../customers/format';
import { SourceGate } from '../../customers/[id]/tabs';
import type { Source } from '../../customers/[id]/use-source';
import { FREQUENCY_LABEL, LOAN_TYPE_LABEL, METHOD_DESC, amount, fecha, loanBadge, money, tasa } from '../format';
import {
  ActivityPanel,
  CuotasFilas,
  DocumentsPanel,
  GuaranteesPanel,
  PagosFilas,
  WaiversPanel,
  type LoanContract,
} from './tabs';

export interface PrestamoDetalle extends Omit<Loan, 'customer_details'> {
  customer_details?: { id: string; customer_id: string; full_name: string; id_number?: string; id_type?: string; phone?: string } | null;
  total_interest?: number | string;
  days_overdue?: number;
  in_arrears?: boolean;
  contract?: LoanContract | null;
}

export type AccionPrestamo = 'approve' | 'reject' | 'disburse';
type Pestana = 'cuotas' | 'pagos' | 'garantia' | 'docs' | 'act';

export interface PrestamoMovilProps {
  loan: PrestamoDetalle;
  schedules: LoanSchedule[];
  payments: Source<LoanPayment[]>;
  guarantors: Source<LoanGuarantor[]>;
  logs: Source<AuditLog[]>;
  waivers: Source<LateFeeWaiver[]>;
  cuotaDe: Record<string, number>;
  can: (permiso: string) => boolean;
  /** Hay cuotas con mora pendiente de condonar (lo decide la página). */
  hayMora: boolean;
  firmadoCliente: boolean;
  accionError: string | null;
  onAccion: (a: AccionPrestamo) => void;
  onCondonar: () => void;
  onAnular: (w: LateFeeWaiver) => void;
  onEstadoCuenta: () => void;
}

const ABIERTO = ['active', 'defaulted'];

function Rd({ n, moneda }: { n: number | string; moneda: string }) {
  return (
    <>
      <span className="m-kpi__c">{simboloMoneda(moneda)}</span>
      {amount(n)}
    </>
  );
}

function Dato({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="m-dato">
      <span className="m-dato__l">{label}</span>
      <span className={mono ? 'm-dato__v m-dato__v--mono' : 'm-dato__v'}>{children}</span>
    </div>
  );
}

/** Detalle del préstamo en teléfono. Datos y decisiones de acciones vienen de la página; los diálogos también. */
export default function PrestamoMovil({
  loan, schedules, payments, guarantors, logs, waivers, cuotaDe, can, hayMora, firmadoCliente, accionError,
  onAccion, onCondonar, onAnular, onEstadoCuenta,
}: PrestamoMovilProps) {
  const [tab, setTab] = useState<Pestana>('cuotas');
  const tipo = LOAN_TYPE_LABEL[loan.loan_type] ?? loan.loan_type;
  const { label: estado } = loanBadge(loan);
  const tonoEstado = loan.in_arrears ? 'mora' : loan.status === 'active' ? 'ok' : loan.status === 'pending' || loan.status === 'approved' ? 'info' : 'neutro';
  const contrato = loan.contract ?? null;
  const abierto = ABIERTO.includes(loan.status);
  const desembolsado = abierto || loan.status === 'paid' || loan.status === 'written_off';
  const total = schedules.length;
  const pagadas = schedules.filter((s) => s.status === 'paid').length;
  const avance = total ? Math.round((pagadas / total) * 100) : 0;
  const principal = Number(loan.principal_amount) || 0;
  // Capital que todavía se debe: misma fórmula del backend (lo prestado menos el capital de los pagos completados).
  const capital = payments.status === 'ok'
    ? Math.max(0, principal - payments.data.filter((p) => p.status === 'completed').reduce((sum, p) => sum + Number(p.principal_paid || 0), 0))
    : null;
  const metodoDe = useMemo(() => {
    const m: Record<string, string> = {};
    if (payments.status === 'ok') {
      for (const p of payments.data) if (p.schedule && p.status === 'completed') m[p.schedule] = PAYMENT_METHOD[p.payment_method] ?? p.payment_method;
    }
    return m;
  }, [payments]);

  const verContrato = Boolean(contrato && can('contracts.view'));
  const puedePagar = abierto && can('payments.create');
  const botonEstado = total > 0;

  const estadoCuenta = (
    <button key="ec" type="button" className="m-btn m-btn--sec" onClick={onEstadoCuenta}>Estado de cuenta</button>
  );
  const contratoBtn = verContrato ? (
    <Link key="ct" href={`/contracts/${contrato!.id}`} className="m-btn m-btn--sec">Contrato</Link>
  ) : null;

  // Barra fija (hasta dos botones) y acciones que quedan en la página, según el estado.
  let fija: ReactNode[] = [];
  let enPagina: ReactNode[] = [];
  if (abierto) {
    fija = [botonEstado ? estadoCuenta : null, puedePagar ? <Link key="pay" href={`/payments/new?loan=${loan.id}`} className="m-btn">Registrar pago</Link> : null];
    enPagina = [
      contratoBtn,
      hayMora && can('late_fees.waive') ? <button key="mora" type="button" className="m-btn m-btn--sec" onClick={onCondonar}>Condonar mora</button> : null,
    ];
  } else if (loan.status === 'pending') {
    fija = [
      can('loans.reject') ? <button key="rej" type="button" className="m-btn m-btn--sec" onClick={() => onAccion('reject')}>Rechazar</button> : null,
      can('loans.approve') ? <button key="apr" type="button" className="m-btn" onClick={() => onAccion('approve')}>Aprobar</button> : null,
    ];
    enPagina = [contratoBtn];
  } else if (loan.status === 'approved') {
    fija = [
      contratoBtn,
      can('loans.disburse') ? (
        <button key="des" type="button" className="m-btn" disabled={!firmadoCliente} onClick={() => onAccion('disburse')}>Desembolsar</button>
      ) : null,
    ];
  } else {
    // Cerrado, rechazado o liquidado: Estado de cuenta si hay cuotas; si no, volver a la ficha del cliente.
    fija = [botonEstado ? estadoCuenta : <Link key="vol" href={`/customers/${loan.customer}`} className="m-btn m-btn--sec">Volver a {loan.customer_name}</Link>];
    enPagina = [contratoBtn];
  }
  const botonesFijos = fija.filter(Boolean);
  const botonesPagina = enPagina.filter(Boolean);

  const guarCount = guarantors.status === 'ok' ? (loan.collaterals?.length ?? 0) + guarantors.data.length : undefined;
  const docs = (contrato ? 1 : 0) + (total ? 1 : 0);
  const eyebrow = loan.disbursement_date && desembolsado ? `${tipo} · desembolsado ${fecha(loan.disbursement_date)}` : `${tipo} · ${estado}`;

  return (
    <main className="cf-root cf-screen px-4 pb-8 pt-4">
      <Link href={`/customers/${loan.customer}`} className="m-volver">‹ {loan.customer_name}</Link>

      <div className="m-eyebrow mt-2">{eyebrow}</div>
      <div className="m-prestamo-h">
        <h1 className="m-prestamo-h__n">{loan.loan_number}</h1>
        <MEstado tono={tonoEstado}>{estado}</MEstado>
      </div>

      <div className="m-balance">
        <div className="m-eyebrow">Balance de capital</div>
        <div className="m-balance__v">{desembolsado && capital !== null ? <Rd n={capital} moneda={loan.currency} /> : '—'}</div>
        <div className="m-balance__d">
          {desembolsado && capital !== null
            ? `de ${money(principal, loan.currency, 0)} prestados${total ? ` · ${pagadas} de ${total} cuotas` : ''}`
            : `de ${money(principal, loan.currency, 0)} solicitados · se fija al desembolsar`}
        </div>
        {desembolsado && capital !== null && total ? <MBar pct={avance} /> : null}
      </div>

      {accionError ? <div role="alert" className="m-error">{accionError}</div> : null}
      {loan.status === 'approved' && !firmadoCliente ? (
        <p className="m-nota">El desembolso se habilita cuando el cliente firme el contrato{contrato ? ` ${contrato.contract_number}` : ''}.</p>
      ) : null}
      {loan.status === 'rejected' && loan.approval_notes ? <p className="m-nota">Motivo del rechazo: {loan.approval_notes}</p> : null}

      <div className="mt-5">
        <MChips label="Secciones del préstamo">
          <MChip activo={tab === 'cuotas'} contador={total} onClick={() => setTab('cuotas')}>Cuotas</MChip>
          <MChip activo={tab === 'pagos'} contador={payments.status === 'ok' ? payments.data.length : undefined} onClick={() => setTab('pagos')}>Pagos</MChip>
          <MChip activo={tab === 'garantia'} contador={guarCount} onClick={() => setTab('garantia')}>Garantía y garante</MChip>
          <MChip activo={tab === 'docs'} contador={docs} onClick={() => setTab('docs')}>Documentos</MChip>
          <MChip activo={tab === 'act'} onClick={() => setTab('act')}>Actividad</MChip>
        </MChips>
      </div>

      <div role="tabpanel" className="mt-3">
        {tab === 'cuotas' ? (
          <>
            <CuotasFilas schedules={schedules} metodoDe={metodoDe} status={loan.status} />
            {waivers.status === 'ok' && waivers.data.length ? (
              <div className="mt-6">
                <WaiversPanel waivers={waivers.data} canVoid={can('late_fees.waive')} onVoid={onAnular} />
              </div>
            ) : null}
            {waivers.status === 'error' ? (
              <div className="mt-6">
                <SourceGate compact status="error" what="las condonaciones de mora" onRetry={waivers.retry} denied="" />
              </div>
            ) : null}
          </>
        ) : null}
        {tab === 'pagos'
          ? payments.status !== 'ok' ? (
              <SourceGate status={payments.status} what="los pagos" onRetry={payments.retry} denied="Su usuario no tiene permiso para ver pagos." />
            ) : (
              <PagosFilas payments={payments.data} cuotaDe={cuotaDe} />
            )
          : null}
        {tab === 'garantia' ? (
          <GuaranteesPanel
            collaterals={loan.collaterals ?? []}
            guarantors={guarantors.data}
            guarantorsGate={
              guarantors.status === 'ok' ? null : (
                <SourceGate compact status={guarantors.status} what="los garantes" onRetry={guarantors.retry} denied="Su usuario no tiene permiso para ver los garantes." />
              )
            }
          />
        ) : null}
        {tab === 'docs' ? (
          <DocumentsPanel contract={contrato} canViewContract={can('contracts.view')} hasSchedule={total > 0} onDownloadSchedule={onEstadoCuenta} />
        ) : null}
        {tab === 'act'
          ? logs.status !== 'ok' ? (
              <SourceGate status={logs.status} what="la actividad" onRetry={logs.retry} denied="La bitácora la ven quienes tienen acceso a auditoría." />
            ) : (
              <ActivityPanel logs={logs.data} />
            )
          : null}
      </div>

      {botonesPagina.length ? <div className="m-acciones">{botonesPagina}</div> : null}

      <MSection titulo="Condiciones">
        <Dato label="Tipo">{tipo}</Dato>
        <Dato label="Método">{METHOD_DESC[loan.interest_type] ?? loan.interest_type}</Dato>
        <Dato label="Tasa" mono>{tasa(loan.interest_rate)} mensual</Dato>
        <Dato label="Plazo" mono>{loan.term_months} {loan.term_months === 1 ? 'mes' : 'meses'}</Dato>
        <Dato label="Frecuencia">{FREQUENCY_LABEL[loan.payment_frequency] ?? loan.payment_frequency}</Dato>
        <Dato label="Desembolso" mono>{fecha(loan.disbursement_date)}</Dato>
        <Dato label="Primer pago" mono>{fecha(loan.first_payment_date)}</Dato>
        <Dato label="Vencimiento" mono>{fecha(loan.maturity_date)}</Dato>
      </MSection>

      <MSection titulo="Totales del préstamo">
        <Dato label="Capital" mono>{money(loan.principal_amount, loan.currency)}</Dato>
        <Dato label="Interés" mono>{money(loan.total_interest, loan.currency)}</Dato>
        <Dato label="Total a pagar" mono>{money(loan.total_amount, loan.currency)}</Dato>
        <Dato label="Cuota" mono>{money(loan.payment_amount, loan.currency)}</Dato>
        <Dato label="Mora acumulada" mono>{money(loan.late_fees, loan.currency)}</Dato>
      </MSection>

      {loan.purpose ? (
        <MSection titulo="Propósito">
          <p className="m-nota">{loan.purpose}</p>
        </MSection>
      ) : null}

      <MSection titulo="Aprobación">
        <Dato label="Oficial">{loan.loan_officer_name || '—'}</Dato>
        <Dato label="Solicitado" mono>{fecha(loan.application_date)}</Dato>
        {loan.approved_by_name || loan.approval_date ? (
          <Dato label="Aprobó">{loan.approved_by_name || '—'} · <span className="font-mono">{fecha(loan.approval_date)}</span></Dato>
        ) : null}
        {loan.rejected_by_name || loan.rejection_date ? (
          <Dato label="Rechazó">{loan.rejected_by_name || '—'} · <span className="font-mono">{fecha(loan.rejection_date)}</span></Dato>
        ) : null}
      </MSection>

      {botonesFijos.length ? (
        <MSticky>
          <div className="m-sticky__acc">{botonesFijos}</div>
        </MSticky>
      ) : null}
    </main>
  );
}
