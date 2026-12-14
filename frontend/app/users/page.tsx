import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Check, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { useRouter } from '@/lib/navigation';
import { PageHeader } from '@/components/cf/PageHeader';
import { KpiStrip, type KpiItem } from '@/components/cf/KpiStrip';
import { StatusTabs } from '@/components/cf/StatusTabs';
import { DataTable, type DataTableSort } from '@/components/ui/data-table';
import { ErrorState } from '@/components/ui/error-state';
import { PermissionGate } from '@/components/auth/PermissionGate';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { useAuth } from '@/lib/contexts/AuthContext';
import { apiFieldErrors } from '@/lib/api/errors';
import { usersAPI, type TeamParams, type User } from '@/lib/api/users';
import { rolesAPI } from '@/lib/api/roles';
import { fechaCelda, iniciales } from '@/app/customers/format';
import EquipoMovil from './EquipoMovil';
import { haceTiempo, nombreDe } from './format';

const PAGE_SIZE = 25;

type Tab = 'activos' | 'desactivados';

/** Columna de la tabla → campo de orden del API. */
const ORDEN: Record<string, string> = {
  miembro: 'nombre',
  rol: 'rol',
  ultimo_acceso: 'last_login_at',
  creado: 'created_at',
};
/** Fechas: la primera vez se ordenan de la más reciente a la más antigua. */
const RECIENTE_PRIMERO = new Set(['ultimo_acceso', 'creado']);

const ORDEN_INICIAL: DataTableSort = { id: 'miembro', desc: false };

function orderingDe(sort: DataTableSort | undefined): string | undefined {
  const campo = sort ? ORDEN[sort.id] : undefined;
  return campo && sort ? (sort.desc ? `-${campo}` : campo) : undefined;
}

