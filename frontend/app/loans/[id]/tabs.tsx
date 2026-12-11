/** Pestañas del expediente: amortización, pagos, garantías y garantes, documentos y actividad. */
import { useMemo, useState, type ReactNode } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { FileText } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { MEstado, MRow } from '@/components/mobile';
import { DataTable } from '@/components/ui/data-table';
import type { AuditLog } from '@/lib/api/audit';
import type { LoanGuarantor } from '@/lib/api/loans';
import { INVOICE_STATUS_LABELS, type Invoice } from '@/types/billing';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import { simboloMoneda } from '@/lib/utils/currency';
import type { Collateral, LateFeeWaiver, LoanPayment, LoanSchedule } from '@/types';
import { PAYMENT_METHOD } from '../../customers/format';
import { Empty } from '../../customers/[id]/tabs';
import { COLLATERAL_TYPES } from '../new/schema';
import { METHOD_DESC, SCHEDULE_STATUS, amount, diaMes, diasHasta, fecha, fechaCelda, iniciales, money, telRD } from '../format';

export interface LoanContract {
  id: string;
  contract_number: string;
  status: string;
  template_name: string | null;
  generated_at: string | null;
  customer_signed_at: string | null;
  officer_signed_at: string | null;
  witness_name: string | null;
  witness_signed_at: string | null;
}

const CONTRACT_STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: 'Borrador', cls: 'cf-badge--pendiente' },
  pending_signature: { label: 'Por firmar', cls: 'cf-badge--pendiente' },
  signed: { label: 'Firmado', cls: 'cf-badge--activo' },
  active: { label: 'Vigente', cls: 'cf-badge--activo' },
  completed: { label: 'Cumplido', cls: 'cf-badge--liquidado' },
  cancelled: { label: 'Cancelado', cls: 'cf-badge--inactivo' },
};

// ------------------------------------------------------------ amortización

interface FilaCuota extends LoanSchedule {
  saldo: number;
  proxima: boolean;
}

type Filtro = 'all' | 'paid' | 'pend';

const CUOTA_COLUMNS: ColumnDef<FilaCuota, any>[] = [
  { id: 'n', header: '#', accessorKey: 'installment_number', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{getValue()}</span> },
  {
    id: 'vence',
    header: 'Vence',
    accessorKey: 'due_date',
    meta: { type: 'date' },
    cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{fechaCelda(getValue())}</span>,
  },
  { id: 'capital', header: 'Capital', accessorKey: 'principal_amount', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{amount(getValue(), 2)}</span> },
  { id: 'interes', header: 'Interés', accessorKey: 'interest_amount', meta: { type: 'num' }, cell: ({ getValue }) => <span className="cf-mono">{amount(getValue(), 2)}</span> },
  { id: 'cuota', header: 'Cuota', accessorKey: 'total_amount', meta: { type: 'num' }, cell: ({ row, getValue }) => <span className="cf-amount">{money(getValue(), row.original.currency, 2)}</span> },
  {
    id: 'pagada',
    header: 'Pagada',
    accessorFn: (s) => s.paid_date ?? s.actual_payment_date ?? null,
    meta: { type: 'date' },
    cell: ({ getValue }) => {
      const v = getValue() as string | null;
      return (
        <span className="cf-mono whitespace-nowrap" title={v ? fechaCelda(v) : undefined}>
          {diaMes(v)}
        </span>
      );
    },
  },
  { id: 'saldo', header: 'Saldo', accessorKey: 'saldo', meta: { type: 'num' }, cell: ({ row, getValue }) => <span className="cf-mono">{money(getValue(), row.original.currency, 2)}</span> },
  {
    id: 'estado',
    header: 'Estado',
    accessorFn: (s) => (s.proxima ? 'Próxima' : SCHEDULE_STATUS[s.status]?.label ?? s.status),
    cell: ({ row, getValue }) => {
      const condonada = Number(row.original.late_fee_waived) || 0;
      return (
        <>
          {row.original.proxima ? (
            <span className="cf-pill cf-pill--soon">Próxima</span>
          ) : (
            <span className={SCHEDULE_STATUS[row.original.status]?.cls ?? 'cf-badge'}>{getValue()}</span>
          )}
          {/* Sin columna nueva (la tabla densa cabe a 1440 px): segunda línea bajo el estado. */}
          {condonada > 0 ? (
            <span className="cf-pay-waived whitespace-nowrap">
              Mora condonada <span className="cf-mono">{money(condonada, row.original.currency, 2)}</span>
            </span>
          ) : null}
        </>
      );
    },
  },
];

