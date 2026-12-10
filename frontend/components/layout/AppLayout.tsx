import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from '@/lib/navigation';
import Image from '@/components/ui/image';
import { useAuth } from '@/lib/contexts/AuthContext';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { MobileNav, MobileTopBar } from './MobileNav';
import { useIsMobile } from './useIsMobile';
import { Loader2 } from 'lucide-react';
import { SimplePageTransition } from '@/components/PageTransition';
import { AIChatBubble } from '@/components/AIChatBubble';
import { useCan } from '@/lib/permissions';
import { usePendientesEcfContador } from '@/hooks/usePendientesEcf';
import { esPaginaPublica } from './public-pages';
import './shell.css';
import '@/components/mobile/mobile.css';

// Páginas con su propia barra fija abajo: sin barra inferior (D8).
const SIN_BARRA_INFERIOR = ['/payments/new', '/loans/new', '/collector'];
// El detalle del préstamo (/loans/:id) lleva su barra de acciones fija abajo; `new` y `overdue` son rutas propias de app/loans/.
const DETALLE_PRESTAMO = /^\/loans\/(?!(?:new|overdue)\/?$)[^/]+\/?$/;

/** Rutas con su propia barra fija abajo: la barra inferior de navegación no se muestra. */
export function sinBarraInferior(pathname: string): boolean {
  return SIN_BARRA_INFERIOR.includes(pathname) || DETALLE_PRESTAMO.test(pathname);
}

function esCampoDeTexto(el: EventTarget | null) {
  return el instanceof HTMLElement && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select, [contenteditable=true]');
}

interface AppLayoutProps {
  children: React.ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { isAuthenticated, isLoading } = useAuth();
  const can = useCan();
  const pendientes = usePendientesEcfContador();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const isMobile = useIsMobile();
  // Con el teclado abierto la barra inferior taparía el botón del formulario.
  const [escribiendo, setEscribiendo] = useState(false);

  const isPublicPage = esPaginaPublica(pathname);

  // La barra vuelve al soltar el campo, pero no a mitad de un toque: el toque que quita el
  // foco (p. ej. sobre «Continuar») empieza con la barra oculta y, si la barra apareciera en
  // ese instante sobre el botón, el toque terminaría en la barra y el botón no recibiría el
  // clic. Con un puntero abajo se espera al clic (o a soltar) para mostrarla.
  const punteroAbajo = useRef(false);
  useEffect(() => {
    const abajo = () => {
      punteroAbajo.current = true;
    };
    const arriba = () => {
      punteroAbajo.current = false;
    };
    document.addEventListener('pointerdown', abajo, true);
    document.addEventListener('pointerup', arriba, true);
    document.addEventListener('pointercancel', arriba, true);
    return () => {
      document.removeEventListener('pointerdown', abajo, true);
      document.removeEventListener('pointerup', arriba, true);
      document.removeEventListener('pointercancel', arriba, true);
    };
  }, []);

  const soltarCampo = useCallback(() => {
    // Si el foco pasó a otro campo de texto, la barra sigue oculta.
    const mostrar = () => {
      if (!esCampoDeTexto(document.activeElement)) setEscribiendo(false);
    };
    if (!punteroAbajo.current) {
      mostrar();
      return;
    }
    let hecho = false;
    const fin = () => {
      if (hecho) return;
      hecho = true;
      window.removeEventListener('click', fin, true);
      window.clearTimeout(respaldo);
      // Después del clic: el manejador del botón ya corrió.
      window.setTimeout(mostrar, 0);
    };
    window.addEventListener('click', fin, true);
    const respaldo = window.setTimeout(fin, 700); // toque sin clic (arrastre, cancelado)
  }, []);

  // Close sidebar on route change (mobile). Al enviar un formulario el campo
  // puede desmontarse sin blur (iOS): la barra inferior vuelve con la página nueva.
  useEffect(() => {
    setSidebarOpen(false);
    setEscribiendo(false);
  }, [pathname]);

  // Redirect to login if not authenticated and trying to access protected page
  useEffect(() => {
    if (!isLoading && !isAuthenticated && !isPublicPage) {
      router.push('/login');
    }
  }, [isLoading, isAuthenticated, isPublicPage, router]);

  // Show loading state while checking authentication
  if (isLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-background">
        <Image
          src="/logo.svg"
          alt="CrediFlux"
          width={200}
          height={50}
          className="h-12 w-auto"
          priority
        />
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
      </div>
    );
  }

  // If it's a public page, don't show sidebar
  if (isPublicPage) {
    return (
      <SimplePageTransition>
        {children}
      </SimplePageTransition>
    );
  }

  if (isAuthenticated) {
    const conBarraInferior = isMobile && !escribiendo && !sinBarraInferior(pathname);
    return (
      <div
        className="min-h-[100dvh] bg-background"
        data-bottom-nav={conBarraInferior || undefined}
        onFocus={(e) => esCampoDeTexto(e.target) && setEscribiendo(true)}
        onBlur={(e) => esCampoDeTexto(e.target) && soltarCampo()}
      >
        {isMobile && (
          <div
            aria-hidden="true"
            className={`fixed inset-0 z-40 bg-black/40 transition-opacity duration-slow ease-out ${
              sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <Sidebar drawer={isMobile} isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} pendientes={pendientes} />

        <div className={isMobile ? (conBarraInferior ? 'm-content' : undefined) : 'ml-[240px]'}>
          {isMobile ? <MobileTopBar onMenu={() => setSidebarOpen(true)} /> : <Header />}
          <SimplePageTransition>{children}</SimplePageTransition>
        </div>

        {conBarraInferior && <MobileNav onMore={() => setSidebarOpen(true)} pendientes={pendientes} />}

        {/* El backend exige ai.access en el chat; sin él, ni se ofrece. */}
        {can('ai.access') && <AIChatBubble />}
      </div>
    );
  }

  // If not authenticated and not a public page, show nothing (will redirect)
  return null;
}
