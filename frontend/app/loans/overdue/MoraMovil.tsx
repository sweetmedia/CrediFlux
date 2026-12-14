import { X } from 'lucide-react';
import { MChip, MChips, MEstado, MBuscar, MIniciales, MKpi, MKpis, MMas, MOrden, MRow } from '@/components/mobile';
import type { DataTableSort } from '@/components/ui/data-table';
import type { OverdueBoard, OverdueRow } from '@/lib/api/loans';
import { amount } from '@/app/customers/format';
import { MontosPorMoneda } from '@/components/cf/MontosPorMoneda';
import { simboloMoneda } from '@/lib/utils/currency';

export interface TabMora {
  id: string;
  label: string;
  count?: number;
}

export interface MoraMovilProps {
  filas: OverdueRow[];
  total: number;
  resumen: OverdueBoard['resumen'] | undefined;
  tabs: TabMora[];
  tab: string;
  setTab: (id: string) => void;
  busqueda: string;
  setBusqueda: (v: string) => void;
  orden: DataTableSort | undefined;
  setOrden: (o: DataTableSort) => void;
  /** Sólo si hay otra página. */
  cargarMas?: () => void;
  cargando: boolean;
  error: string | null;
  reintentar: () => void;
  /** Nombre del cobrador por el que se filtra (`?collector=`), o null sin ese filtro. */
  cobrador?: string | null;
  quitarCobrador?: () => void;
}

/** Préstamos en mora en teléfono: mismos filtros, orden y paginación que la tabla; sin selección en lote. */
export default function MoraMovil(p: MoraMovilProps) {
  return (
    <main className="cf-root cf-screen px-4 pb-8 pt-4">
      <div className="m-lista-h">
        <h1>Préstamos en mora</h1>
      </div>
      <div className="mt-3">
        <MKpis>
          <MKpi etiqueta="Saldo en riesgo" valor={p.resumen ? <MontosPorMoneda montos={p.resumen.saldo_en_riesgo} decimales={2} /> : '—'} tono="alerta" />
          <MKpi etiqueta="Vencido" valor={p.resumen ? <MontosPorMoneda montos={p.resumen.vencido} decimales={2} /> : '—'} nota={p.resumen ? `${p.resumen.cuotas_vencidas} cuotas` : undefined} />
        </MKpis>
      </div>
      <div className="mt-3">
        <MBuscar valor={p.busqueda} onChange={p.setBusqueda} label="Buscar préstamos en mora" placeholder="Cliente, préstamo o teléfono" />
      </div>
      <div className="mt-3">
        <MChips label="Antigüedad de la mora">
          {p.tabs.map((t) => (
            <MChip key={t.id} activo={p.tab === t.id} contador={t.count} onClick={() => p.setTab(t.id)}>{t.label}</MChip>
          ))}
        </MChips>
      </div>
      {p.cobrador ? (
        <div className="mt-2">
          <span className="m-chip" aria-selected>
            Cobrador: {p.cobrador}
            <button
              type="button"
              className="ml-1 inline-flex items-center"
              aria-label={`Quitar filtro de cobrador: ${p.cobrador}`}
              onClick={p.quitarCobrador}
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </span>
        </div>
      ) : null}
      <div className="mt-2">
        <MOrden columnas={[{ id: 'dias', label: 'Días' }, { id: 'vencido', label: 'Vencido' }]} orden={p.orden} onChange={p.setOrden} />
      </div>

      {p.error ? (
        <div role="alert" className="m-lista-vacio">
          <p>{p.error}</p>
          <button type="button" className="m-mas__b mt-3" onClick={p.reintentar}>Reintentar</button>
        </div>
      ) : (
        <div aria-busy={p.cargando}>
          {p.filas.map((f) => (
            <MRow
              key={f.id}
              href={`/loans/${f.id}`}
              inicio={<MIniciales nombre={f.cliente} />}
              titulo={f.cliente}
              detalle={
                <>
                  {f.numero}
                  {f.collector_name ? ` · ${f.collector_name}` : null}
                  {f.collector_elegible === false ? <span className="text-flame-700"> (inactivo)</span> : null}
                </>
              }
              fin={<><small>{simboloMoneda(f.moneda)}</small><span>{amount(f.vencido, 2)}</span></>}
              finDetalle={<MEstado tono="mora">{`${f.dias} D`}</MEstado>}
            />
          ))}
          {p.filas.length === 0 && (
            <p className="m-lista-vacio">
              {p.cargando
                ? 'Cargando préstamos…'
                : p.busqueda || p.tab !== 'todos'
                  ? 'Ningún préstamo coincide con el filtro.'
                  : 'No hay préstamos en mora.'}
            </p>
          )}
        </div>
      )}
      <MMas mostradas={p.filas.length} total={p.total} onMas={p.cargarMas} cargando={p.cargando} />
    </main>
  );
}
