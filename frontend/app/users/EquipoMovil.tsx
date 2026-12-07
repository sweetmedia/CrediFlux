import { MBuscar, MChip, MChips, MEstado, MIniciales, MMas, MOrden, MRow } from '@/components/mobile';
import type { DataTableSort } from '@/components/ui/data-table';
import type { User } from '@/lib/api/users';
import { nombreDe } from './format';

export interface EquipoMovilProps {
  filas: User[];
  total: number;
  tab: 'activos' | 'desactivados';
  setTab: (t: 'activos' | 'desactivados') => void;
  busqueda: string;
  setBusqueda: (v: string) => void;
  orden: DataTableSort | undefined;
  setOrden: (o: DataTableSort) => void;
  yoId: number | undefined;
  cargarMas?: () => void;
  cargando: boolean;
  error: string | null;
  reintentar: () => void;
}

/** Equipo en teléfono: mismos filtros, orden y paginación que la tabla. */
export default function EquipoMovil(p: EquipoMovilProps) {
  return (
    <main className="cf-root cf-screen px-4 pb-8 pt-4">
      <div className="m-lista-h">
        <h1>Equipo</h1>
      </div>
      <div className="mt-3">
        <MBuscar valor={p.busqueda} onChange={p.setBusqueda} label="Buscar en el equipo" placeholder="Nombre o correo" />
      </div>
      <div className="mt-3">
        <MChips label="Estado">
          <MChip activo={p.tab === 'activos'} onClick={() => p.setTab('activos')}>Activos</MChip>
          <MChip activo={p.tab === 'desactivados'} onClick={() => p.setTab('desactivados')}>Desactivados</MChip>
        </MChips>
      </div>
      <div className="mt-2">
        <MOrden columnas={[{ id: 'miembro', label: 'Nombre' }, { id: 'ultimo_acceso', label: 'Último acceso' }]} orden={p.orden} onChange={p.setOrden} />
      </div>

      {p.error ? (
        <div role="alert" className="m-lista-vacio">
          <p>{p.error}</p>
          <button type="button" className="m-mas__b mt-3" onClick={p.reintentar}>Reintentar</button>
        </div>
      ) : (
        <div aria-busy={p.cargando}>
          {p.filas.map((u) => (
            <MRow
              key={u.id}
              href={`/users/${u.id}`}
              inicio={<MIniciales nombre={nombreDe(u)} />}
              titulo={u.id === p.yoId ? `${nombreDe(u)} (tú)` : nombreDe(u)}
              detalle={u.role_name || u.role}
              finDetalle={u.is_active && u.is_2fa_enabled === false ? <MEstado tono="mora">SIN 2FA</MEstado> : undefined}
            />
          ))}
          {p.filas.length === 0 && (
            <p className="m-lista-vacio">
              {p.cargando ? 'Cargando equipo…' : p.busqueda ? 'Ningún usuario coincide con la búsqueda.' : 'No hay usuarios en esta lista.'}
            </p>
          )}
        </div>
      )}
      <MMas mostradas={p.filas.length} total={p.total} onMas={p.cargarMas} cargando={p.cargando} />
    </main>
  );
}