export function AmortizationPanel({
  schedules,
  principal,
  totalInterest,
  totalAmount,
  interestType,
  status,
  currency,
}: {
  schedules: LoanSchedule[];
  principal: number;
  totalInterest: number;
  totalAmount: number;
  interestType: string;
  status: string;
  currency: string;
}) {
  const [filtro, setFiltro] = useState<Filtro>('all');
  const filas = useMemo<FilaCuota[]>(() => {
    const orden = [...schedules].sort((a, b) => a.installment_number - b.installment_number);
    const proxima = orden.find((s) => s.status !== 'paid' && s.status !== 'written_off');
    let saldo = Number(principal) || 0;
    return orden.map((s) => {
      saldo = Math.max(0, saldo - Number(s.principal_amount || 0));
      return { ...s, saldo, proxima: s === proxima && s.status !== 'overdue' };
    });
  }, [schedules, principal]);

  if (!schedules.length) {
    return (
      <Empty
        title="Todavía no hay calendario de cuotas"
        text={
          status === 'pending' || status === 'approved'
            ? 'Las cuotas se generan al desembolsar, con las fechas y montos del contrato.'
            : 'Este préstamo no tiene cuotas registradas.'
        }
      />
    );
  }

  const pagadas = filas.filter((s) => s.status === 'paid').length;
  const visibles = filas.filter((s) => (filtro === 'all' ? true : filtro === 'paid' ? s.status === 'paid' : s.status !== 'paid'));
  const opciones: { id: Filtro; label: string; n: number }[] = [
    { id: 'all', label: 'Todas', n: filas.length },
    { id: 'paid', label: 'Pagadas', n: pagadas },
    { id: 'pend', label: 'Pendientes', n: filas.length - pagadas },
  ];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Cuotas">
          {opciones.map((o) => (
            <button key={o.id} type="button" className="cf-filter" aria-pressed={filtro === o.id} onClick={() => setFiltro(o.id)}>
              {o.label} <span className="cf-filter__count">{o.n}</span>
            </button>
          ))}
        </div>
        <span className="text-[12px] text-sage-600">Método {METHOD_DESC[interestType]?.toLowerCase() ?? interestType}</span>
      </div>
      <div className="cf-table-scroll">
        <DataTable
          columns={CUOTA_COLUMNS}
          data={visibles}
          className="cf-table--dense"
          initialSort={{ id: 'n', desc: false }}
          footer={
            <tr className="cf-table__totals">
              <td colSpan={2} className="font-medium">
                Totales
              </td>
              <td className="cf-num cf-amount">{money(principal, currency, 2)}</td>
              <td className="cf-num cf-amount">{money(totalInterest, currency, 2)}</td>
              <td className="cf-num cf-amount">{money(totalAmount, currency, 2)}</td>
              <td colSpan={3} />
            </tr>
          }
        />
      </div>
    </div>
  );
}

