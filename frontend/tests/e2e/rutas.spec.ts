import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { ARCHIVO_SESION, CON_SESION } from './sesion';

/**
 * Humo de rutas: cada página estática de `app/` (su `page.tsx`) carga sin la pantalla de
 * error de React Router ni errores de JavaScript.
 *
 * Con E2E_EMAIL / E2E_PASSWORD (p. ej. el superusuario de
 * backend/setup_initial_tenant.py) entra primero y recorre las páginas
 * autenticadas; sin ellas recorre lo que se ve sin sesión.
 */

const APP_DIR = fileURLToPath(new URL('../../app', import.meta.url));

function rutasEstaticas(dir = APP_DIR, base = ''): string[] {
  const rutas: string[] = [];
  for (const nombre of readdirSync(dir)) {
    const full = path.join(dir, nombre);
    if (!statSync(full).isDirectory()) {
      if (nombre === 'page.tsx') rutas.push(base || '/');
      continue;
    }
    if (nombre.startsWith('[')) continue; // dinámicas: necesitan datos
    const segmento = /^\(.*\)$/.test(nombre) ? '' : `/${nombre}`;
    rutas.push(...rutasEstaticas(full, base + segmento));
  }
  return rutas;
}

const ERROR_ROUTER = /Unexpected Application Error|Failed to fetch dynamically imported module/;


// La sesión la guarda el proyecto `sesion` una vez por corrida (ver sesion.ts).

async function abrir(browser: import('@playwright/test').Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext({ baseURL, storageState: CON_SESION ? ARCHIVO_SESION : undefined });
  return context.newPage();
}

for (const ruta of rutasEstaticas()) {
  test(`carga ${ruta}`, async ({ browser }, testInfo) => {
    const page = await abrir(browser, testInfo.project.use.baseURL);
    const errores: string[] = [];
    page.on('pageerror', (e) => errores.push(e.message));

    await page.goto(ruta);
    await page.waitForLoadState('networkidle');

    await expect(page.locator('body')).not.toHaveText(ERROR_ROUTER);
    expect((await page.locator('body').innerText()).trim().length).toBeGreaterThan(20);
    expect(errores).toEqual([]);
    await page.context().close();
  });
}
