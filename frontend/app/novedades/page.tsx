import { useState } from 'react';
import { PageHeader } from '@/components/cf/PageHeader';
import { NOVEDADES, TIPO_LABEL, VERSION_ACTUAL, fechaLarga, porVersion, type Novedad, type Tipo } from '@/lib/novedades';

/**
 * «Novedades»: lo que cambió en CrediFlux, por versión.
 *
 * Lee `lib/novedades.ts`, la misma fuente que el `CHANGELOG.md` del repo. No
 * pide permiso (es de todos) y se llega desde el menú de usuario. Sin enlaces a
 * PRs ni commits: el repo es privado.
 *
 * El tipo va como `cf-pill` y no como `cf-badge`: el badge es el contrato de
 * los estados (activo, en mora…) y «Nuevo / Mejora / Corregido» es una clase
 * de cambio.
 */
const PILL: Record<Tipo, string> = {
  nuevo: 'cf-pill--open',
  mejora: 'cf-pill--system',
  corregido: 'cf-pill--soon',
};

type Filtro = 'todo' | Tipo;
const FILTROS: Filtro[] = ['todo', 'nuevo', 'mejora', 'corregido'];

export default function NovedadesPage() {
  const [filtro, setFiltro] = useState<Filtro>('todo');
  const cuenta = (f: Filtro) => (f === 'todo' ? NOVEDADES.length : NOVEDADES.filter((n) => n.tipo === f).length);
  const visibles = filtro === 'todo' ? NOVEDADES : NOVEDADES.filter((n) => n.tipo === filtro);
  const grupos = porVersion(visibles);

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[960px]">
        <PageHeader
          eyebrow={<>CrediFlux &nbsp;—&nbsp; versión {VERSION_ACTUAL}</>}
          title="Novedades"
          subtitle="Lo que cambió en CrediFlux, de lo más reciente a lo más antiguo."
        />

        <div role="group" aria-label="Filtrar por tipo de cambio" className="mb-2 flex flex-wrap gap-2">
          {FILTROS.map((f) => (
            <button key={f} type="button" className="cf-filter" aria-pressed={filtro === f} onClick={() => setFiltro(f)}>
              {f === 'todo' ? 'Todo' : TIPO_LABEL[f]}
              <span className="cf-filter__count">{cuenta(f)}</span>
            </button>
          ))}
        </div>

        {grupos.length === 0 ? (
          <div className="cf-empty" role="status">
            <p className="cf-empty__title">Nada de este tipo todavía</p>
            <p className="cf-empty__text">Cuando una versión traiga cambios de este tipo, saldrán aquí.</p>
          </div>
        ) : (
          grupos.map((g) => (
            <section key={g.version} className="cf-sec" aria-labelledby={`nov-v${g.version}`}>
              <div className="cf-sec__head" style={{ marginBottom: 'var(--space-4)' }}>
                <div className="cf-sec__eyebrow">
                  <time dateTime={g.fecha}>{fechaLarga(g.fecha)}</time>
                </div>
                <h2 id={`nov-v${g.version}`} className="cf-sec__title">
                  Versión {g.version}
                </h2>
              </div>
              <ul className="m-0 flex list-none flex-col gap-5 p-0">
                {g.entradas.map((n) => (
                  <Entrada key={n.id} novedad={n} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </main>
  );
}

function Entrada({ novedad: n }: { novedad: Novedad }) {
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`cf-pill ${PILL[n.tipo]}`}>{TIPO_LABEL[n.tipo]}</span>
        <span className="font-display text-[15px] font-semibold text-forest-900">{n.area}</span>
      </div>
      <p className="m-0 max-w-[72ch] text-[14px] leading-relaxed text-sage-700">{n.texto}</p>
    </li>
  );
}
