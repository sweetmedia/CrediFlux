import { useSearchParams } from '@/lib/navigation';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import Cobranza from './Cobranza';
import Gerencia from './Gerencia';
import InicioMovil from './InicioMovil';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { elegirDashboard, puedeAlternar, type VistaDashboard } from './elegir';

/**
 * Dashboard según el rol: Gerencia o Cobranza. Quien puede ver los dos (dueño, admin o
 * manager con `collections.view`) alterna con `?vista=cobranza|gerencia`.
 */
export default function DashboardPage() {
  const { user } = useAuth();
  const can = useCan();
  const vistaUrl = useSearchParams().get('vista');
  const movil = useIsMobile();

  if (!user) {
    return (
      <main className="cf-root cf-screen db-page min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <p className="db-loading" role="status">
          Cargando indicadores…
        </p>
      </main>
    );
  }

  if (movil) return <InicioMovil />;

  const alterna = puedeAlternar(user, can);
  let vista: VistaDashboard = elegirDashboard(user, can);
  if (alterna && (vistaUrl === 'cobranza' || vistaUrl === 'gerencia')) vista = vistaUrl;

  if (vista === 'cobranza') {
    return <Cobranza alternar={alterna ? { label: 'Ver Gerencia', href: '/dashboard?vista=gerencia' } : undefined} />;
  }
  return <Gerencia alternar={alterna ? { label: 'Ver Cobranza', href: '/dashboard?vista=cobranza' } : undefined} />;
}
