/** Pestañas de la ficha del cliente: préstamos, pagos, documentos, contratos, actividad y notas. */
import { useRef, useState, type ReactNode } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { FileText, Upload } from 'lucide-react';
import { toast } from 'sonner';
import Link from '@/lib/navigation/link';
import { DataTable } from '@/components/ui/data-table';
import { customersAPI } from '@/lib/api/customers';
import { documentsAPI } from '@/lib/api/documents';
import { apiFieldErrors } from '@/lib/api/errors';
import type { AuditLog } from '@/lib/api/audit';
import type { Contract } from '@/lib/api/contracts';
import type { CustomerDocumentListItem, CustomerDocumentType, LoanPayment, LoanSchedule } from '@/types';
import { LOAN_STATUS, PAYMENT_METHOD, amount, fecha, fechaCelda, money } from '../format';
import type { SourceStatus } from './use-source';

/** Fila de GET /customers/<id>/loans/ (LoanListSerializer). */
export interface CustomerLoan {
  id: string;
  loan_number: string;
  loan_type: string;
  principal_amount: number;
  /** Moneda del préstamo (código ISO). */
  currency: string;
  interest_rate: number | string;
  interest_type: string;
  term_months: number;
  payment_frequency: string;
  payment_amount: number;
  outstanding_balance: number;
  total_paid: number;
  status: string;
  disbursement_date?: string | null;
  maturity_date?: string | null;
  next_payment_date?: string | null;
  is_overdue: boolean;
  days_overdue: number;
  late_fees: number;
  total_installments: number;
  paid_installments: number;
  loan_officer_name?: string | null;
  /** Regla única de mora del backend (services/arrears.py). */
  in_arrears?: boolean;
  created_at: string;
}

export const LOAN_TYPE: Record<string, string> = {
  personal: 'Personal',
  auto: 'Vehículo',
  mortgage: 'Hipotecario',
  business: 'Comercial',
  student: 'Estudiantil',
  payday: 'Avance de salario',
};

export const INTEREST_TYPE: Record<string, string> = {
  flat: 'flat',
  french: 'amortizado',
  german: 'alemán',
  saldo_insoluto: 'saldo insoluto',
  fixed: 'fija',
  variable: 'variable',
  variable_rd: 'variable',
};

const SCHEDULE_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Programada', cls: 'cf-badge cf-badge--pendiente' },
  partial: { label: 'Parcial', cls: 'cf-badge cf-badge--pendiente' },
  overdue: { label: 'Vencida', cls: 'cf-badge cf-badge--mora' },
  paid: { label: 'Pagada', cls: 'cf-badge cf-badge--activo' },
  written_off: { label: 'Castigada', cls: 'cf-badge cf-badge--vencido' },
};

export const DOCUMENT_TYPES: { value: CustomerDocumentType; label: string }[] = [
  { value: 'id_card', label: 'Cédula de identidad' },
  { value: 'passport', label: 'Pasaporte' },
  { value: 'drivers_license', label: 'Licencia de conducir' },
  { value: 'proof_of_income', label: 'Comprobante de ingresos' },
  { value: 'employment_letter', label: 'Carta de trabajo' },
  { value: 'bank_statement', label: 'Estado de cuenta bancario' },
  { value: 'proof_of_address', label: 'Comprobante de dirección' },
  { value: 'utility_bill', label: 'Factura de servicio' },
  { value: 'tax_return', label: 'Declaración de impuestos' },
  { value: 'business_license', label: 'Registro mercantil' },
  { value: 'contract', label: 'Contrato o acuerdo' },
  { value: 'other', label: 'Otro documento' },
];

const DOC_STATUS: Record<string, { label: string; cls: string }> = {
  verified: { label: 'Verificado', cls: 'cf-badge--activo' },
  pending: { label: 'Pendiente', cls: 'cf-badge--pendiente' },
  rejected: { label: 'Rechazado', cls: 'cf-badge--vencido' },
  expired: { label: 'Vencido', cls: 'cf-badge--vencido' },
};

