import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { AssignLeadDialog, DiscardLeadDialog, LeadDialog } from '@/components/constructora/LeadDialog';
import { KpiStrip } from '@/components/constructora/KpiStrip';
import { LeadsTable, type LeadActions } from '@/components/constructora/LeadsTable';
import { useConstructoraMutation, useLeads, useProjects } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { downloadFile } from '@/lib/api/download';
import { constructoraError } from '@/lib/constructora/errors';
import { isStale } from '@/lib/constructora/leads';
import { useCan } from '@/lib/permissions';
import type { Lead, LeadStatus } from '@/types/constructora';

type Tab = 'todos' | 'abiertos' | 'convertidos' | 'descartados';
/** `statuses` es lo que se pide al servidor para llenar la tabla de la pestaña (vacío = sin filtro). */
const TABS: { id: Tab; label: string; statuses: LeadStatus[]; match: (l: Lead) => boolean }[] = [
  { id: 'todos', label: 'Todos', statuses: [], match: () => true },
  { id: 'abiertos', label: 'Abiertos', statuses: ['nuevo', 'contactado'], match: (l) => l.status === 'nuevo' || l.status === 'contactado' },
  { id: 'convertidos', label: 'Convertidos', statuses: ['convertido'], match: (l) => l.status === 'convertido' },
  { id: 'descartados', label: 'Descartados', statuses: ['descartado'], match: (l) => l.status === 'descartado' },
];

/** El estado del prospecto cambió por última vez en `updated_at`: para un convertido, es cuando se vendió. */
function convertedThisMonth(l: Lead, now: number) {
  if (l.status !== 'convertido') return false;
  const d = new Date(l.updated_at);
  const n = new Date(now);
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth();
}

