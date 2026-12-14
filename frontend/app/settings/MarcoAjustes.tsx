import type { ReactNode } from 'react';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { useAvisoSalida } from '@/lib/navigation';
import { PageHeader } from '@/components/cf/PageHeader';
import { ErrorState } from '@/components/ui/error-state';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { getApiErrorMessage } from '@/lib/api/client';
import { BloqueoPolitica } from './loans/secciones/campos';
import { BarraGuardado } from './BarraGuardado';
import type { useBorradorFinanciera, ValoresBorrador } from './useBorradorFinanciera';

type Borrador = ReturnType<typeof useBorradorFinanciera<ValoresBorrador>>;

/**
 * Marco de una página de la financiera (Organización, Apariencia, Canales):
 * «← Configuración», encabezado, carga/error, secciones bloqueadas sin
 * `settings.edit` o mientras se guarda, barra de guardado y aviso al salir.
 */
export function MarcoAjustes({
  b,
  eyebrow,
  titulo,
  subtitulo,
  cargando,
  ancho = 960,
  children,
}: {
  b: Pick<Borrador, 'borrador' | 'errorCarga' | 'recargar' | 'hayCambios' | 'etiquetas' | 'guardando' | 'guardar' | 'descartar' | 'resumenError' | 'soloLectura'>;
  eyebrow: ReactNode;
  titulo: string;
  subtitulo: string;
  /** «Cargando la organización…» */
  cargando: string;
  ancho?: number;
  /** Se llama sólo con el borrador listo. */
  children: () => ReactNode;
}) {
  const [confirmar, dialogo] = useConfirm();

  useAvisoSalida(b.hayCambios, () =>
    confirmar({
      title: 'Tienes cambios sin guardar. ¿Salir sin guardar?',
      confirmLabel: 'Salir sin guardar',
      cancelLabel: 'Seguir editando',
      variant: 'destructive',
    }),
  );

  const encabezado = (
    <>
      <Link href="/settings" className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-sage-600 hover:text-forest-900">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        Configuración
      </Link>
      <PageHeader eyebrow={eyebrow} title={titulo} subtitle={subtitulo} />
    </>
  );

  if (b.errorCarga && !b.borrador) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto" style={{ maxWidth: ancho }}>
          {encabezado}
          <ErrorState message={getApiErrorMessage(b.errorCarga)} onRetry={() => void b.recargar()} />
        </div>
      </main>
    );
  }

  if (!b.borrador) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy="true">
        <p className="py-16 text-center text-[13px] text-sage-600">{cargando}</p>
      </main>
    );
  }

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 pt-8 sm:px-8">
      <div className="mx-auto pb-8" style={{ maxWidth: ancho }}>
        {encabezado}

        {b.resumenError ? (
          <div role="alert" className="cf-alert-flame mb-6">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se guardaron los cambios.</strong> {b.resumenError}
            </div>
          </div>
        ) : null}

        <BloqueoPolitica.Provider value={b.soloLectura || b.guardando}>{children()}</BloqueoPolitica.Provider>
      </div>

      {b.hayCambios ? (
        <BarraGuardado etiquetas={b.etiquetas} guardando={b.guardando} onDescartar={b.descartar} onGuardar={() => void b.guardar()} />
      ) : null}
      {dialogo}
    </main>
  );
}
