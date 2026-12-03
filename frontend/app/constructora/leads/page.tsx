import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { AssignLeadDialog, DiscardLeadDialog, LeadDialog } from '@/components/constructora/LeadDialog';
import { KpiStrip } from '@/components/constructora/KpiStrip';
import { LeadsTable, type LeadActions } from '@/components/constructora/LeadsTable';
import { useConstructoraMutation, useLeads, useProjects } from '@/hooks/useConstructora';
import { constructoraAPI } from '@/lib/api/constructora';
import { constructoraError } from '@/lib/constructora/errors';
import { useCan } from '@/lib/permissions';
import type { Lead } from '@/types/constructora';

type Tab = 'todos' | 'abiertos' | 'convertidos' | 'descartados';
const TABS: { id: Tab; label: string; match: (l: Lead) => boolean }[] = [
  { id: 'todos', label: 'Todos', match: () => true },
  { id: 'abiertos', label: 'Abiertos', match: (l) => l.status === 'nuevo' || l.status === 'contactado' },
  { id: 'convertidos', label: 'Convertidos', match: (l) => l.status === 'convertido' },
  { id: 'descartados', label: 'Descartados', match: (l) => l.status === 'descartado' },
];

const DAY_MS = 24 * 3600 * 1000;
/** Un prospecto nuevo sin contactar en más de 24 h. */
export const isStale = (l: Lead, now: number) => l.status === 'nuevo' && now - Date.parse(l.created_at) > DAY_MS;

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

  const term = useDebounced(search.trim(), 300);
  const projectsQ = useProjects({ page_size: 500 });
  const leadsQ = useLeads({ page_size: 500, ...(project ? { project } : {}), ...(term ? { search: term } : {}) });
  const contact = useConstructoraMutation((id: string) => constructoraAPI.updateLead(id, { status: 'contactado' }));

  const leads: Lead[] = leadsQ.data?.results ?? [];
  // Un solo «ahora» por carga de datos: los «hace N», el aviso de 24 h y «este mes» salen del mismo instante.
  const now = useMemo(() => Date.now(), [leadsQ.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const kpis = useMemo(() => {
    const nuevos = leads.filter((l) => l.status === 'nuevo');
    const stale = leads.filter((l) => isStale(l, now)).length;
    return [
      { label: 'Nuevos', value: nuevos.length, hint: 'esperan su primer contacto' },
      { label: 'Sin contactar', value: stale, tone: stale > 0 ? ('overdue' as const) : undefined, hint: 'más de 24 horas esperando' },
      { label: 'Contactados', value: leads.filter((l) => l.status === 'contactado').length, hint: 'en conversación' },
      { label: 'Convertidos este mes', value: leads.filter((l) => convertedThisMonth(l, now)).length, hint: `de ${leads.length} en la lista` },
    ];
  }, [leads, now]);

  const visible = leads.filter(TABS.find((t) => t.id === tab)!.match);

  const actions: LeadActions = {
    onContact: (l) =>
      contact.mutate(l.id, {
        onSuccess: () => toast.success('Prospecto marcado como contactado'),
        onError: (err) => toast.error(constructoraError(err, 'No se pudo marcar el prospecto.')),
      }),
    onAssign: setAssigning,
    onDiscard: setDiscarding,
    contactPending: contact.isPending,
  };

  const projects = projectsQ.data?.results ?? [];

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
                {t.label} <span className="cf-tab__count">{leads.filter(t.match).length}</span>
              </button>
            ))}
          </div>
        </div>

        <input
          type="search"
          aria-label="Buscar prospecto"
          placeholder="Buscar por nombre, teléfono o correo"
          className="cf-input mb-4 max-w-sm"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        {leadsQ.error ? (
          <Alert variant="destructive"><AlertDescription>{constructoraError(leadsQ.error, 'No se pudieron cargar los prospectos.')}</AlertDescription></Alert>
        ) : leadsQ.isLoading ? (
          <p role="status" aria-busy="true">Cargando…</p>
        ) : (
          <>
            {leadsQ.data && leadsQ.data.count > leads.length && (
              <p className="mb-3 text-[12px] text-sage-600">Mostrando {leads.length} de {leadsQ.data.count} — filtra para ver el resto</p>
            )}
            <div className="rounded border border-forest-900/10 bg-white" role="tabpanel">
              <LeadsTable leads={visible} now={now} canManage={canManage} canCreateSale={canCreateSale} canViewSale={canViewSale} actions={actions} />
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