const CONTRACT_STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: 'Borrador', cls: 'cf-badge--pendiente' },
  pending_signature: { label: 'Por firmar', cls: 'cf-badge--pendiente' },
  signed: { label: 'Firmado', cls: 'cf-badge--activo' },
  active: { label: 'Vigente', cls: 'cf-badge--activo' },
  completed: { label: 'Archivado', cls: 'cf-badge--liquidado' },
  cancelled: { label: 'Cancelado', cls: 'cf-badge--inactivo' },
};

export function Empty({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="cf-empty">
      <p className="cf-empty__title">{title}</p>
      {text ? <p className="cf-empty__text">{text}</p> : null}
      {children ? <div className="cf-empty__actions">{children}</div> : null}
    </div>
  );
}

/**
 * Estado de carga de una fuente: «Cargando…», error con «Reintentar» o sin permiso.
 * Devuelve null cuando ya hay datos.
 */
export function SourceGate({
  status,
  what,
  onRetry,
  denied,
  compact,
}: {
  status: SourceStatus;
  what: string;
  onRetry: () => void;
  denied: string;
  compact?: boolean;
}) {
  if (status === 'ok') return null;
  if (status === 'loading') {
    return (
      <p className={compact ? 'pt-3 text-[12px] text-sage-600' : 'py-10 text-center text-[13px] text-sage-600'} aria-live="polite">
        Cargando {what}…
      </p>
    );
  }
  if (status === 'denied') {
    return compact ? <p className="pt-3 text-[12px] text-sage-600">{denied}</p> : <Empty title="No disponible" text={denied} />;
  }
  return (
    <div role="alert" className={compact ? 'pt-3 text-[12px] text-sage-700' : 'cf-empty'}>
      {compact ? (
        <>
          No se pudieron cargar {what} ·{' '}
          <button type="button" className="cf-link-btn" onClick={onRetry}>
            Reintentar
          </button>
        </>
      ) : (
        <>
          <p className="cf-empty__title">No se pudieron cargar {what}</p>
          <p className="cf-empty__text">Revise la conexión e intente de nuevo.</p>
          <div className="cf-empty__actions">
            <button type="button" className="cf-btn cf-btn--secondary" onClick={onRetry}>
              Reintentar
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function loanStatus(l: CustomerLoan) {
  if (l.in_arrears) return { label: 'En mora', badge: 'cf-badge--mora' };
  return LOAN_STATUS[l.status] ?? { label: l.status, badge: 'cf-badge--inactivo' };
}

const SCHEDULE_COLUMNS: ColumnDef<LoanSchedule, any>[] = [
  {
    id: 'cuota',
    header: 'Cuota',
    accessorKey: 'installment_number',
    meta: { type: 'num' },
    cell: ({ getValue }) => <span className="cf-mono">{getValue()}</span>,
  },
  { id: 'vence', header: 'Vence', accessorKey: 'due_date', meta: { type: 'date' }, cell: ({ getValue }) => <span className="cf-mono">{fechaCelda(getValue())}</span> },
  { id: 'capital', header: 'Capital', accessorKey: 'principal_amount', meta: { type: 'num' }, cell: ({ row, getValue }) => money(getValue(), row.original.currency) },
  { id: 'interes', header: 'Interés', accessorKey: 'interest_amount', meta: { type: 'num' }, cell: ({ row, getValue }) => money(getValue(), row.original.currency) },
  {
    id: 'total',
    header: 'Total',
    accessorKey: 'total_amount',
    meta: { type: 'num' },
    cell: ({ row, getValue }) => <span className="cf-amount">{money(getValue(), row.original.currency)}</span>,
  },
  {
    id: 'estado',
    header: 'Estado',
    accessorFn: (s) => SCHEDULE_STATUS[s.status]?.label ?? s.status,
    cell: ({ row, getValue }) => <span className={SCHEDULE_STATUS[row.original.status]?.cls ?? 'cf-badge'}>{getValue()}</span>,
  },
];

function Cuotas({ paid, total }: { paid: number; total: number }) {
  if (!total) return null;
  return (
    <div className="mt-5">
      <div className="flex justify-between font-mono text-[10px] uppercase tracking-widest text-sage-600 mb-1.5">
        <span>Cuotas pagadas</span>
        <span className="tabular-nums">
          {paid} / {total}
        </span>
      </div>
      {total <= 60 ? (
        <div className="cf-cuotas" style={{ gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }} aria-hidden="true">
          {Array.from({ length: total }, (_, i) => (
            <span key={i} className={i < paid ? 'cf-cuota cf-cuota--paid' : i === paid ? 'cf-cuota cf-cuota--next' : 'cf-cuota'} />
          ))}
        </div>
      ) : (
        <div className="cf-meter" aria-hidden="true">
          <span style={{ width: `${Math.min(100, (paid / total) * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

function Dato({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="cf-loan__fact">
      <div className="cf-kpi__label">{label}</div>
      <div className="mt-1.5 font-mono text-[15px] font-medium tabular-nums">{children}</div>
    </div>
  );
}

export function LoansPanel({
  customerId,
  loans,
  schedules,
  schedulesStatus,
  onRetrySchedules,
  canCreateLoan,
  canPay,
}: {
  customerId: string;
  loans: CustomerLoan[];
  schedules: Record<string, LoanSchedule[]>;
  schedulesStatus: SourceStatus;
  onRetrySchedules: () => void;
  canCreateLoan: boolean;
  canPay: boolean;
}) {
  if (!loans.length) {
    return (
      <Empty title="Sin préstamos" text="Este cliente todavía no tiene préstamos registrados.">
        {canCreateLoan ? (
          <Link href={`/loans/new?customer=${customerId}`} className="cf-btn cf-btn--primary">
            Nuevo préstamo
          </Link>
        ) : null}
      </Empty>
    );
  }
  const abiertos = loans.filter((l) => ['active', 'defaulted', 'approved', 'pending'].includes(l.status));
  const cerrados = loans.filter((l) => !abiertos.includes(l));

  return (
    <div>
      {abiertos.map((l) => {
        const st = loanStatus(l);
        const proximas = (schedules[l.id] ?? []).filter((s) => s.status !== 'paid' && s.status !== 'written_off').slice(0, 3);
        return (
          <article key={l.id} className="cf-loan">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-3">
                  <Link href={`/loans/${l.id}`} className="font-mono text-[13px] font-medium text-forest-900 hover:underline">
                    {l.loan_number}
                  </Link>
                  <span className={`cf-badge ${st.badge}`}>{st.label}</span>
                </div>
                <div className="mt-1 text-[12px] text-sage-600">
                  {[
                    LOAN_TYPE[l.loan_type] ?? l.loan_type,
                    l.disbursement_date ? `desembolsado ${fecha(l.disbursement_date)}` : null,
                    `${INTEREST_TYPE[l.interest_type] ?? l.interest_type} ${Number(l.interest_rate).toLocaleString('es-DO', { maximumFractionDigits: 2 })}% mensual`,
                    l.total_installments ? `${l.total_installments} cuotas` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              {canPay && (l.status === 'active' || l.status === 'defaulted') ? (
                <Link href={`/payments/new?loan=${l.id}`} className="cf-btn cf-btn--primary cf-btn--sm">
                  Registrar pago
                </Link>
              ) : null}
            </div>
            <div className="cf-loan__facts">
              <Dato label="Monto">{money(l.principal_amount, l.currency, 0)}</Dato>
              <Dato label="Balance">{money(l.outstanding_balance, l.currency, 0)}</Dato>
              <Dato label="Cuota">{money(l.payment_amount, l.currency, 0)}</Dato>
              <Dato label="Mora">{money(l.late_fees, l.currency, 0)}</Dato>
            </div>
            <Cuotas paid={l.paid_installments} total={l.total_installments} />
            {schedulesStatus !== 'ok' ? (
              <SourceGate compact status={schedulesStatus} what="las próximas cuotas" onRetry={onRetrySchedules} denied="" />
            ) : proximas.length ? (
              <div className="cf-table-scroll mt-6">
                <DataTable columns={SCHEDULE_COLUMNS} data={proximas} />
              </div>
            ) : null}
            <Link href={`/loans/${l.id}`} className="inline-block mt-3 font-mono text-[10px] uppercase tracking-widest text-sage-600 hover:text-forest-900">
              Ver préstamo completo →
            </Link>
          </article>
        );
      })}
      {cerrados.map((l) => {
        const st = loanStatus(l);
        return (
          <article key={l.id} className="cf-loan cf-loan--closed">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-3">
                  <Link href={`/loans/${l.id}`} className="font-mono text-[13px] font-medium text-sage-700 hover:underline">
                    {l.loan_number}
                  </Link>
                  <span className={`cf-badge ${st.badge}`}>{st.label}</span>
                </div>
                <div className="mt-1 text-[12px] text-sage-600">
                  {[LOAN_TYPE[l.loan_type] ?? l.loan_type, l.disbursement_date ? fecha(l.disbursement_date) : null, l.total_installments ? `${l.total_installments} cuotas` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              <div className="text-right">
                <div className="font-mono text-[15px] font-medium tabular-nums text-sage-700">{money(l.principal_amount, l.currency, 0)}</div>
                <div className="font-mono text-[10px] uppercase tracking-widest text-sage-600 mt-0.5">pagado {money(l.total_paid, l.currency, 0)}</div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}

const PAYMENT_COLUMNS: ColumnDef<LoanPayment, any>[] = [
  { id: 'fecha', header: 'Fecha', accessorKey: 'payment_date', meta: { type: 'date' }, cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{fechaCelda(getValue())}</span> },
  {
    id: 'recibo',
    header: 'Recibo',
    accessorKey: 'payment_number',
    cell: ({ row, getValue }) => (
      <Link href={`/payments/${row.original.id}`} className="cf-mono hover:underline">
        {getValue()}
      </Link>
    ),
  },
  { id: 'prestamo', header: 'Préstamo', accessorKey: 'loan_number', cell: ({ getValue }) => <span className="cf-mono">{getValue()}</span> },
  { id: 'metodo', header: 'Método', accessorFn: (p) => PAYMENT_METHOD[p.payment_method] ?? p.payment_method },
  {
    id: 'estado',
    header: 'Estado',
    accessorFn: (p) => ({ completed: 'Aplicado', pending: 'Pendiente', reversed: 'Revertido', cancelled: 'Anulado', failed: 'Fallido' })[p.status as string] ?? p.status,
    cell: ({ row, getValue }) => (
      <span className={`cf-badge ${row.original.status === 'completed' ? 'cf-badge--activo' : row.original.status === 'pending' ? 'cf-badge--pendiente' : 'cf-badge--inactivo'}`}>
        {getValue()}
      </span>
    ),
  },
  {
    id: 'monto',
    header: 'Monto',
    accessorKey: 'amount',
    meta: { type: 'num' },
    cell: ({ row, getValue }) => <span className="cf-amount">{money(getValue(), row.original.currency)}</span>,
  },
];

export function PaymentsPanel({ payments, total }: { payments: LoanPayment[]; total: number }) {
  if (!payments.length) return <Empty title="Sin pagos" text="Cuando el cliente pague una cuota, aparecerá aquí." />;
  return (
    <div>
      <div className="cf-table-scroll">
        <DataTable columns={PAYMENT_COLUMNS} data={payments} initialSort={{ id: 'fecha', desc: true }} />
      </div>
      <div className="mt-3 flex justify-between font-mono text-[10px] uppercase tracking-widest text-sage-600">
        <span>
          Mostrando {payments.length} de {total}
        </span>
      </div>
    </div>
  );
}

function docExt(title: string): string {
  const m = /\.([a-z0-9]{2,4})$/i.exec(title);
  return m ? m[1].toUpperCase() : 'DOC';
}

export function DocumentsPanel({
  customerId,
  documents,
  canUpload,
  onUploaded,
}: {
  customerId: string;
  documents: CustomerDocumentListItem[];
  canUpload: boolean;
  onUploaded: () => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const [tipo, setTipo] = useState<CustomerDocumentType>('id_card');
  const [titulo, setTitulo] = useState('');
  const [vence, setVence] = useState('');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subiendo, setSubiendo] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const etiqueta = (t: string) => DOCUMENT_TYPES.find((d) => d.value === t)?.label ?? 'Documento';
  const verificados = documents.filter((d) => d.verification_status === 'verified' && !d.is_expired).length;
  const pendientes = documents.filter((d) => d.verification_status === 'pending' && !d.is_expired).length;
  const vencidos = documents.filter((d) => d.is_expired || d.verification_status === 'expired').length;

  const subir = async () => {
    if (!archivo) {
      setError('Elija el archivo.');
      return;
    }
    setSubiendo(true);
    setError(null);
    try {
      await documentsAPI.uploadDocument({
        customer: customerId,
        document_type: tipo,
        title: titulo.trim() || etiqueta(tipo),
        document_file: archivo,
        expiry_date: vence || undefined,
      });
      toast.success('Documento subido');
      setAbierto(false);
      setTitulo('');
      setVence('');
      setArchivo(null);
      onUploaded();
    } catch (err) {
      setError(
        apiFieldErrors(err, { document_file: 'Archivo', title: 'Título', document_type: 'Tipo', expiry_date: 'Vencimiento' }).summary ??
          'No se pudo subir el documento.',
      );
    } finally {
      setSubiendo(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap justify-between items-center gap-3 mb-3">
        <span className="text-[12px] text-sage-600">
          {documents.length ? (
            <>
              <span className="font-mono tabular-nums">{verificados}</span> verificados · <span className="font-mono tabular-nums">{pendientes}</span>{' '}
              pendientes · <span className={`font-mono tabular-nums${vencidos ? ' text-flame-700' : ''}`}>{vencidos}</span> vencidos
            </>
          ) : null}
        </span>
        {canUpload && !abierto ? (
          <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => setAbierto(true)}>
            <Upload aria-hidden="true" />
            Subir documento
          </button>
        ) : null}
      </div>

      {abierto ? (
        <div className="cf-upload">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5">
            <div className="cf-field">
              <label className="cf-label" htmlFor="doc-tipo">Tipo de documento</label>
              <select id="doc-tipo" className="cf-select-line" value={tipo} onChange={(e) => setTipo(e.target.value as CustomerDocumentType)}>
                {DOCUMENT_TYPES.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="cf-field">
              <label className="cf-label" htmlFor="doc-titulo">Título</label>
              <input id="doc-titulo" className="cf-input" placeholder={etiqueta(tipo)} value={titulo} onChange={(e) => setTitulo(e.target.value)} />
            </div>
            <div className="cf-field">
              <label className="cf-label" htmlFor="doc-vence">Vence (opcional)</label>
              <input id="doc-vence" type="date" className="cf-input cf-input--mono" value={vence} onChange={(e) => setVence(e.target.value)} />
            </div>
            <div className="cf-field">
              <label className="cf-label" htmlFor="doc-archivo">Archivo</label>
              <input
                id="doc-archivo"
                ref={fileRef}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                className="cf-input"
                onChange={(e) => setArchivo(e.target.files?.[0] ?? null)}
              />
              <p className="cf-hint">PDF o imagen.</p>
            </div>
          </div>
          {error ? (
            <p role="alert" className="cf-error mt-3">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 mt-5">
            <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => setAbierto(false)} disabled={subiendo}>
              Cancelar
            </button>
            <button type="button" className="cf-btn cf-btn--primary cf-btn--sm" onClick={() => void subir()} disabled={subiendo}>
              {subiendo ? 'Subiendo…' : 'Subir'}
            </button>
          </div>
        </div>
      ) : null}

      {documents.length ? (
        <ul className="cf-rule-t">
          {documents.map((d) => {
            const st = d.is_expired ? DOC_STATUS.expired : DOC_STATUS[d.verification_status] ?? DOC_STATUS.pending;
            return (
              <li key={d.id} className="cf-doc-row">
                <span className="cf-doc-row__ico" aria-hidden="true">
                  {docExt(d.title)}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-medium break-words">
                    {d.title || etiqueta(d.document_type)}
                    {d.is_primary ? <span className="font-mono text-[9px] uppercase tracking-widest text-sage-600 ml-1.5">principal</span> : null}
                  </div>
                  <div className="text-[11px] text-sage-600">
                    {[etiqueta(d.document_type), d.expiry_date ? `${d.is_expired ? 'venció' : 'vence'} ${fecha(d.expiry_date)}` : `subido ${fecha(d.created_at)}`].join(' · ')}
                  </div>
                </div>
                <span className={`cf-badge ${st.cls}`}>{st.label}</span>
              </li>
            );
          })}
        </ul>
      ) : !abierto ? (
        <Empty title="Sin documentos" text="Suba la cédula, la carta de trabajo o un comprobante de dirección." />
      ) : null}
    </div>
  );
}

export function ContractsPanel({ contracts }: { contracts: Contract[] }) {
  if (!contracts.length) return <Empty title="Sin contratos" text="Los contratos se generan junto con cada préstamo." />;
  return (
    <ul className="cf-rule-t">
      {contracts.map((c) => {
        const st = CONTRACT_STATUS[c.status] ?? { label: c.status, cls: 'cf-badge--inactivo' };
        const firmado = c.customer_signed_at || c.officer_signed_at;
        return (
          <li key={c.id} className="cf-doc-row">
            <span className="cf-doc-row__ico" aria-hidden="true">
              <FileText className="h-3.5 w-3.5" />
            </span>
            <div className="flex-1 min-w-0">
              <Link href={`/contracts/${c.id}`} className="text-[13px] font-medium hover:underline break-words">
                {c.contract_number}
                {c.template_name ? ` · ${c.template_name}` : ''}
              </Link>
              <div className="text-[11px] text-sage-600">
                {[c.loan_number, firmado ? `firmado ${fecha(firmado)}` : `generado ${fecha(c.generated_at)}`].filter(Boolean).join(' · ')}
              </div>
            </div>
            <span className={`cf-badge ${st.cls}`}>{st.label}</span>
          </li>
        );
      })}
    </ul>
  );
}

const ACCION: Record<string, string> = {
  create: 'Cliente registrado',
  update: 'Datos actualizados',
  delete: 'Cliente eliminado',
};

function hora(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function ActivityPanel({ logs, labels }: { logs: AuditLog[]; labels: Record<string, string> }) {
  if (!logs.length) return <Empty title="Sin actividad" text="Los cambios en la ficha del cliente aparecerán aquí." />;
  return (
    <ol className="cf-tl mt-2">
      {logs.map((l) => {
        const campos = Object.keys(l.changes ?? {})
          .map((k) => labels[k])
          .filter(Boolean);
        return (
          <li key={l.id} className={`cf-tl__item${l.action === 'create' ? ' cf-tl__item--ok' : ''}`}>
            <div className="cf-tl__time">
              {fecha(l.timestamp)} · {hora(l.timestamp)}
            </div>
            <div className="cf-tl__title">{ACCION[l.action] ?? l.action_display}</div>
            <div className="cf-tl__meta">{[l.user_name || l.user_email, campos.length ? campos.join(', ') : null].filter(Boolean).join(' · ')}</div>
          </li>
        );
      })}
    </ol>
  );
}

export function NotesPanel({
  customerId,
  notes,
  canEdit,
  onSaved,
}: {
  customerId: string;
  notes: string;
  canEdit: boolean;
  onSaved: (notes: string) => void;
}) {
  const [texto, setTexto] = useState(notes);
  const [guardando, setGuardando] = useState(false);
  const cambio = texto.trim() !== (notes ?? '').trim();

  const guardar = async () => {
    setGuardando(true);
    try {
      const c = await customersAPI.patchCustomer(customerId, { notes: texto.trim() });
      onSaved(c.notes ?? texto.trim());
      toast.success('Notas guardadas');
    } catch (err) {
      toast.error(apiFieldErrors(err, { notes: 'Notas' }).summary ?? 'No se pudieron guardar las notas.');
    } finally {
      setGuardando(false);
    }
  };

  if (!canEdit) {
    return notes ? <p className="whitespace-pre-wrap text-[13px] text-sage-700">{notes}</p> : <Empty title="Sin notas" />;
  }
  return (
    <div className="cf-note-box">
      <label htmlFor="cliente-notas" className="sr-only">
        Notas internas
      </label>
      <textarea
        id="cliente-notas"
        className="cf-note-box__input"
        rows={5}
        placeholder="Notas internas sobre el cliente. Sólo las ve su equipo."
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      <div className="flex justify-end">
        <button type="button" className="cf-btn cf-btn--primary cf-btn--sm" disabled={!cambio || guardando} onClick={() => void guardar()}>
          {guardando ? 'Guardando…' : 'Guardar notas'}
        </button>
      </div>
    </div>
  );
}
