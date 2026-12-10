import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { DataTable } from '@/components/ui/data-table';
import { ErrorState } from '@/components/ui/error-state';
import { billingAPI } from '@/lib/api/billing';
import { apiFieldErrors } from '@/lib/api/errors';
import { useCan } from '@/lib/permissions';
import { PENDIENTES_ECF_KEY } from '@/hooks/usePendientesEcf';
import { fechaCelda, money } from '@/app/customers/format';
import { INVOICE_ORIGIN_LABELS, type PendienteCobro, type PendienteFactura } from '@/types/billing';

/** «26 sep 2026 · 14:30» a la hora del dispositivo; vacío → «—». */
function fechaHora(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const dia = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hora = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${fechaCelda(dia)} · ${hora}`;
}

/** El mensaje en español del backend en un 400 (`{error}`); cualquier otro fallo, un texto fijo. */
function mensajeDeError(err: unknown, porDefecto: string): string {
  const response = (err as { response?: { status?: number; data?: { error?: unknown } } } | null)?.response;
  if (response?.status === 400 && typeof response.data?.error === 'string' && response.data.error.trim()) {
    return response.data.error;
  }
  return response ? porDefecto : apiFieldErrors(err, {}).summary ?? porDefecto;
}

const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));

function Vacio({ cargando, children }: { cargando: boolean; children: string }) {
  return cargando ? (
    <p className="py-10 text-center text-[13px] text-sage-600">Cargando…</p>
  ) : (
    <div className="cf-empty">
      <p className="cf-empty__title">{children}</p>
    </div>
  );
}

function Seccion({ id, titulo, descripcion, children }: { id: string; titulo: string; descripcion: string; children: React.ReactNode }) {
  return (
    <section className="mt-8" aria-labelledby={id}>
      <h2 id={id} className="text-[15px] font-semibold text-forest-900">
        {titulo}
      </h2>
      <p className="mb-3 mt-1 text-[13px] text-sage-600">{descripcion}</p>
      <div className="cf-table-scroll">{children}</div>
    </section>
  );
}

export default function PendientesEcfPage() {
  const can = useCan();
  const queryClient = useQueryClient();
  const puedeEnviar = can('billing.submit');
  const puedeCrear = can('billing.create');
  const [ocupados, setOcupados] = useState<Set<string>>(new Set());

  const pendientes = useQuery({ queryKey: PENDIENTES_ECF_KEY, queryFn: () => billingAPI.getPendientes() });
  const data = pendientes.data;
  const cargando = pendientes.isLoading;

  const ejecutar = async <T,>(id: string, accion: () => Promise<T>, ok: string | ((r: T) => string), fallo: string) => {
    setOcupados((prev) => new Set(prev).add(id));
    try {
      const resultado = await accion();
      toast.success(typeof ok === 'function' ? ok(resultado) : ok);
      await queryClient.invalidateQueries({ queryKey: PENDIENTES_ECF_KEY });
    } catch (err) {
      toast.error(mensajeDeError(err, fallo));
      // Un 400/404 suele ser una fila vieja (otro la resolvió): se refresca la lista.
      const codigo = (err as { response?: { status?: number } } | null)?.response?.status;
      if (codigo === 400 || codigo === 404) await queryClient.invalidateQueries({ queryKey: PENDIENTES_ECF_KEY });
    } finally {
      setOcupados((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const reintentar = (f: PendienteFactura) =>
    ejecutar(f.id, () => billingAPI.reintentarComprobante(f.id), 'El comprobante se enviará en breve.', 'No se pudo reintentar el comprobante.');
  const reemitir = (f: PendienteFactura) =>
    ejecutar(
      f.id,
      () => billingAPI.reemitirComprobante(f.id),
      // Sin objeto (cobro revertido, factura a mano, original anulado): el backend canceló el rechazado y dice por qué.
      (r) => r.message || 'Se creó un comprobante nuevo en cola.',
      'No se pudo reemitir el comprobante.',
    );
  const generar = (c: PendienteCobro) =>
    ejecutar(c.id, () => billingAPI.generarComprobanteDeCobro(c.id), 'Comprobante generado.', 'No se pudo generar el comprobante.');

  const columnasFactura = useMemo(() => {
    const comprobante: ColumnDef<PendienteFactura, any> = {
      id: 'comprobante',
      header: 'Comprobante',
      accessorFn: (f) => f.encf_number ?? '',
      cell: ({ row }) => (
        <>
          <span className="cf-mono font-medium">{row.original.encf_number || 'Sin e-NCF'}</span>
          <span className="cf-table__sub">{INVOICE_ORIGIN_LABELS[row.original.origin] ?? row.original.origin}</span>
        </>
      ),
    };
    const cobro: ColumnDef<PendienteFactura, any> = {
      id: 'cobro',
      header: 'Cobro',
      accessorFn: (f) => f.payment?.payment_number ?? '',
      cell: ({ row }) =>
        row.original.payment ? (
          <Link href={`/payments/${row.original.payment.id}`} className="cf-mono hover:underline">
            {row.original.payment.payment_number}
          </Link>
        ) : (
          <span className="cf-table__sub">—</span>
        ),
    };
    const cliente: ColumnDef<PendienteFactura, any> = {
      id: 'cliente',
      header: 'Cliente',
      accessorFn: (f) => f.customer?.nombre ?? '',
      cell: ({ row }) => (
        <>
          <span className="font-medium">{row.original.customer?.nombre ?? '—'}</span>
          {row.original.loan ? <span className="cf-table__sub cf-mono">{row.original.loan.numero}</span> : null}
        </>
      ),
    };
    const total: ColumnDef<PendienteFactura, any> = {
      id: 'total',
      header: 'Total',
      accessorFn: (f) => num(f.total),
      meta: { type: 'num' },
      cell: ({ row }) => <span className="cf-amount">{money(row.original.total, row.original.total_currency)}</span>,
    };
    const problemas: ColumnDef<PendienteFactura, any>[] = [
      comprobante,
      cobro,
      cliente,
      total,
      {
        id: 'intentos',
        header: 'Intentos',
        accessorKey: 'emit_attempts',
        meta: { type: 'num' },
        cell: ({ row }) => <span className="cf-mono">{row.original.emit_attempts}</span>,
      },
      {
        id: 'motivo',
        header: 'Motivo',
        accessorFn: (f) => f.last_error ?? '',
        cell: ({ row }) => <span className="text-[13px]">{row.original.last_error || 'Sin detalle del error'}</span>,
      },
      {
        id: 'acciones',
        header: 'Acciones',
        meta: { sortable: false },
        cell: ({ row }) => {
          const f = row.original;
          if (!puedeEnviar) return <span className="cf-table__sub">—</span>;
          const ocupado = ocupados.has(f.id);
          if (f.status === 'queued') {
            return (
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={ocupado} onClick={() => void reintentar(f)}>
                Reintentar
              </button>
            );
          }
          if (f.status === 'rejected') {
            return (
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={ocupado} onClick={() => void reemitir(f)}>
                Reemitir
              </button>
            );
          }
          return <span className="cf-table__sub">—</span>;
        },
      },
    ];
    const porEmitir: ColumnDef<PendienteFactura, any>[] = [
      comprobante,
      cobro,
      cliente,
      total,
      {
        id: 'proximo',
        header: 'Próximo envío',
        accessorFn: (f) => f.next_attempt_at ?? '',
        meta: { type: 'date' },
        cell: ({ row }) => <span className="cf-mono whitespace-nowrap">{fechaHora(row.original.next_attempt_at)}</span>,
      },
    ];
    return { problemas, porEmitir };
    // reintentar/reemitir sólo dependen de `ocupados` y del cliente de consultas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puedeEnviar, ocupados]);

  const columnasCobro = useMemo<ColumnDef<PendienteCobro, any>[]>(
    () => [
      {
        id: 'cobro',
        header: 'Cobro',
        accessorKey: 'payment_number',
        cell: ({ row }) => (
          <Link href={`/payments/${row.original.id}`} className="cf-mono font-medium hover:underline">
            {row.original.payment_number}
          </Link>
        ),
      },
      {
        id: 'fecha',
        header: 'Fecha',
        accessorKey: 'payment_date',
        meta: { type: 'date' },
        cell: ({ row }) => <span className="cf-mono whitespace-nowrap">{fechaCelda(row.original.payment_date)}</span>,
      },
      {
        id: 'facturable',
        header: 'Facturable',
        accessorFn: (c) => num(c.facturable),
        meta: { type: 'num' },
        cell: ({ row }) => <span className="cf-amount">{money(row.original.facturable, row.original.moneda)}</span>,
      },
      {
        id: 'acciones',
        header: 'Acciones',
        meta: { sortable: false },
        cell: ({ row }) => {
          const c = row.original;
          if (c.motivo === 'otra_moneda') {
            if (!puedeCrear) return <span className="cf-table__sub">Emitir a mano</span>;
            return (
              <Link href={`/billing/new?payment=${encodeURIComponent(c.id)}`} className="cf-btn cf-btn--secondary cf-btn--sm">
                Emitir a mano
              </Link>
            );
          }
          if (!puedeCrear) return <span className="cf-table__sub">—</span>;
          return (
            <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={ocupados.has(c.id)} onClick={() => void generar(c)}>
              Generar comprobante
            </button>
          );
        },
      },
    ],
    // generar sólo depende de `ocupados` y del cliente de consultas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [puedeCrear, ocupados],
  );

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow="Facturación"
          title="Pendientes de e-CF"
          subtitle="Comprobantes de cobros que no salieron, cobros sin comprobante y los que esperan su envío."
          actions={
            <Link href="/billing" className="cf-btn cf-btn--secondary">
              Facturas e-CF
            </Link>
          }
        />

        {pendientes.isError ? (
          <ErrorState
            variant="page"
            title="No se pudieron cargar los pendientes"
            message={apiFieldErrors(pendientes.error, {}).summary ?? 'No se pudo cargar la lista.'}
            onRetry={async () => {
              await pendientes.refetch();
            }}
          />
        ) : (
          <>
            <Seccion id="pend-problemas" titulo="Con problemas" descripcion="Rechazados por la DGII o con varios intentos fallidos: piden una acción.">
              <DataTable
                columns={columnasFactura.problemas}
                data={data?.con_problemas ?? []}
                labelledBy="pend-problemas"
                empty={<Vacio cargando={cargando}>No hay comprobantes con problemas.</Vacio>}
              />
            </Seccion>

            <Seccion id="pend-sin" titulo="Cobros sin comprobante" descripcion="Cobros con interés o mora que no generaron su comprobante.">
              <DataTable
                columns={columnasCobro}
                data={data?.sin_comprobante ?? []}
                labelledBy="pend-sin"
                empty={<Vacio cargando={cargando}>Todos los cobros tienen su comprobante.</Vacio>}
              />
            </Seccion>

            <Seccion id="pend-emitir" titulo="Por emitir" descripcion="En cola: se envían solos en su próximo intento.">
              <DataTable
                columns={columnasFactura.porEmitir}
                data={data?.por_emitir ?? []}
                labelledBy="pend-emitir"
                empty={<Vacio cargando={cargando}>No hay comprobantes en cola.</Vacio>}
              />
            </Seccion>
          </>
        )}
      </div>
    </main>
  );
}
