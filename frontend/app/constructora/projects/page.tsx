import { useMemo, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { CancelSaleDialog } from '@/components/constructora/CancelSaleDialog';
import { ConfirmHeldDepositDialog } from '@/components/constructora/ConfirmHeldDepositDialog';
import { HeldSalesTable } from '@/components/constructora/HeldSalesTable';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { KpiStrip, type KpiItem } from '@/components/constructora/KpiStrip';
import { MoneyText } from '@/components/constructora/MoneyText';
import { ProjectCard } from '@/components/constructora/ProjectCard';
import { useProjects, useProjectsSummary, useRules, useSales } from '@/hooks/useConstructora';
import { constructoraError } from '@/lib/constructora/errors';
import { localIsoDate } from '@/lib/constructora/dates';
import { formatMoneyIn, sumAmounts } from '@/lib/constructora/money';
import { PROJECT_STATUS_LABELS } from '@/lib/constructora/labels';
import { useCan } from '@/lib/permissions';
import Link from '@/lib/navigation/link';
import type { Currency, Project, ProjectStatus, ProjectSummary, Sale } from '@/types/constructora';

const TABS: ProjectStatus[] = ['en_venta', 'cerrado', 'planificado'];
const TAB_LABELS: Record<ProjectStatus, string> = {
  en_venta: 'En venta',
  planificado: 'Borradores',
  cerrado: PROJECT_STATUS_LABELS.cerrado + 's',
};
const SYMBOL: Record<Currency, string> = { USD: 'US$', DOP: 'RD$' };

interface CurrencyTotal {
  currency: Currency;
  total: number;
  vendida: number;
  bloqueada: number;
  disponible: number;
  sold: string;
  receivable: string;
  overdue: string;
  overdueCount: number;
}

/** Un renglón por moneda: los montos de US$ y RD$ nunca se suman entre sí. */
function totalsByCurrency(rows: ProjectSummary[]): CurrencyTotal[] {
  const out: CurrencyTotal[] = [];
  for (const currency of ['USD', 'DOP'] as Currency[]) {
    const mine = rows.filter((r) => r.currency === currency);
    if (mine.length === 0) continue;
    out.push({
      currency,
      total: mine.reduce((n, r) => n + r.units.total, 0),
      vendida: mine.reduce((n, r) => n + r.units.vendida, 0),
      bloqueada: mine.reduce((n, r) => n + r.units.bloqueada, 0),
      disponible: mine.reduce((n, r) => n + r.units.disponible, 0),
      sold: sumAmounts(mine.map((r) => r.sold_amount ?? '0')),
      receivable: sumAmounts(mine.map((r) => r.receivable ?? '0')),
      overdue: sumAmounts(mine.map((r) => r.overdue_amount ?? '0')),
      overdueCount: mine.reduce((n, r) => n + (r.overdue_count ?? 0), 0),
    });
  }
  return out;
}

const sum = (rows: ProjectSummary[], pick: (r: ProjectSummary) => number) => rows.reduce((n, r) => n + pick(r), 0);

interface ContentProps {
  canManage: boolean;
  canSales: boolean;
  canCreateSale: boolean;
  canCancel: boolean;
  canConfirmDeposit: boolean;
}

function ProjectsContent({ canManage, canSales, canCreateSale, canCancel, canConfirmDeposit }: ContentProps) {
  const [tab, setTab] = useState<ProjectStatus>('en_venta');
  const [onlyExpired, setOnlyExpired] = useState(false);
  const [releasing, setReleasing] = useState<Sale | null>(null);
  const [confirming, setConfirming] = useState<Sale | null>(null);
  const projectsQ = useProjects({ page_size: 500 });
  const summaryQ = useProjectsSummary();
  const blockedQ = useSales({ status: 'separada', page_size: 500 }, { enabled: canSales });
  // Un solo «hoy» por carga de datos (el «vence en N días» sale de aquí).
  const today = useMemo(() => localIsoDate(Date.now()), [blockedQ.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/purity
  const rulesQ = useRules({ enabled: canSales && canCancel });

  const projects: Project[] = projectsQ.data?.results ?? [];
  const summaries = summaryQ.data ?? [];
  const summaryOf = useMemo(() => new Map(summaries.map((r) => [r.project, r])), [summaries]);

  const visible = projects.filter((p) => p.status === tab);
  const visibleRows = visible.map((p) => summaryOf.get(p.id)).filter((r): r is ProjectSummary => !!r);

  const onSale = projects.filter((p) => p.status === 'en_venta');
  const onSaleRows = onSale.map((p) => summaryOf.get(p.id)).filter((r): r is ProjectSummary => !!r);

  const kpis = useMemo<KpiItem[]>(() => {
    const items: KpiItem[] = [
      { label: 'Proyectos en venta', value: onSale.length, hint: `de ${projects.length} ${projects.length === 1 ? 'proyecto' : 'proyectos'}` },
      { label: 'Unidades disponibles', value: sum(onSaleRows, (r) => r.units.disponible), hint: `de ${sum(onSaleRows, (r) => r.units.total)} en venta` },
      { label: 'Bloqueadas', value: sum(onSaleRows, (r) => r.units.bloqueada), hint: 'separación por saldar' },
    ];
    if (canSales) {
      const byCurrency = totalsByCurrency(summaries);
      const receivable = byCurrency.length ? byCurrency : [{ currency: 'DOP' as Currency, receivable: '0.00' }];
      for (const t of receivable) {
        items.push({
          label: receivable.length > 1 ? `Por cobrar del inicial (${SYMBOL[t.currency]})` : 'Por cobrar del inicial',
          value: t.receivable,
          currency: t.currency,
        });
      }
      items.push({
        label: 'Cuotas atrasadas',
        value: sum(summaries, (r) => r.overdue_count ?? 0),
        tone: 'overdue',
        hint: byCurrency.filter((t) => t.overdueCount > 0).map((t) => formatMoneyIn(t.overdue, t.currency)).join(' · ') || 'sin atrasos',
      });
    }
    return items;
  }, [onSale.length, projects.length, onSaleRows, summaries, canSales]);

  if (projectsQ.isLoading || summaryQ.isLoading) return <p role="status" aria-busy="true">Cargando…</p>;

  const error = projectsQ.error ?? summaryQ.error;
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{constructoraError(error, 'No se pudieron cargar los proyectos.')}</AlertDescription>
      </Alert>
    );
  }

  const newButton = canManage && (
    <Link href="/constructora/projects/new" className="cf-btn cf-btn--primary">Nuevo proyecto</Link>
  );

  if (projects.length === 0) {
    return (
      <div className="cf-empty">
        <h2 className="cf-empty__title">Todavía no hay proyectos</h2>
        <p className="cf-empty__text">Crea el primero para cargar su inventario de unidades y empezar a vender sobre plano.</p>
        {newButton && <div className="cf-empty__actions">{newButton}</div>}
      </div>
    );
  }

  const totals = totalsByCurrency(visibleRows);
  const held = blockedQ.data?.results ?? [];
  const expiredCount = held.filter((s) => s.hold_expired).length;
  const filterExpired = onlyExpired && expiredCount > 0;
  const blocked = filterExpired ? held.filter((s) => s.hold_expired) : held;
  const showHold = held.some((s) => s.hold_expires_on !== null);

  return (
    <>
      <KpiStrip items={kpis} />

      <section className="mt-10" aria-labelledby="pj-t">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
          <h2 id="pj-t" className="cf-sec__title" style={{ fontSize: 18 }}>Proyectos</h2>
          <div className="cf-tabs cf-tabs--line" role="tablist" aria-label="Estado del proyecto">
            {TABS.map((status) => (
              <button
                key={status}
                type="button"
                role="tab"
                aria-selected={tab === status}
                className={`cf-tab${tab === status ? ' active' : ''}`}
                onClick={() => setTab(status)}
              >
                {TAB_LABELS[status]} <span className="cf-tab__count">{projects.filter((p) => p.status === status).length}</span>
              </button>
            ))}
          </div>
        </div>

        {projectsQ.data && projectsQ.data.count > projects.length && (
          <p className="mb-3 text-[12px] text-sage-600">Mostrando {projects.length} de {projectsQ.data.count} — filtra para ver el resto</p>
        )}

        {visible.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-sage-600" role="tabpanel">No hay proyectos {TAB_LABELS[tab].toLowerCase()}.</p>
        ) : (
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2" role="tabpanel">
            {visible.map((p) => (
              <ProjectCard key={p.id} project={p} summary={summaryOf.get(p.id)} canSales={canSales} canCreateSale={canCreateSale} />
            ))}
          </div>
        )}

        {totals.length > 0 && (
          <div className="mt-10" role="region" aria-labelledby="pj-tot-t">
            <h3 id="pj-tot-t" className="cf-sec__title" style={{ fontSize: 16 }}>
              Totales de los proyectos {TAB_LABELS[tab].toLowerCase()}
            </h3>
            <p className="mt-1 text-[13px] text-sage-600">
              La suma de las tarjetas de arriba{totals.length > 1 ? ', una fila por moneda: dólares y pesos no se suman entre sí' : ''}.
            </p>
            <div className="mt-3 overflow-x-auto rounded border border-forest-900/10 bg-white">
              <table className="cf-table cf-table--dense [&_td:last-child]:!pr-5 [&_th:first-child]:!pl-5 [&_th:last-child]:!pr-5">
                <thead>
                  <tr>
                    <th scope="col">Moneda</th>
                    <th scope="col">Proyectos que suma</th>
                    <th scope="col" className="!text-right">Vendidas</th>
                    <th scope="col" className="!text-right">Bloqueadas</th>
                    <th scope="col" className="!text-right">Disponibles</th>
                    {canSales && <th scope="col" className="!text-right">Vendido</th>}
                    {canSales && <th scope="col" className="!text-right">Por cobrar del inicial</th>}
                  </tr>
                </thead>
                <tbody>
                  {totals.map((t) => (
                    <tr key={t.currency} aria-label={`Total en ${SYMBOL[t.currency]}`}>
                      <th scope="row" className="cf-mono text-left font-medium text-forest-900">{SYMBOL[t.currency]}</th>
                      <td className="text-sage-700">
                        {visible.filter((p) => p.currency === t.currency).map((p) => p.name).join(' · ')}
                      </td>
                      <td className="!text-right"><span className="cf-mono">{t.vendida}</span> de <span className="cf-mono">{t.total}</span></td>
                      <td className="cf-mono !text-right">{t.bloqueada}</td>
                      <td className="cf-mono !text-right">{t.disponible}</td>
                      {canSales && <td className="!text-right"><MoneyText amount={t.sold} currency={t.currency} /></td>}
                      {canSales && <td className="!text-right"><MoneyText amount={t.receivable} currency={t.currency} /></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canSales && (
              <p className="mt-3 text-[12px] text-sage-600">
                «Por cobrar del inicial» = lo que falta de separación, firma, pagos extra y cuotas. El saldo a la entrega lo paga el comprador con su banco y no entra aquí.
              </p>
            )}
          </div>
        )}
      </section>

      {canSales && (
        <section className="mt-12" aria-labelledby="pj-blk-t">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 id="pj-blk-t" className="cf-sec__title" style={{ fontSize: 18 }}>
                Separadas por confirmar <span className="cf-mono text-[13px] font-normal text-sage-600">{blockedQ.data?.count ?? 0}</span>
              </h2>
              <p className="mt-1 text-[13px] text-sage-600">
                Separaron la unidad y falta saldar la separación. Al saldarla, la venta pasa a activa.
                {showHold && ' Un bloqueo vencido no se libera solo si ya recibió dinero: lo decides tú.'}
              </p>
            </div>
            {expiredCount > 0 && (
              <button type="button" className={`cf-filter${filterExpired ? ' active' : ''}`} aria-pressed={filterExpired} onClick={() => setOnlyExpired((v) => !v)}>
                Vencidas ({expiredCount})
              </button>
            )}
          </div>
          {blockedQ.error ? (
            <Alert variant="destructive"><AlertDescription>{constructoraError(blockedQ.error, 'No se pudieron cargar las separaciones.')}</AlertDescription></Alert>
          ) : blockedQ.isLoading ? (
            <p role="status" aria-busy="true">Cargando…</p>
          ) : (
            <>
              {blockedQ.data && blockedQ.data.count > held.length && (
                <p className="mb-3 text-[12px] text-sage-600">Mostrando {held.length} de {blockedQ.data.count} — filtra para ver el resto</p>
              )}
              {canCancel && rulesQ.isError && (
                <Alert variant="destructive" className="mb-3"><AlertDescription>{constructoraError(rulesQ.error, 'No se pudieron cargar las reglas de la empresa.')} «Liberar» no está disponible hasta que carguen.</AlertDescription></Alert>
              )}
              <HeldSalesTable
                sales={blocked}
                today={today}
                showHold={showHold}
                onRelease={canCancel && rulesQ.isSuccess ? setReleasing : undefined}
                onConfirmDeposit={canConfirmDeposit ? setConfirming : undefined}
              />
            </>
          )}
        </section>
      )}

      {releasing && (
        <CancelSaleDialog
          sale={releasing}
          requiresTotp={rulesQ.data?.cancel_requires_totp === true}
          release
          initialReason="Separación liberada"
          onClose={() => setReleasing(null)}
        />
      )}
      {confirming && <ConfirmHeldDepositDialog sale={confirming} onClose={() => setConfirming(null)} />}
    </>
  );
}

export default function ProjectsPage() {
  const can = useCan();
  const canManage = can('constructora.projects.manage');
  return (
    <ConstructoraPage
      permission="constructora.projects.view"
      eyebrow="Constructora — venta sobre plano"
      title="Proyectos"
      description="Cada proyecto tiene su inventario de unidades. Una unidad vendida queda amarrada a su comprador: nadie más la puede vender."
      actions={canManage ? <Link href="/constructora/projects/new" className="cf-btn cf-btn--primary">Nuevo proyecto</Link> : undefined}
    >
      <ProjectsContent
        canManage={canManage}
        canSales={can('constructora.sales.view')}
        canCreateSale={can('constructora.sales.create')}
        canCancel={can('constructora.sales.cancel')}
        canConfirmDeposit={can('constructora.payments.confirm_deposit')}
      />
    </ConstructoraPage>
  );
}
