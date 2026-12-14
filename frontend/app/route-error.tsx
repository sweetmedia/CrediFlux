import { useEffect } from 'react';
import { useRouteError } from 'react-router';

const MARCA = 'cf-recarga-por-version';
/** Si ya recargamos hace menos de esto y vuelve a fallar, no insistimos: se muestra la pantalla. */
const ESPERA_MS = 15_000;

/**
 * Un chunk de página que ya no existe: pasa cuando se publica una versión nueva y la pestaña
 * abierta sigue con el `index.html` viejo, que pide archivos con el nombre anterior.
 */
export function esChunkPerdido(error: unknown): boolean {
  const texto = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|ChunkLoadError|Unable to preload CSS/i.test(texto);
}

/** Recarga una sola vez; devuelve `false` si acaba de recargar (para no entrar en bucle). */
export function recargarUnaVez(ahora = Date.now()): boolean {
  let ultima = 0;
  try {
    ultima = Number(window.sessionStorage.getItem(MARCA)) || 0;
  } catch {
    // Sin sessionStorage (modo privado estricto): se recarga igual, una vez por carga de página.
  }
  if (ahora - ultima < ESPERA_MS) return false;
  try {
    window.sessionStorage.setItem(MARCA, String(ahora));
  } catch {
    // ver arriba
  }
  window.location.reload();
  return true;
}

/**
 * Pantalla de error de las rutas. Si el fallo es un chunk perdido por una versión nueva, recarga
 * sola (la sesión se conserva); cualquier otro error se muestra con un botón para recargar.
 */
export default function RouteError() {
  const error = useRouteError();
  const porVersion = esChunkPerdido(error);

  useEffect(() => {
    if (porVersion) recargarUnaVez();
  }, [porVersion]);

  return (
    <main className="cf-root flex min-h-dvh items-center justify-center bg-[#f8f7f2] px-6 text-forest-900">
      <div className="max-w-md text-center">
        <h1 className="text-[22px] font-bold">
          {porVersion ? 'Hay una versión nueva de CrediFlux' : 'Algo salió mal en esta pantalla'}
        </h1>
        <p className="mt-3 text-[14px] text-sage-600">
          {porVersion
            ? 'Estamos recargando la página para traerla. Si no se recarga sola, usa el botón.'
            : 'Recarga la página. Si vuelve a pasar, avísanos y dinos qué estabas haciendo.'}
        </p>
        <button type="button" className="cf-btn cf-btn--primary mt-6" onClick={() => window.location.reload()}>
          Recargar
        </button>
      </div>
    </main>
  );
}
