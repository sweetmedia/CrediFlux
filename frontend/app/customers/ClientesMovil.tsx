import Link from '@/lib/navigation/link';
import { MChip, MChips, MEstado, MBuscar, MIniciales, MMas, MOrden, MRow } from '@/components/mobile';
import type { DataTableSort } from '@/components/ui/data-table';
import type { CustomerListItem } from '@/lib/api/customers';
import { formatDisplayIDNumber } from '@/lib/utils/id-formatter';
import { useConfig } from '@/lib/contexts/ConfigContext';
import { simboloMoneda } from '@/lib/utils/currency';
import { amount } from './format';

export type FiltroClientesMovil = 'todos' | 'active' | 'mora';

export interface ClientesMovilProps {
  filas: CustomerListItem[];
  total: number;
  busqueda: string;
  setBusqueda: (v: string) => void;
  filtro: string;
  setFiltro: (f: FiltroClientesMovil) => void;
  conteos: Record<FiltroClientesMovil, number | undefined>;
  orden: DataTableSort | undefined;
  setOrden: (o: DataTableSort) => void;
  /** Sólo si hay otra página. */
  cargarMas?: () => void;
  cargando: boolean;
  error: string | null;
  reintentar: () => void;
}

const CHIPS: { id: FiltroClientesMovil; label: string }[] = [
  { id: 'todos', label: 'Todos' },
  { id: 'active', label: 'Activos' },
  { id: 'mora', label: 'En mora' },
];

function estado(c: CustomerListItem) {
  if (c.in_arrears) return <MEstado tono="mora">{c.days_in_arrears > 0 ? `${c.days_in_arrears} D` : 'Mora'}</MEstado>;
  if (c.total_balance > 0) return <MEstado tono="ok">Al día</MEstado>;
  return null;
}

/** Lista de clientes en teléfono: filas tocables con el mismo estado (búsqueda, filtro, orden, página) que la tabla. */
export default function ClientesMovil(p: ClientesMovilProps) {
  const simbolo = simboloMoneda(useConfig().config.currency); // parte 2: total por moneda
  return (
    <main className="cf-root cf-screen px-4 pb-8 pt-4">
      <div className="m-lista-h">
        <h1>Clientes</h1>
        <Link href="/customers/new" className="m-btn">Nuevo</Link>
      </div>
      <div className="mt-3">
        <MBuscar valor={p.busqueda} onChange={p.setBusqueda} label="Buscar clientes" placeholder="Nombre, apodo, cédula o teléfono" />
      </div>
      <div className="mt-3">
        <MChips label="Estado del cliente">
          {CHIPS.map((c) => (
            <MChip key={c.id} activo={p.filtro === c.id} contador={p.conteos[c.id]} onClick={() => p.setFiltro(c.id)}>{c.label}</MChip>
          ))}
        </MChips>
      </div>
      <div className="mt-2">
        <MOrden columnas={[{ id: 'cliente', label: 'Cliente' }, { id: 'balance', label: 'Balance' }]} orden={p.orden} onChange={p.setOrden} />
      </div>

      {p.error ? (
        <div role="alert" className="m-lista-vacio">
          <p>{p.error}</p>
          <button type="button" className="m-mas__b mt-3" onClick={p.reintentar}>Reintentar</button>
        </div>
      ) : (
        <div aria-busy={p.cargando}>
          {p.filas.map((c) => {
            const nombre = c.full_name || `${c.first_name} ${c.last_name}`.trim();
            const titulo = c.nickname ? `${nombre} «${c.nickname}»` : nombre;
            const cedula = formatDisplayIDNumber(c.id_number, c.id_type ?? 'cedula');
            return (
              <MRow
                key={c.id}
                href={`/customers/${c.id}`}
                inicio={<MIniciales nombre={nombre} />}
                titulo={titulo}
                detalle={`${cedula} · ${c.total_loans} ${c.total_loans === 1 ? 'préstamo' : 'préstamos'}`}
                fin={<><small>{simbolo}</small><span>{amount(c.total_balance, 2)}</span></>}
                finDetalle={estado(c)}
              />
            );
          })}
          {p.filas.length === 0 && (
            <p className="m-lista-vacio">
              {p.cargando ? 'Cargando clientes…' : p.busqueda || p.filtro !== 'todos' ? 'Ningún cliente coincide' : 'Todavía no hay clientes'}
            </p>
          )}
        </div>
      )}
      <MMas mostradas={p.filas.length} total={p.total} onMas={p.cargarMas} cargando={p.cargando} />
    </main>
  );
}