export default function UsersListPage() {
  const movil = useIsMobile();
  const router = useRouter();
  const { user: yo } = useAuth();

  const [tab, setTab] = useState<Tab>('activos');
  const [rol, setRol] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<DataTableSort | undefined>(ORDEN_INICIAL);
  const [acumuladas, setAcumuladas] = useState<User[]>([]);

  // La búsqueda viaja al servidor tras una pausa corta al escribir.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const params: TeamParams = {
    is_active: tab === 'activos',
    role: rol || undefined,
    search: query || undefined,
    ordering: orderingDe(sort),
    page,
    page_size: PAGE_SIZE,
  };
  const equipo = useQuery({
    queryKey: ['team', params],
    queryFn: () => usersAPI.getTeamMembers(params),
    placeholderData: keepPreviousData,
  });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => rolesAPI.list() });
  // «Sin 2FA» se cuenta sobre todos los activos (hasta 200), no sobre la página.
  const activosTodos = useQuery({
    queryKey: ['team', { is_active: true, page_size: 200 }],
    queryFn: () => usersAPI.getTeamMembers({ is_active: true, page_size: 200 }),
  });

  const data = equipo.data;
  const filas = useMemo(() => data?.results ?? [], [data]);
  const count = data?.count ?? 0;
  const cargando = equipo.isFetching;
  const error = equipo.isError ? apiFieldErrors(equipo.error, {}).summary ?? 'No se pudo cargar el equipo.' : null;
  const filtrado = !!query || !!rol;

  // En móvil «Ver más» acumula páginas; cualquier cambio de filtro/orden vuelve a la página 1 y reemplaza.
  useEffect(() => {
    if (!data || equipo.isPlaceholderData) return;
    setAcumuladas((prev) => (page > 1 ? [...prev, ...data.results.filter((n) => !prev.some((r) => r.id === n.id))] : data.results));
  }, [data, equipo.isPlaceholderData, page]);

  const elegirTab = (id: Tab) => {
    setTab(id);
    setPage(1);
  };
  const ordenar = (next: DataTableSort) => {
    setSort(next.id !== sort?.id && RECIENTE_PRIMERO.has(next.id) ? { id: next.id, desc: true } : next);
    setPage(1);
  };

  const columnas = useMemo<ColumnDef<User, any>[]>(
    () => [
      {
        id: 'miembro',
        header: 'Miembro',
        accessorFn: (u) => nombreDe(u),
        cell: ({ row }) => {
          const u = row.original;
          return (
            <span className="flex items-center gap-3">
              <span className="cf-avatar cf-avatar--md" aria-hidden="true">{iniciales(nombreDe(u))}</span>
              <span className="min-w-0">
                {/* Enlace para teclado y lector de pantalla; el clic en la fila sigue abriendo el detalle. */}
                <Link
                  href={`/users/${u.id}`}
                  className="font-medium text-forest-900 hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {nombreDe(u)}
                </Link>
                {u.id === yo?.id ? <span className="cf-pill cf-pill--system ml-2">tú</span> : null}
                <span className="cf-table__sub">{u.email}</span>
              </span>
            </span>
          );
        },
      },
      {
        id: 'rol',
        header: 'Rol',
        accessorFn: (u) => u.role_name || u.role,
      },
      {
        id: 'ultimo_acceso',
        header: 'Último acceso',
        accessorFn: (u) => u.last_login_at ?? '',
        meta: { type: 'date' },
        cell: ({ row }) => <span className="cf-table__sub">{haceTiempo(row.original.last_login_at)}</span>,
      },
      {
        id: 'dos_fa',
        header: '2FA',
        accessorFn: (u) => (u.is_2fa_enabled ? 1 : 0),
        meta: { sortable: false },
        cell: ({ row }) =>
          row.original.is_2fa_enabled ? (
            <Check aria-label="2FA activa" className="inline h-4 w-4" />
          ) : (
            <span className="cf-pill cf-pill--mora">Sin 2FA</span>
          ),
      },
      {
        id: 'creado',
        header: 'Creado',
        accessorFn: (u) => u.created_at,
        meta: { type: 'date' },
        cell: ({ row }) => <span className="cf-mono whitespace-nowrap">{fechaCelda(row.original.created_at)}</span>,
      },
    ],
    [yo?.id],
  );

  if (movil) {
    return (
      <EquipoMovil
        filas={acumuladas}
        total={count}
        tab={tab}
        setTab={elegirTab}
        busqueda={search}
        setBusqueda={setSearch}
        orden={sort}
        setOrden={ordenar}
        yoId={yo?.id}
        cargarMas={acumuladas.length < count ? () => setPage(page + 1) : undefined}
        cargando={cargando}
        error={error}
        reintentar={() => void equipo.refetch()}
      />
    );
  }

  const sin2fa = activosTodos.data ? activosTodos.data.results.filter((u) => u.is_2fa_enabled === false).length : null;
  const enUso = roles.data ? roles.data.filter((r) => r.user_count > 0).length : null;
  const kpis: KpiItem[] = [
    {
      label: 'Miembros activos',
      value: data ? String(data.activos) : '—',
      hint: data?.max_users != null ? `de ${data.max_users}` : undefined,
    },
    { label: 'Sin 2FA', value: sin2fa === null ? '—' : String(sin2fa), tone: sin2fa ? 'overdue' : 'default', hint: 'entre los activos' },
    { label: 'Roles en uso', value: enUso === null ? '—' : String(enUso), hint: roles.data ? `de ${roles.data.length}` : undefined },
  ];

  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const desde = count === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const hasta = count === 0 ? 0 : desde + filas.length - 1;

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px] min-w-0">
        <PageHeader
          eyebrow="Administración"
          title="Equipo"
          subtitle="Miembros de la financiera con su rol. Los permisos de cada rol se configuran en Roles y permisos."
          actions={
            <>
              <Link href="/settings/roles" className="cf-btn cf-btn--secondary">
                Roles y permisos
              </Link>
              <PermissionGate code="team.create">
                <Link href="/users/new" className="cf-btn">
                  Nuevo usuario
                </Link>
              </PermissionGate>
            </>
          }
        />

        <div className="py-6 cf-rule-b">
          <KpiStrip items={kpis} />
        </div>

        <div className="mt-6 min-w-0 max-w-full overflow-x-auto">
          <StatusTabs
            label="Estado"
            tabs={[
              { id: 'activos', label: 'Activos' },
              { id: 'desactivados', label: 'Desactivados' },
            ]}
            value={tab}
            onChange={(id) => elegirTab(id as Tab)}
          />
        </div>

        <div className="cf-overdue-bar">
          <label className="cf-customers-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Buscar en el equipo</span>
            <input type="search" className="cf-input" placeholder="Nombre o correo" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <select
            className="cf-select cf-overdue-bar__select"
            aria-label="Rol"
            value={rol}
            onChange={(e) => {
              setRol(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Rol: todos</option>
            {(roles.data ?? []).map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </select>
        </div>

        {error ? (
          <ErrorState
            variant="page"
            title="No se pudo cargar el equipo"
            message={error}
            onRetry={async () => {
              await equipo.refetch();
            }}
          />
        ) : (
          <div className="cf-table-scroll" aria-busy={cargando}>
            <DataTable
              columns={columnas}
              data={filas}
              sort={sort}
              onSortChange={ordenar}
              rowProps={(u) => ({ onClick: () => router.push(`/users/${u.id}`), style: { cursor: 'pointer' } })}
              empty={
                equipo.isLoading ? (
                  <p className="py-10 text-center text-[13px] text-sage-600">Cargando equipo…</p>
                ) : (
                  <div className="cf-empty">
                    <p className="cf-empty__title">
                      {filtrado ? 'Ningún usuario coincide con el filtro.' : 'No hay usuarios en esta lista.'}
                    </p>
                  </div>
                )
              }
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 py-5 cf-rule-t">
          <span className="font-mono text-[11px] text-sage-600 tabular-nums">
            {count ? `Mostrando ${desde}–${hasta} de ${count.toLocaleString('es-DO')} usuarios` : 'Sin resultados'}
          </span>
          {pages > 1 ? (
            <div className="flex items-center gap-2">
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={page <= 1 || cargando} onClick={() => setPage(page - 1)}>
                <ChevronLeft aria-hidden="true" />
                Anterior
              </button>
              <span className="font-mono text-[11px] text-sage-600 tabular-nums">
                {page} / {pages}
              </span>
              <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={page >= pages || cargando} onClick={() => setPage(page + 1)}>
                Siguiente
                <ChevronRight aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
