/**
 * Navegación de la app sobre React Router.
 *
 * Expone la misma forma que `next/navigation` (de donde vino el código antes
 * de migrar a Vite) para que las páginas no tengan que cambiar: `useRouter`,
 * `usePathname`, `useSearchParams` y `useParams`.
 */
import { useEffect, useMemo, useRef } from 'react';
import {
  useBlocker,
  useLocation,
  useNavigate,
  useParams as useRouterParams,
  useSearchParams as useRouterSearchParams,
} from 'react-router';

export interface AppRouter {
  push: (href: string, options?: { scroll?: boolean }) => void;
  replace: (href: string, options?: { scroll?: boolean }) => void;
  back: () => void;
  forward: () => void;
  /** Vuelve a montar la ruta actual (equivalente a `router.refresh()`). */
  refresh: () => void;
}

export function useRouter(): AppRouter {
  const navigate = useNavigate();
  return useMemo(
    () => ({
      push: (href) => {
        void navigate(href);
      },
      replace: (href) => {
        void navigate(href, { replace: true });
      },
      back: () => {
        void navigate(-1);
      },
      forward: () => {
        void navigate(1);
      },
      refresh: () => {
        void navigate('.', { replace: true });
      },
    }),
    [navigate]
  );
}

export function usePathname(): string {
  return useLocation().pathname;
}

/** Fragmento de la URL actual con su «#» («#business»), o «» si no hay. */
export function useHash(): string {
  return useLocation().hash;
}

/** Parámetros de búsqueda de sólo lectura (como `ReadonlyURLSearchParams`). */
export function useSearchParams(): URLSearchParams {
  const [params] = useRouterSearchParams();
  return params;
}

/** Segmentos dinámicos de la ruta: `/loans/:id` → `{ id }`. */
export function useParams<
  T extends Record<string, string | undefined> = Record<string, string | undefined>,
>(): T {
  return useRouterParams() as T;
}

/**
 * Mientras `activo`, pregunta antes de salir de la página: navegación dentro de
 * la app (con `preguntar`, que resuelve `true` para salir) y cierre o recarga de
 * la pestaña (aviso nativo del navegador). Sólo funciona bajo un router de datos.
 */
export function useAvisoSalida(activo: boolean, preguntar: () => Promise<boolean>): void {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => activo && currentLocation.pathname !== nextLocation.pathname
  );
  const preguntarRef = useRef(preguntar);
  preguntarRef.current = preguntar;
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    void preguntarRef.current().then((salir) => {
      const b = blockerRef.current;
      if (b.state !== 'blocked') return;
      if (salir) b.proceed();
      else b.reset();
    });
  }, [blocker.state]);

  useEffect(() => {
    if (!activo) return;
    const avisar = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', avisar);
    return () => window.removeEventListener('beforeunload', avisar);
  }, [activo]);
}