function useDebounced<T>(value: T, ms: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

function LeadsContent({ canManage, canCreateSale, canViewSale }: { canManage: boolean; canCreateSale: boolean; canViewSale: boolean }) {
  const [tab, setTab] = useState<Tab>('todos');
  const [project, setProject] = useState('');
  const [search, setSearch] = useState('');
  const [assigning, setAssigning] = useState<Lead | null>(null);
  const [discarding, setDiscarding] = useState<Lead | null>(null);
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);

  const term = useDebounced(search.trim(), 300);
  const projectsQ = useProjects({ page_size: 500 });
  const base = { page_size: 500, ...(project ? { project } : {}), ...(term ? { search: term } : {}) };
  // Sin filtro de estado: de aquí salen las cifras (KPI y contadores de pestañas).
  const leadsQ = useLeads(base);
  // Las filas de la pestaña piden su estado al servidor («Abiertos» son dos pedidos que se juntan).
  const active = TABS.find((t) => t.id === tab)!;
  const firstQ = useLeads({ ...base, status: active.statuses[0] }, { enabled: active.statuses.length > 0 });
  const secondQ = useLeads({ ...base, status: active.statuses[1] }, { enabled: active.statuses.length > 1 });
  const tabQs = tab === 'todos' ? [leadsQ] : active.statuses.length > 1 ? [firstQ, secondQ] : [firstQ];
  const contact = useConstructoraMutation((id: string) => constructoraAPI.updateLead(id, { status: 'contactado' }));

  const leads: Lead[] = leadsQ.data?.results ?? [];
  // Un solo «ahora» por carga de datos: los «hace N», el aviso de 24 h y «este mes» salen del mismo instante.
  const now = useMemo(() => Date.now(), [leadsQ.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Con la lista sin filtro truncada las cifras son sobre lo recibido: se marcan con «+».
  const partial = !!leadsQ.data && leadsQ.data.count > leads.length;
  const plus = partial ? '+' : '';

  const kpis = useMemo(() => {
    const nuevos = leads.filter((l) => l.status === 'nuevo');
    const stale = leads.filter((l) => isStale(l, now)).length;
    return [
      { label: 'Nuevos', value: `${nuevos.length}${plus}`, hint: 'esperan su primer contacto' },
      { label: 'Sin contactar', value: `${stale}${plus}`, tone: stale > 0 ? ('overdue' as const) : undefined, hint: 'más de 24 horas esperando' },
      { label: 'Contactados', value: `${leads.filter((l) => l.status === 'contactado').length}${plus}`, hint: 'en conversación' },
      { label: 'Convertidos este mes', value: `${leads.filter((l) => convertedThisMonth(l, now)).length}${plus}`, hint: `de ${leads.length} en la lista` },
    ];
  }, [leads, now, plus]);

  const tabLoading = tabQs.some((q) => q.isLoading);
  const tabError = tabQs.find((q) => q.error)?.error;
  const visible = tabQs.flatMap((q) => q.data?.results ?? []);
  const tabCount = tabQs.reduce((n, q) => n + (q.data?.count ?? 0), 0);

  const { mutate: markContacted } = contact;
  const actions = useMemo<LeadActions>(
    () => ({
      onContact: (l) =>
        markContacted(l.id, {
          onSuccess: () => toast.success('Prospecto marcado como contactado'),
          onError: (err) => toast.error(constructoraError(err, 'No se pudo marcar el prospecto.')),
        }),
      onAssign: setAssigning,
      onDiscard: setDiscarding,
    }),
    [markContacted],
  );

  const projects = projectsQ.data?.results ?? [];

  /** El CSV lleva los filtros de la lista (proyecto y búsqueda); el estado sólo si la pestaña es de uno solo («Abiertos» son dos). */
  async function exportCsv() {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const { page_size: _pageSize, ...filters } = base;
      await downloadFile(
        constructoraAPI.leadsExportUrl(),
        { ...filters, ...(active.statuses.length === 1 ? { status: active.statuses[0] } : {}) },
        'prospectos.csv',
      );
    } catch (err) {
      toast.error(constructoraError(err, 'No se pudo exportar los prospectos.'));
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }

  return (
    <>
      <KpiStrip items={kpis} />

      <section className="mt-10" aria-labelledby="ld-t">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="ld-t" className="cf-sec__title" style={{ fontSize: 18 }}>Solicitudes</h2>
            <button type="button" className={`cf-filter${project === '' ? ' active' : ''}`} onClick={() => setProject('')}>Todos los proyectos</button>
            {projects.map((p) => (
              <button key={p.id} type="button" className={`cf-filter${project === p.id ? ' active' : ''}`} onClick={() => setProject(p.id)}>{p.name}</button>
            ))}
          </div>
          <div className="cf-tabs cf-tabs--line" role="tablist" aria-label="Estado del prospecto">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`cf-tab${tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>
                {t.label} <span className="cf-tab__count">{leads.filter(t.match).length}{plus}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <input
            type="search"
            aria-label="Buscar prospecto"
            placeholder="Buscar por nombre, teléfono o correo"
            className="cf-input max-w-sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button
            type="button"
            className="cf-btn cf-btn--secondary"
            onClick={() => void exportCsv()}
            disabled={exporting}
            title={active.statuses.length > 1 ? 'Exporta los prospectos de todos los estados con el proyecto y la búsqueda elegidos' : undefined}
          >
            {exporting ? 'Exportando…' : 'Exportar'}
          </button>
        </div>

        {leadsQ.error || tabError ? (
          <Alert variant="destructive"><AlertDescription>{constructoraError(leadsQ.error ?? tabError, 'No se pudieron cargar los prospectos.')}</AlertDescription></Alert>
        ) : leadsQ.isLoading || tabLoading ? (
          <p role="status" aria-busy="true">Cargando…</p>
        ) : (
          <>
            {tabCount > visible.length && (
              <p className="mb-3 text-[12px] text-sage-600">Mostrando {visible.length} de {tabCount} — filtra para ver el resto</p>
            )}
            {partial && (
              <p className="mb-3 text-[12px] text-sage-600">Las cifras y los contadores son sobre los {leads.length} más recientes de {leadsQ.data!.count}: el «+» marca que hay más.</p>
            )}
            <div className="rounded border border-forest-900/10 bg-white" role="tabpanel">
              <LeadsTable leads={visible} now={now} canManage={canManage} canCreateSale={canCreateSale} canViewSale={canViewSale} actions={actions} contactPending={contact.isPending} />
            </div>
          </>
        )}
        {canCreateSale && (
          <p className="mt-3 text-[12px] text-sage-600">
            «Iniciar venta» abre Nueva venta con el nombre, el teléfono y la unidad ya puestos. La unidad se reserva cuando se registra la separación, no antes.
          </p>
        )}
      </section>

      {assigning && <AssignLeadDialog lead={assigning} onClose={() => setAssigning(null)} />}
      {discarding && <DiscardLeadDialog lead={discarding} onClose={() => setDiscarding(null)} />}
    </>
  );
}

export default function LeadsPage() {
  const can = useCan();
  const canManage = can('constructora.leads.manage');
  const [creating, setCreating] = useState(false);
  return (
    <ConstructoraPage
      permission="constructora.leads.view"
      eyebrow="Constructora — personas que pidieron una unidad"
      title="Prospectos"
      description="Cada solicitud que llega desde tu página web o el link de disponibilidad queda aquí, y el equipo recibe el aviso. Un prospecto todavía no es cliente ni reserva la unidad."
      actions={canManage ? <button type="button" className="cf-btn cf-btn--primary" onClick={() => setCreating(true)}>Nuevo prospecto</button> : undefined}
    >
      <LeadsContent canManage={canManage} canCreateSale={can('constructora.sales.create')} canViewSale={can('constructora.sales.view')} />
      {creating && <LeadDialog onClose={() => setCreating(false)} />}
    </ConstructoraPage>
  );
}
