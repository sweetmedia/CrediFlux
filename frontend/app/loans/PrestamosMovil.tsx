import Link from '@/lib/navigation/link';
import { MChip, MChips, MEstado, MBuscar, MMas, MOrden, MRow } from '@/components/mobile';
import type { DataTableSort } from '@/components/ui/data-table';
import type { LoanListItem } from '@/lib/api/loans';
import { useCan } from '@/lib/permissions';
import { simboloMoneda } from '@/lib/utils/currency';
import { LOAN_TYPE_LABEL, amount, loanBadge } from './format';

export type FiltroPrestamosMovil = 'todos' | 'pending' | 'approved' | 'active' | 'mora' | 'paid' | 'rejected';

export interface PrestamosMovilProps {
  filas: LoanListItem[];
  total: number;
  busqueda: string;
  setBusqueda: (v: string) => void;
  filtro: string;
  setFiltro: (f: FiltroPrestamosMovil) => void;
  conteos: Record<FiltroPrestamosMovil, number | undefined>;
  orden: DataTableSort | undefined;
  setOrden: (o: DataTableSort) => void;
  cargarMas?: () => void;
  cargando: boolean;
  error: string | null;
  reintentar: () => void;
}

const CHIPS: { id: FiltroPrestamosMovil; label: string }[] = [
  { id: 'todos', label: 'Todos' },
  { id: 'pending', label: 'Por aprobar' },
  { id: 'approved', label: 'Por desembolsar' },
  { id: 'active', label: 'Activos' },
  { id: 'mora', label: 'En mora' },
  { id: 'paid', label: 'Liquidados' },
  { id: 'rejected', label: 'Rechazados' },
];

/** Sin desembolso todavía no hay saldo que mostrar. */
const SIN_DESEMBOLSO = ['pending', 'approved', 'rejected'];

function estado(l: LoanListItem) {
  if (l.in_arrears) return <MEstado tono="mora">{l.days_overdue > 0 ? `${l.days_overdue} D` : 'Mora'}</MEstado>;
  const { label } = loanBadge(l);
  const tono = l.status === 'active' ? 'ok' : l.status === 'pending' || l.status === 'approved' ? 'info' : 'neutro';
  return <MEstado tono={tono}>{label}</MEstado>;
}

/** Lista de préstamos en teléfono: filas tocables con el mismo estado que la tabla de escritorio. */
export default function PrestamosMovil(p: PrestamosMovilProps) {
  const can = useCan();
  return (
    <main className="cf-root cf-screen px-4 pb-8 pt-4">
      <div className="m-lista-h">
        <h1>Préstamos</h1>
        {can('loans.create') && <Link href="/loans/new" className="m-btn">Nuevo</Link>}
      </div>
      <div className="mt-3">
        <MBuscar valor={p.busqueda} onChange={p.setBusqueda} label="Buscar préstamo" placeholder="Número, cliente o cédula" />
      </div>
      <div className="mt-3">
        <MChips label="Estado del préstamo">
          {CHIPS.map((c) => (
            <MChip key={c.id} activo={p.filtro === c.id} contador={p.conteos[c.id]} onClick={() => p.setFiltro(c.id)}>{c.label}</MChip>
          ))}
        </MChips>
      </div>
      <div className="mt-2">
        <MOrden columnas={[{ id: 'prestamo', label: 'Préstamo' }, { id: 'balance', label: 'Balance' }]} orden={p.orden} onChange={p.setOrden} />
      </div>

      {p.error ? (
        <div role="alert" className="m-lista-vacio">
          <p>{p.error}</p>
          <button type="button" className="m-mas__b mt-3" onClick={p.reintentar}>Reintentar</button>
        </div>
      ) : (
        <div aria-busy={p.cargando}>
          {p.filas.map((l) => {
            const tipo = LOAN_TYPE_LABEL[l.loan_type] ?? l.loan_type;
            return (
              <MRow
                key={l.id}
                href={`/loans/${l.id}`}
                titulo={<><span className="font-mono">{l.loan_number}</span> {l.customer_name}</>}
                detalle={l.total_installments ? `${tipo} · ${l.paid_installments}/${l.total_installments} cuotas` : tipo}
                fin={SIN_DESEMBOLSO.includes(l.status) ? '—' : <><small>{simboloMoneda(l.currency)}</small><span>{amount(l.outstanding_balance, 2)}</span></>}
                finDetalle={estado(l)}
              />
            );
          })}
          {p.filas.length === 0 && (
            <p className="m-lista-vacio">
              {p.cargando ? 'Cargando préstamos…' : p.busqueda || p.filtro !== 'todos' ? 'Ningún préstamo coincide' : 'Todavía no hay préstamos'}
            </p>
          )}
        </div>
      )}
      <MMas mostradas={p.filas.length} total={p.total} onMas={p.cargarMas} cargando={p.cargando} />
    </main>
  );
}
