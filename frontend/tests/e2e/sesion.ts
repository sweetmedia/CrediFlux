import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page } from '@playwright/test';

/**
 * Sesión compartida de las pruebas e2e.
 *
 * El proyecto `sesion` (sesion.setup.ts) inicia sesión UNA vez por corrida con
 * E2E_EMAIL / E2E_PASSWORD y guarda cookies + localStorage aquí. Así correr
 * escritorio y móvil juntos no choca con el límite de inicios de sesión del
 * backend (anon 60/min en desarrollo). El archivo lleva tokens: está en .gitignore.
 */
export const ARCHIVO_SESION = fileURLToPath(new URL('../../playwright/.auth/sesion.json', import.meta.url));

export const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

type Estado = Awaited<ReturnType<BrowserContext['storageState']>>;

/** Pone la sesión guardada en el contexto de la página (sin pasar por /login). */
export async function entrar(page: Page) {
  const estado = JSON.parse(fs.readFileSync(ARCHIVO_SESION, 'utf8')) as Estado;
  const context = page.context();
  if (estado.cookies.length) await context.addCookies(estado.cookies);
  await context.addInitScript((origins: Estado['origins']) => {
    // Sólo la primera carga de la pestaña: después la app maneja sus tokens.
    if (sessionStorage.getItem('__e2e_sesion')) return;
    const o = origins.find((x) => x.origin === location.origin);
    for (const { name, value } of o?.localStorage ?? []) localStorage.setItem(name, value);
    sessionStorage.setItem('__e2e_sesion', '1');
  }, estado.origins);
}
