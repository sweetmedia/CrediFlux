import { useEffect } from 'react';
import { useHash, useRouter } from '@/lib/navigation';

/**
 * `/settings/general` ya no es una página: cada pestaña vieja tiene la suya.
 * Los enlaces guardados (`/settings/general#business`…) llevan a la nueva;
 * sin pestaña conocida, al índice de Configuración.
 */
const DESTINOS: Record<string, string> = {
  profile: '/settings/profile',
  security: '/settings/security',
  business: '/settings/organization',
  email: '/settings/channels',
  notifications: '/settings/channels',
  appearance: '/settings/appearance',
};

export default function SettingsGeneralRedirect() {
  const hash = useHash();
  const router = useRouter();
  const pestana = hash.replace(/^#/, '');
  const destino = Object.hasOwn(DESTINOS, pestana) ? DESTINOS[pestana] : '/settings';

  useEffect(() => {
    router.replace(destino);
  }, [router, destino]);

  return null;
}
