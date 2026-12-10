import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { ArrowLeft, Download, Printer, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { useParams } from '@/lib/navigation';
import Link from '@/lib/navigation/link';
import { SplitButton } from '@/components/cf/SplitButton';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { DataTable } from '@/components/ui/data-table';
import { ReversePaymentDialog } from '@/components/payments/ReversePaymentDialog';
import { paymentsAPI } from '@/lib/api/loans';
import { billingAPI } from '@/lib/api/billing';
import { ECF_TYPE_LABELS, type ECFType } from '@/types/billing';
import { auditAPI, type AuditLog } from '@/lib/api/audit';
import { apiFieldErrors } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import type { ComprobanteFiscalCobro, LoanPayment, PaymentAllocation } from '@/types';
import { useSource } from '../../customers/[id]/use-source';
import { SourceGate } from '../../customers/[id]/tabs';
import { simboloMoneda } from '@/lib/utils/currency';
import { PAYMENT_METHOD_LABEL, PAYMENT_STATUS, amount, fecha, fechaCelda, hora, money } from '../format';

/** «Impreso 3 veces · última por Ana el 10/12 3:40 pm». */
function textoImpresiones(imp: NonNullable<LoanPayment['impresiones']>): string {
  const veces = `Impreso ${imp.count} ${imp.count === 1 ? 'vez' : 'veces'}`;
  const d = imp.ultima ? new Date(imp.ultima.en) : null;
  if (!imp.ultima || !d || Number.isNaN(d.getTime())) return veces;
  const h = d.getHours();
  const reloj = `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
  const dia = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  return `${veces} · última por ${imp.ultima.por} el ${dia} ${reloj}`;
}

function num(v: number | string | null | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function plural(n: number, uno: string, varios: string): string {
  return `${n} ${n === 1 ? uno : varios}`;
}

/** Total de una línea del reparto (mora + interés + capital). */
function totalLinea(a: PaymentAllocation): number {
  return num(a.late_fee_paid) + num(a.interest_paid) + num(a.principal_paid);
}

function nombreCuota(a: PaymentAllocation): string {
  if (a.numero == null) return 'Abono a capital';
  return a.kind === 'abono' ? `Cuota ${a.numero} · abono` : `Cuota ${a.numero}`;
}

const ALLOCATION_COLUMNS = (fechaPago: string): ColumnDef<PaymentAllocation, any>[] => [
  {
    id: 'cuota',
    header: 'Cuota',
    accessorFn: (a) => a.numero,
    meta: { type: 'num' },
    cell: ({ row }) => <span className="cf-mono whitespace-nowrap">{nombreCuota(row.original)}</span>,
  },
  {
    id: 'vence',
    header: 'Vencía',
    accessorKey: 'vence',
    meta: { type: 'date' },
    cell: ({ getValue }) => <span className="cf-mono whitespace-nowrap">{fechaCelda(getValue())}</span>,
  },
  {
    id: 'mora',
    header: 'Mora',
    accessorFn: (a) => num(a.late_fee_paid),
    meta: { type: 'num' },
    cell: ({ getValue }) => <span className="cf-mono">{amount(getValue(), 2)}</span>,
  },
  {
    id: 'interes',
    header: 'Interés',
    accessorFn: (a) => num(a.interest_paid),
    meta: { type: 'num' },
    cell: ({ getValue }) => <span className="cf-mono">{amount(getValue(), 2)}</span>,
  },
  {
    id: 'capital',
    header: 'Capital',
    accessorFn: (a) => num(a.principal_paid),
    meta: { type: 'num' },
    cell: ({ getValue }) => <span className="cf-mono">{amount(getValue(), 2)}</span>,
  },
  {
    id: 'total',
    header: 'Total',
    accessorFn: totalLinea,
    meta: { type: 'num' },
    cell: ({ row, getValue }) => <span className="cf-amount">{money(getValue(), row.original.currency, 2)}</span>,
  },
  {
    id: 'queda',
    header: 'Queda',
    accessorFn: (a) => (a.completa ? 0 : num(a.falta)),
    meta: { type: 'num' },
    cell: ({ row }) => {
      const a = row.original;
      const condonado = num(a.interest_waived);
      // Lo que falta de una cuota ya vencida al pagar es atraso; de una futura, sólo pendiente.
      const vencida = !!a.vence && a.vence < fechaPago;
      return (
        <span className="whitespace-nowrap">
          {a.completa ? (
            <span className="cf-badge cf-badge--activo">Pagada</span>
          ) : (
            <span className={`cf-badge ${vencida ? 'cf-badge--vencido' : 'cf-badge--pendiente'}`}>Faltan {money(a.falta, a.currency)}</span>
          )}
          {condonado > 0 ? <span className="cf-pay-waived">interés condonado {money(condonado, a.currency)}</span> : null}
        </span>
      );
    },
  },
];

/** Qué dice la bitácora de cada evento del pago. */
function evento(l: AuditLog): { titulo: string; detalle: string | null; tono: string } {
  const extra = (l.extra_data ?? {}) as Record<string, unknown>;
  const texto = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  switch (l.action) {
    case 'create':
      return { titulo: 'Pago registrado', detalle: null, tono: ' cf-tl__item--ok' };
    case 'update':
      return { titulo: 'Pago actualizado', detalle: null, tono: '' };
    case 'payment_void': {
      const revertido = l.changes?.status?.new === 'reversed';
      const autorizo = texto((extra.authorized_by as { name?: string } | undefined)?.name);
      return {
        titulo: revertido ? 'Pago revertido' : 'Pago anulado',
        detalle: [autorizo ? `autorizó ${autorizo}` : null, texto(extra.reason)].filter(Boolean).join(' · ') || null,
        tono: ' cf-tl__item--warn',
      };
    }
    case 'payment_void_auth_failed':
      return {
        titulo: 'Código de autorización incorrecto',
        detalle: texto(extra.authorizer_name) ? `autoriza ${texto(extra.authorizer_name)}` : null,
        tono: ' cf-tl__item--warn',
      };
    default:
      return { titulo: l.action_display || 'Cambio en el pago', detalle: null, tono: '' };
  }
}

function Bitacora({ logs }: { logs: AuditLog[] }) {
  if (!logs.length) return <p className="pt-3 text-[12px] text-sage-600">Sin eventos registrados.</p>;
  return (
    <ol className="cf-tl mt-4">
      {logs.map((l) => {
        const e = evento(l);
        return (
          <li key={l.id} className={`cf-tl__item${e.tono}`}>
            <div className="cf-tl__time">
              {fecha(l.timestamp)} · {hora(l.timestamp)}
            </div>
            <div className="text-forest-900">{e.titulo}</div>
            <div className="mt-0.5 text-[11px] text-sage-600">
              {[l.user_name || l.user_email, e.detalle].filter(Boolean).join(' · ')}
            </div>
          </li>
        );
      })}
    </ol>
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

function Fila({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? 'font-mono tabular-nums' : undefined}>{children}</dd>
    </div>
  );
}

const EN_PROCESO = ['queued', 'signed', 'submitted'];
const ACEPTADOS = ['accepted', 'conditionally_accepted'];

/** Comprobante fiscal (e-CF) del cobro: aceptado, en proceso, rechazado o anulado con su nota de crédito. */
function ComprobanteFiscal({ c, puedeVerXml }: { c: ComprobanteFiscalCobro; puedeVerXml: boolean }) {
  const [bajando, setBajando] = useState(false);
  const aceptado = ACEPTADOS.includes(c.status);
  const anulado = c.status === 'cancelled';
  const tipo = `E${c.ecf_type}${ECF_TYPE_LABELS[c.ecf_type as ECFType] ? ` · ${ECF_TYPE_LABELS[c.ecf_type as ECFType]}` : ''}`;

  const bajarXml = async () => {
    setBajando(true);
    try {
      await billingAPI.downloadXml(c.id, c.encf_number);
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'No se pudo descargar el XML del comprobante.');
    } finally {
      setBajando(false);
    }
  };

  return (
    <section className="cf-pay-sec">
      <div className="cf-pay-sec__head">
        <h2 className="cf-sec__title">Comprobante fiscal</h2>
      </div>
      {EN_PROCESO.includes(c.status) ? (
        <p className="text-[13px] text-sage-700">
          Comprobante fiscal en proceso
          <span className="block text-[12px] text-sage-600">Se envía a la DGII en segundo plano; el cobro no depende de eso.</span>
        </p>
      ) : (
        <>
          {c.status === 'rejected' ? (
            <div role="alert" className="cf-alert-flame mb-3">
              <span>
                El comprobante fue rechazado por la DGII. Revíselo y vuelva a emitirlo en{' '}
                <Link href="/billing/pendientes" className="underline">
                  Pendientes e-CF
                </Link>
                .
              </span>
            </div>
          ) : null}
          <dl className="cf-dl cf-pay-effect">
            <Fila label="e-NCF" mono>
              {c.encf_number ?? '—'}
            </Fila>
            <Fila label="Tipo">{tipo}</Fila>
            <Fila label="Estado">
              <span className={`cf-badge ${aceptado ? 'cf-badge--activo' : c.status === 'rejected' ? 'cf-badge--vencido' : 'cf-badge--inactivo'}`}>
                {anulado ? 'Anulado' : c.status_display}
              </span>
            </Fila>
            {c.security_code ? (
              <Fila label="Código de seguridad" mono>
                {c.security_code}
              </Fila>
            ) : null}
            {c.nota_credito ? (
              <Fila label="Nota de crédito" mono>
                {c.nota_credito.encf_number ?? '—'}
              </Fila>
            ) : null}
          </dl>
          {aceptado && (c.url_consulta || puedeVerXml) ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {c.url_consulta ? (
                <a href={c.url_consulta} target="_blank" rel="noopener noreferrer" className="cf-btn cf-btn--secondary cf-btn--sm">
                  Consultar en la DGII
                </a>
              ) : null}
              {puedeVerXml ? (
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={bajando} onClick={() => void bajarXml()}>
                  <Download aria-hidden="true" />
                  Descargar XML
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export default function PaymentDetailPage() {
  const params = useParams();
  const id = params.id as string;
  const can = useCan();

  const [payment, setPayment] = useState<LoanPayment | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revertir, setRevertir] = useState(false);
  const [version, setVersion] = useState(0);

  const cargar = useCallback(async () => {
    try {
      setPayment(await paymentsAPI.getPayment(id));
      setLoadError(null);
    } catch (err) {
      setLoadError(apiFieldErrors(err, {}).summary ?? 'No se pudo cargar el pago.');
    }
  }, [id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const verBitacora = can('settings.audit');
  const logsSrc = useSource<AuditLog[]>(
    verBitacora ? async () => (await auditAPI.getLogs({ object_id: id, page_size: 30 })).results ?? [] : null,
    [],
    `${id}:${version}`,
  );

  const columns = useMemo(() => ALLOCATION_COLUMNS(payment?.payment_date ?? ''), [payment?.payment_date]);

  /** Abre la pestaña al hacer clic (si no, Safari/iOS la bloquea) y le pone el PDF al llegar. */
  const imprimir = async () => {
    const ventana = window.open('', '_blank');
    if (ventana) ventana.opener = null;
    try {
      const blob = await paymentsAPI.getReceiptPreview(id);
      const url = URL.createObjectURL(blob);
      if (ventana && !ventana.closed) {
        ventana.location.href = url;
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = `recibo-${payment?.payment_number ?? id}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast.info('El navegador no abrió otra pestaña: el recibo se descargó.');
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      void cargar(); // el servidor registró la impresión: actualiza «Impreso N veces»
    } catch {
      ventana?.close();
      toast.error('No se pudo abrir el recibo.');
    }
  };

  const descargar = async (formato?: 'media-carta' | 'ticket') => {
    try {
      await (formato ? paymentsAPI.downloadReceipt(id, formato) : paymentsAPI.downloadReceipt(id));
      void cargar();
    } catch {
      toast.error('No se pudo descargar el recibo.');
    }
  };

  if (loadError && !payment) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          <div role="alert" className="cf-empty">
            <p className="cf-empty__title">No se pudo abrir el pago</p>
            <p className="cf-empty__text">{loadError}</p>
            <div className="cf-empty__actions">
              <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void cargar()}>
                Reintentar
              </button>
              <Link href="/payments" className="cf-btn cf-btn--ghost">
                Volver a pagos
              </Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (!payment) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy="true">
        <p className="mx-auto max-w-[1400px] py-16 text-center text-[13px] text-sage-600">Cargando pago…</p>
      </main>
    );
  }

  const estado = PAYMENT_STATUS[payment.status] ?? { label: payment.status, cls: 'cf-badge--inactivo' };
  const metodo = PAYMENT_METHOD_LABEL[payment.payment_method] ?? payment.payment_method;
  const lineas = payment.allocations ?? [];
  const efecto = payment.efecto ?? null;
  const mora = num(payment.late_fee_paid);
  const conMora = lineas.filter((a) => num(a.late_fee_paid) > 0).length;
  const conInteres = lineas.filter((a) => num(a.interest_paid) > 0).length;
  const condonado = lineas.reduce((s, a) => s + num(a.interest_waived), 0);
  const horaPago = hora(payment.created_at);
  const puedeRevertir = payment.status === 'completed' && can('payments.void');
  const verRecibo = can('payments.receipt');

  const kpis: KpiItem[] = [
    {
      label: 'Monto recibido',
      currency: simboloMoneda(payment.currency),
      value: amount(payment.amount, 2),
      hint: `${metodo} · ${payment.reference_number ? `ref. ${payment.reference_number}` : 'sin referencia'}`,
    },
    { label: 'A capital', currency: simboloMoneda(payment.currency), value: amount(payment.principal_paid, 2), hint: 'baja el balance del préstamo' },
    {
      label: 'A interés',
      currency: simboloMoneda(payment.currency),
      value: amount(payment.interest_paid, 2),
      hint: [conInteres ? plural(conInteres, 'cuota', 'cuotas') : null, condonado > 0 ? `condonado ${money(condonado, payment.currency)}` : null]
        .filter(Boolean)
        .join(' · ') || '—',
    },
    {
      label: 'A mora',
      currency: simboloMoneda(payment.currency),
      value: amount(mora, 2),
      tone: mora > 0 ? 'overdue' : 'default',
      hint: conMora ? `${plural(conMora, 'cuota', 'cuotas')} con mora` : 'sin mora',
    },
  ];

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <ReversePaymentDialog
        open={revertir}
        onOpenChange={setRevertir}
        paymentId={id}
        paymentNumber={payment.payment_number}
        customer={payment.customer_name}
        amount={payment.amount}
        currency={payment.currency}
        balanceAntes={efecto?.balance_antes}
        balanceDespues={efecto?.balance_despues}
        cuotasLabel={payment.cuotas_label}
        onReversed={async () => {
          toast.success('Pago revertido');
          setVersion((v) => v + 1);
          await cargar();
        }}
      />
      <div className="mx-auto max-w-[1400px] min-w-0">
        <Link href="/payments" className="mb-5 inline-flex items-center gap-1.5 text-[12px] text-sage-600 transition-colors hover:text-forest-900">
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Pagos
        </Link>

        <header className="cf-page-header">
          <div className="min-w-0">
            <div className="cf-page-header__eyebrow">
              {`Pago — ${fechaCelda(payment.payment_date)}${horaPago ? ` · ${horaPago}` : ''}`}
            </div>
            <div className="flex flex-wrap items-baseline gap-3">
              <h1 className="cf-page-header__title tabular-nums">{payment.payment_number}</h1>
              <span className={`cf-badge ${estado.cls}`}>{estado.label}</span>
            </div>
            <p className="cf-page-header__desc">
              {payment.customer_id ? (
                <Link href={`/customers/${payment.customer_id}`} className="font-medium text-forest-900 hover:underline">
                  {payment.customer_name}
                </Link>
              ) : (
                payment.customer_name
              )}{' '}
              pagó <span className="cf-mono">{money(payment.amount, payment.currency)}</span> en {metodo.toLowerCase()}
              {payment.cuotas_label ? `: ${payment.cuotas_label} de ` : ' al préstamo '}
              <Link
                href={`/loans/${payment.loan}`}
                className="cf-mono underline decoration-forest-900/25 underline-offset-4"
              >
                {payment.loan_number}
              </Link>
              .
            </p>
            {verRecibo && payment.impresiones && payment.impresiones.count > 0 ? (
              <p className="mt-1 text-[11px] text-sage-600">{textoImpresiones(payment.impresiones)}</p>
            ) : null}
          </div>
          <div className="cf-page-header__actions">
            {verRecibo ? (
              <>
                <button type="button" className="cf-btn cf-btn--secondary" onClick={() => void imprimir()}>
                  <Printer aria-hidden="true" />
                  Imprimir
                </button>
                <SplitButton
                  onClick={() => void descargar()}
                  menuLabel="Formato del recibo"
                  options={[
                    { label: 'Media carta', onSelect: () => void descargar('media-carta') },
                    { label: 'Ticket 80 mm', onSelect: () => void descargar('ticket') },
                  ]}
                >
                  <Download aria-hidden="true" />
                  Descargar recibo
                </SplitButton>
              </>
            ) : null}
            {puedeRevertir ? (
              <button type="button" className="cf-btn cf-btn--secondary text-flame-700" onClick={() => setRevertir(true)}>
                <RotateCcw aria-hidden="true" />
                Revertir pago
              </button>
            ) : null}
          </div>
        </header>

        {payment.status === 'reversed' ? (
          <div className="cf-alert-flame cf-pay-reversed">
            <RotateCcw aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Revertido{payment.reversed_at ? ` el ${fecha(payment.reversed_at)} · ${hora(payment.reversed_at)}` : ''}
              {payment.reversal_reason ? `. Motivo: ${payment.reversal_reason}` : ''}. El préstamo ya no cuenta este pago.
            </span>
          </div>
        ) : null}

        <div className="py-8 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        <div className="cf-pay-detail">
          <div className="min-w-0">
            <section className="cf-pay-sec">
              <div className="cf-pay-sec__head">
                <h2 className="cf-sec__title">Cómo se aplicó</h2>
                <span className="cf-pay-sec__note">Según el orden de cobro que tiene configurado la financiera</span>
              </div>
              <div className="cf-pay-box cf-table-scroll">
                <DataTable
                  columns={columns}
                  data={lineas}
                  initialSort={{ id: 'cuota', desc: false }}
                  empty={
                    <span className="text-[12px] text-sage-600">
                      {payment.status === 'pending'
                        ? 'El reparto por cuota se hace al confirmar el pago.'
                        : 'Este pago no tiene reparto por cuota.'}
                    </span>
                  }
                  footer={
                    <tr className="cf-table__totals">
                      <td colSpan={2} className="text-[12px] text-sage-600">
                        Total del pago
                      </td>
                      <td className="cf-num cf-mono">{amount(payment.late_fee_paid, 2)}</td>
                      <td className="cf-num cf-mono">{amount(payment.interest_paid, 2)}</td>
                      <td className="cf-num cf-mono">{amount(payment.principal_paid, 2)}</td>
                      <td className="cf-num cf-amount">{amount(payment.amount, 2)}</td>
                      <td />
                    </tr>
                  }
                />
              </div>
            </section>

            {efecto ? (
              <section className="cf-pay-sec">
                <div className="cf-pay-sec__head">
                  <h2 className="cf-sec__title">Efecto en el préstamo</h2>
                  {payment.status !== 'completed' ? <span className="cf-pay-sec__note">Lo que hizo este pago cuando se aplicó</span> : null}
                </div>
                <dl className="cf-dl cf-pay-effect">
                  <Fila label="Balance de capital" mono>
                    <s className="pay-struck mr-2">{money(efecto.balance_antes, payment.currency)}</s>
                    <span>{money(efecto.balance_despues, payment.currency)}</span>
                  </Fila>
                  <Fila label="Vencido pendiente" mono>
                    {money(efecto.vencido_pendiente, payment.currency)}
                  </Fila>
                  <Fila label="Cuotas" mono>
                    {`${efecto.pagadas} ${efecto.pagadas === 1 ? 'pagada' : 'pagadas'}${efecto.parcial != null ? ` · ${efecto.parcial} parcial` : ''}`}
                  </Fila>
                  <Fila label="Estado">
                    {num(efecto.vencido_pendiente) > 0 ? (
                      <span className="cf-badge cf-badge--vencido">Con atraso</span>
                    ) : (
                      <span className="cf-badge cf-badge--activo">Al día</span>
                    )}
                  </Fila>
                </dl>
              </section>
            ) : null}

            {payment.comprobante_fiscal ? <ComprobanteFiscal c={payment.comprobante_fiscal} puedeVerXml={can('billing.view')} /> : null}
          </div>

          <aside className="min-w-0 space-y-9">
            <Rail title="Recibo">
              <dl className="cf-dl">
                <Fila label="Recibo" mono>
                  {payment.payment_number}
                </Fila>
                <Fila label="Fecha" mono>
                  {`${fechaCelda(payment.payment_date)}${horaPago ? ` · ${horaPago}` : ''}`}
                </Fila>
                <Fila label="Método">{metodo}</Fila>
                {payment.reference_number ? (
                  <Fila label="Referencia" mono>
                    {payment.reference_number}
                  </Fila>
                ) : null}
                {payment.created_by_name ? <Fila label="Atendió">{payment.created_by_name}</Fila> : null}
                {payment.notes ? <Fila label="Notas">{payment.notes}</Fila> : null}
              </dl>
            </Rail>

            {verBitacora ? (
              <Rail title="Bitácora">
                {logsSrc.status === 'ok' ? (
                  <Bitacora logs={logsSrc.data} />
                ) : (
                  <SourceGate compact status={logsSrc.status} what="la bitácora" onRetry={logsSrc.retry} denied="" />
                )}
              </Rail>
            ) : null}
          </aside>
        </div>
      </div>
    </main>
  );
}