/** Cuotas en teléfono: una fila por cuota. `metodoDe` = método del pago que la saldó (si los pagos cargaron). */
export function CuotasFilas({ schedules, metodoDe, status }: { schedules: LoanSchedule[]; metodoDe: Record<string, string>; status: string }) {
  const orden = useMemo(() => [...schedules].sort((a, b) => a.installment_number - b.installment_number), [schedules]);
  if (!orden.length) {
    return (
      <p className="m-lista-vacio">
        {status === 'pending' || status === 'approved' ? 'Las cuotas se generan al desembolsar.' : 'Este préstamo no tiene cuotas registradas.'}
      </p>
    );
  }
  const proxima = orden.find((s) => s.status !== 'paid' && s.status !== 'written_off');
  return (
    <ul className="m-lista">
      {orden.map((s) => {
        const pagada = s.status === 'paid';
        const pagadaEl = s.paid_date ?? s.actual_payment_date ?? null;
        const metodo = metodoDe[s.id];
        const condonada = Number(s.late_fee_waived) || 0;
        const detalle = pagada
          ? ['pagada', pagadaEl ? diaMes(pagadaEl) : null, metodo ? `· ${metodo}` : null].filter(Boolean).join(' ')
          : `capital ${amount(s.principal_amount)} · interés ${amount(s.interest_amount)}`;
        let fin: React.ReactNode;
        if (pagada) fin = <MEstado tono="ok">PAGADA</MEstado>;
        else if (s.status === 'overdue') fin = <MEstado tono="mora">{`${s.days_overdue || Math.max(1, -diasHasta(s.due_date))} D`}</MEstado>;
        else if (s === proxima) fin = <MEstado tono="info">PRÓXIMA</MEstado>;
        else if (s.status === 'partial') fin = <MEstado tono="neutro">Parcial</MEstado>;
        else if (s.status === 'written_off') fin = <MEstado tono="neutro">Castigada</MEstado>;
        else fin = <span className="m-prog">Programada</span>;
        return (
          <li key={s.id}>
            <MRow
              inicio={<span className="m-cuota__n">{s.installment_number}</span>}
              titulo={<span className="font-mono">{fechaCelda(s.due_date)}</span>}
              detalle={condonada > 0 ? `${detalle} · mora condonada ${amount(condonada)}` : detalle}
              fin={<>{!pagada && <small>{simboloMoneda(s.currency)}</small>}{amount(s.total_amount)}</>}
              finDetalle={fin}
            />
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------------- pagos

const PAYMENT_STATUS: Record<string, { label: string; cls: string }> = {
  completed: { label: 'Aplicado', cls: 'cf-badge--activo' },
  pending: { label: 'Pendiente', cls: 'cf-badge--pendiente' },
  reversed: { label: 'Revertido', cls: 'cf-badge--inactivo' },
  cancelled: { label: 'Anulado', cls: 'cf-badge--inactivo' },
  failed: { label: 'Fallido', cls: 'cf-badge--inactivo' },
};

export function PaymentsPanel({ payments, cuotaDe }: { payments: LoanPayment[]; cuotaDe: Record<string, number> }) {
  const columns = useMemo<ColumnDef<LoanPayment, any>[]>(
    () => [
      {
        id: 'fecha',
        header: 'Fecha',
        accessorKey: 'payment_date',
        meta: { type: 'date' },
        cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{fechaCelda(getValue())}</span>,
      },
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
      {
        id: 'cuota',
        header: 'Cuota',
        accessorFn: (p) => (p.schedule ? cuotaDe[p.schedule] ?? null : null),
        meta: { type: 'num' },
        cell: ({ getValue }) => <span className="cf-mono">{getValue() ?? '—'}</span>,
      },
      { id: 'metodo', header: 'Método', accessorFn: (p) => PAYMENT_METHOD[p.payment_method] ?? p.payment_method },
      {
        id: 'estado',
        header: 'Estado',
        accessorFn: (p) => PAYMENT_STATUS[p.status]?.label ?? p.status,
        cell: ({ row, getValue }) => <span className={`cf-badge ${PAYMENT_STATUS[row.original.status]?.cls ?? 'cf-badge--inactivo'}`}>{getValue()}</span>,
      },
      { id: 'monto', header: 'Monto', accessorKey: 'amount', meta: { type: 'num' }, cell: ({ row, getValue }) => <span className="cf-amount">{money(getValue(), row.original.currency, 2)}</span> },
    ],
    [cuotaDe],
  );
  if (!payments.length) return <Empty title="Sin pagos" text="Cuando el cliente pague una cuota, aparecerá aquí." />;
  return (
    <div className="cf-table-scroll">
      <DataTable columns={columns} data={payments} initialSort={{ id: 'fecha', desc: true }} />
    </div>
  );
}

/** Comprobantes fiscales del préstamo: los de cada cobro y las notas de crédito de los reversos. */
export function ComprobantesPanel({ invoices, total = invoices.length }: { invoices: Invoice[]; total?: number }) {
  const columns = useMemo<ColumnDef<Invoice, any>[]>(
    () => [
      {
        id: 'fecha',
        header: 'Fecha',
        accessorKey: 'issue_date',
        meta: { type: 'date' },
        cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{fechaCelda(getValue())}</span>,
      },
      {
        id: 'encf',
        header: 'e-NCF',
        accessorFn: (i) => i.encf_number ?? '',
        cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{getValue() || '—'}</span>,
      },
      {
        id: 'tipo',
        header: 'Tipo',
        accessorFn: (i) => (i.origin === 'reverso' ? `Nota de crédito E${i.ecf_type}` : `E${i.ecf_type}`),
        cell: ({ getValue }) => <span className="whitespace-nowrap">{getValue()}</span>,
      },
      {
        id: 'cobro',
        header: 'Cobro',
        accessorFn: (i) => i.payment_number ?? '',
        cell: ({ row, getValue }) =>
          row.original.payment ? (
            <Link href={`/payments/${row.original.payment}`} className="cf-mono hover:underline">
              {getValue()}
            </Link>
          ) : (
            <span className="cf-mono">—</span>
          ),
      },
      {
        id: 'monto',
        header: 'Monto',
        accessorFn: (i) => Number(i.total),
        meta: { type: 'num' },
        cell: ({ row }) => <span className="cf-amount">{money(row.original.total, row.original.total_currency || 'DOP', 2)}</span>,
      },
      {
        id: 'estado',
        header: 'Estado',
        accessorFn: (i) => INVOICE_STATUS_LABELS[i.status] ?? i.status_display ?? i.status,
        cell: ({ row, getValue }) => (
          <span className={`cf-badge ${['accepted', 'conditionally_accepted'].includes(row.original.status) ? 'cf-badge--activo' : row.original.status === 'rejected' ? 'cf-badge--vencido' : 'cf-badge--pendiente'}`}>
            {getValue()}
          </span>
        ),
      },
    ],
    [],
  );
  return (
    <section className="mt-10" aria-labelledby="comprobantes-fiscales">
      <h2 id="comprobantes-fiscales" className="cf-sec__title mb-3">
        Comprobantes fiscales
      </h2>
      {invoices.length ? (
        <>
          <div className="cf-table-scroll">
            <DataTable columns={columns} data={invoices} initialSort={{ id: 'fecha', desc: true }} />
          </div>
          {total > invoices.length ? (
            <p className="mt-2 text-[12px] text-sage-600">{`Mostrando ${invoices.length} de ${total}`}</p>
          ) : null}
        </>
      ) : (
        <p className="text-[12px] text-sage-600">Sin comprobantes fiscales: los cobros con interés o mora los generan al registrarse.</p>
      )}
    </section>
  );
}

/** Pagos en teléfono: una fila por pago, con enlace al recibo. */
export function PagosFilas({ payments, cuotaDe }: { payments: LoanPayment[]; cuotaDe: Record<string, number> }) {
  if (!payments.length) return <p className="m-lista-vacio">Sin pagos todavía.</p>;
  const orden = [...payments].sort((a, b) => b.payment_date.localeCompare(a.payment_date));
  return (
    <ul className="m-lista">
      {orden.map((p) => {
        const st = PAYMENT_STATUS[p.status]?.label ?? p.status;
        const cuota = p.schedule ? cuotaDe[p.schedule] : undefined;
        return (
          <li key={p.id}>
            <MRow
              href={`/payments/${p.id}`}
              titulo={<span className="font-mono">{p.payment_number}</span>}
              detalle={[fechaCelda(p.payment_date), PAYMENT_METHOD[p.payment_method] ?? p.payment_method, cuota ? `cuota ${cuota}` : null].filter(Boolean).join(' · ')}
              fin={<><small>{simboloMoneda(p.currency)}</small>{amount(p.amount, 2)}</>}
              finDetalle={<MEstado tono={p.status === 'completed' ? 'ok' : p.status === 'pending' ? 'info' : 'neutro'}>{st}</MEstado>}
            />
          </li>
        );
      })}
    </ul>
  );
}

// -------------------------------------------------- condonaciones de mora

/** Condonaciones del préstamo (vigentes y anuladas), con «Anular» para quien puede condonar. */
export function WaiversPanel({ waivers, canVoid, onVoid }: { waivers: LateFeeWaiver[]; canVoid: boolean; onVoid: (w: LateFeeWaiver) => void }) {
  return (
    <section className="cf-waivers" aria-label="Condonaciones de mora">
      <div className="cf-rail-h">
        <span>Condonaciones de mora</span>
      </div>
      <ul>
        {waivers.map((w) => {
          const anulada = !!w.voided_at;
          const meta = [
            w.reason,
            w.authorized_by ? `autorizó ${w.authorized_by.name}` : null,
            w.created_by ? `registró ${w.created_by.name}` : null,
            fecha(w.created_at),
          ].filter(Boolean);
          return (
            <li key={w.id} className={`cf-waiver${anulada ? ' cf-waiver--voided' : ''}`}>
              <div className="cf-waiver__main">
                <div className="cf-waiver__title">
                  Cuota {w.installment_number} · <span className="cf-mono">{money(w.amount, w.currency)}</span>
                </div>
                <div className="cf-waiver__meta">{meta.join(' · ')}</div>
                {anulada ? (
                  <div className="cf-waiver__meta">
                    Anulada{w.voided_by ? ` por ${w.voided_by.name}` : ''} el {fecha(w.voided_at)}
                    {w.void_reason ? ` · ${w.void_reason}` : ''}
                  </div>
                ) : null}
              </div>
              {anulada ? (
                <span className="cf-badge cf-badge--inactivo">Anulada</span>
              ) : canVoid ? (
                <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={() => onVoid(w)}>
                  Anular
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------- garantías y garantes

const COLLATERAL_LABEL: Record<string, string> = Object.fromEntries(COLLATERAL_TYPES.map((c) => [c.value, c.label]));
const COLLATERAL_STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: 'Vigente', cls: 'cf-badge--activo' },
  released: { label: 'Liberada', cls: 'cf-badge--liquidado' },
  liquidated: { label: 'Ejecutada', cls: 'cf-badge--vencido' },
};
const GUARANTOR_STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: 'Vigente', cls: 'cf-badge--activo' },
  released: { label: 'Liberado', cls: 'cf-badge--liquidado' },
  defaulted: { label: 'En mora', cls: 'cf-badge--mora' },
};

export function GuaranteesPanel({
  collaterals,
  guarantors,
  guarantorsGate,
}: {
  collaterals: Collateral[];
  guarantors: LoanGuarantor[];
  /** Estado de carga de los garantes (null cuando ya cargaron). */
  guarantorsGate: ReactNode;
}) {
  return (
    <div>
      <div className="cf-rail-h">
        <span>Garantía real</span>
      </div>
      {collaterals.length ? (
        <ul>
          {collaterals.map((c) => {
            const st = COLLATERAL_STATUS[c.status] ?? { label: c.status, cls: 'cf-badge--inactivo' };
            return (
              <li key={c.id} className="cf-doc-row">
                <span className="cf-doc-row__ico" aria-hidden="true">
                  {(COLLATERAL_LABEL[c.collateral_type] ?? 'G').slice(0, 3).toUpperCase()}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-medium break-words">
                    {COLLATERAL_LABEL[c.collateral_type] ?? c.collateral_type}
                    {c.description ? ` · ${c.description}` : ''}
                  </div>
                  <div className="font-mono text-[11px] text-sage-600">tasado en {money(c.appraisal_value ?? c.estimated_value, c.currency)}</div>
                </div>
                <span className={`cf-badge ${st.cls}`}>{st.label}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="py-4 text-[13px] text-sage-700">Sin garantía real.</p>
      )}

      <div className="cf-rail-h mt-6">
        <span>Garantes</span>
      </div>
      {guarantorsGate ??
        (guarantors.length ? (
          <ul>
            {guarantors.map((g) => {
              const st = GUARANTOR_STATUS[g.status] ?? { label: g.status_display || g.status, cls: 'cf-badge--inactivo' };
              return (
                <li key={g.id} className="flex items-center gap-4 py-4 cf-rule-b">
                  <span className="cf-avatar cf-avatar--md cf-avatar--forest" aria-hidden="true">
                    {iniciales(g.full_name)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-medium">
                      {g.full_name} {g.relationship_display ? <span className="font-normal text-sage-600">· {g.relationship_display.toLowerCase()}</span> : null}
                    </div>
                    <div className="font-mono text-[11px] text-sage-600">
                      {[formatDisplayIDNumber(g.id_number, g.id_type), telRD(g.phone)].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <span className={`cf-badge ${st.cls}`}>{st.label}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="py-4 text-[13px] text-sage-700">Sin garantes registrados.</p>
        ))}
    </div>
  );
}

// -------------------------------------------------------------- documentos

/** «2 de 2 firmas»: cliente y oficial, más el testigo si el contrato lo lleva. */
export function firmas(c: LoanContract): { hechas: number; total: number } {
  const partes = [c.customer_signed_at, c.officer_signed_at];
  if (c.witness_name) partes.push(c.witness_signed_at);
  return { hechas: partes.filter(Boolean).length, total: partes.length };
}

export function DocumentsPanel({
  contract,
  canViewContract,
  hasSchedule,
  onDownloadSchedule,
}: {
  contract: LoanContract | null;
  canViewContract: boolean;
  hasSchedule: boolean;
  onDownloadSchedule: () => void;
}) {
  if (!contract && !hasSchedule) {
    return <Empty title="Sin documentos" text="El contrato se genera junto con la solicitud; la tabla de amortización, al desembolsar." />;
  }
  return (
    <ul className="cf-rule-t">
      {contract
        ? (() => {
            const st = CONTRACT_STATUS[contract.status] ?? { label: contract.status, cls: 'cf-badge--inactivo' };
            const { hechas, total } = firmas(contract);
            const detalle = [
              `${hechas} de ${total} firmas`,
              contract.customer_signed_at ? `cliente ${fecha(contract.customer_signed_at)}` : 'falta el cliente',
              contract.officer_signed_at ? `oficial ${fecha(contract.officer_signed_at)}` : 'falta el oficial',
              contract.witness_name ? (contract.witness_signed_at ? `testigo ${fecha(contract.witness_signed_at)}` : 'falta el testigo') : null,
            ]
              .filter(Boolean)
              .join(' · ');
            const titulo = `${contract.contract_number}${contract.template_name ? ` · ${contract.template_name}` : ''}`;
            return (
              <li className="cf-doc-row">
                <span className="cf-doc-row__ico" aria-hidden="true">
                  CT
                </span>
                <div className="flex-1 min-w-0">
                  {canViewContract ? (
                    <Link href={`/contracts/${contract.id}`} className="text-[13px] font-medium hover:underline break-words">
                      {titulo}
                    </Link>
                  ) : (
                    <span className="text-[13px] font-medium break-words">{titulo}</span>
                  )}
                  <div className="text-[11px] text-sage-600">{detalle}</div>
                </div>
                <span className={`cf-badge ${st.cls}`}>{st.label}</span>
              </li>
            );
          })()
        : null}
      {hasSchedule ? (
        <li className="cf-doc-row">
          <span className="cf-doc-row__ico" aria-hidden="true">
            PDF
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-medium">Tabla de amortización</div>
            <div className="text-[11px] text-sage-600">balance de cuotas al día de hoy</div>
          </div>
          <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" onClick={onDownloadSchedule}>
            <FileText aria-hidden="true" />
            Descargar
          </button>
        </li>
      ) : null}
    </ul>
  );
}

// --------------------------------------------------------------- actividad

const ESTADO_PRESTAMO: Record<string, string> = {
  pending: 'Por aprobar',
  approved: 'Aprobado',
  active: 'Activo',
  paid: 'Liquidado',
  defaulted: 'En mora',
  written_off: 'Castigado',
  rejected: 'Rechazado',
};

const CAMPO: Record<string, string> = {
  principal_amount: 'monto',
  interest_rate: 'tasa',
  term_months: 'plazo',
  payment_frequency: 'frecuencia',
  interest_type: 'método',
  loan_type: 'tipo',
  purpose: 'propósito',
  notes: 'notas',
  loan_officer: 'oficial',
  outstanding_balance: 'balance',
  total_paid: 'pagado',
  late_fees: 'mora',
  first_payment_date: 'primer pago',
  disbursement_date: 'desembolso',
};

function hora(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit', hour12: false });
}

const CONDONACION: Record<string, string> = {
  late_fee_waive: 'Mora condonada',
  late_fee_waive_void: 'Condonación anulada',
  late_fee_waive_auth_failed: 'Código de autorización rechazado',
};

/** «Cuota 3 · RD$ 200.00 · autorizó Ana» (moneda de `extra_data.currency`) del `extra_data` de una condonación o su anulación. */
function detalleCondonacion(l: AuditLog): string | null {
  if (!(l.action in CONDONACION)) return null;
  const x = (l.extra_data ?? {}) as Record<string, any>;
  if (l.action === 'late_fee_waive_auth_failed') return x.authorizer_name ? `autorizador ${x.authorizer_name}` : null;
  return [
    x.installment_number != null ? `Cuota ${x.installment_number}` : null,
    x.amount ? money(x.amount, x.currency ?? 'DOP') : null,
    x.authorized_by?.name ? `autorizó ${x.authorized_by.name}` : null,
    x.reason ? String(x.reason) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function titulo(l: AuditLog): { title: string; ok: boolean } {
  if (l.action in CONDONACION) return { title: CONDONACION[l.action], ok: false };
  if (l.action === 'create') return { title: 'Solicitud creada', ok: false };
  const estado = l.changes?.status;
  if (estado?.new) {
    const nuevo = ESTADO_PRESTAMO[estado.new] ?? estado.new;
    const t: Record<string, string> = { approved: 'Aprobado', rejected: 'Rechazado', active: 'Desembolsado', paid: 'Liquidado' };
    return { title: t[estado.new] ?? `Estado: ${nuevo}`, ok: estado.new === 'active' || estado.new === 'paid' };
  }
  const tipos: Record<string, string> = { approve: 'Aprobado', reject: 'Rechazado', disburse: 'Desembolsado', payment: 'Pago registrado', delete: 'Préstamo eliminado' };
  return { title: tipos[l.action] ?? 'Datos actualizados', ok: l.action === 'disburse' || l.action === 'payment' };
}

export function ActivityPanel({ logs }: { logs: AuditLog[] }) {
  if (!logs.length) return <Empty title="Sin actividad" text="La solicitud, la aprobación, el desembolso, las condonaciones de mora y los cambios del préstamo aparecerán aquí." />;
  return (
    <ol className="cf-tl mt-2">
      {logs.map((l) => {
        const { title, ok } = titulo(l);
        const campos = Object.keys(l.changes ?? {})
          .filter((k) => k !== 'status')
          .map((k) => CAMPO[k])
          .filter(Boolean);
        return (
          <li key={l.id} className={`cf-tl__item${ok ? ' cf-tl__item--ok' : ''}`}>
            <div className="cf-tl__time">
              {fecha(l.timestamp)} · {hora(l.timestamp)}
            </div>
            <div className="cf-tl__title">{title}</div>
            <div className="cf-tl__meta">
              {[l.user_name || l.user_email, detalleCondonacion(l), campos.length ? campos.join(', ') : null].filter(Boolean).join(' · ')}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

