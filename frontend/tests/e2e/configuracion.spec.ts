import { expect, test, type Page } from '@playwright/test';
import { entrar } from './sesion';

/**
 * F4b: configuración.
 *
 * Necesita la sesión del dueño de una financiera (E2E_EMAIL / E2E_PASSWORD, p. ej. el dueño del
 * tenant demo) y PLAYWRIGHT_BASE_URL con su subdominio (http://demo.localhost:3102). La política
 * del demo trae mora (fija o porcentual), así que «Días de gracia» está a la vista.
 *
 * La prueba de políticas cambia «Días de gracia» y lo devuelve al valor original por la API al
 * final, pase lo que pase, así que se puede repetir.
 */

const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

test.use({ actionTimeout: 15_000 });
test.skip(!CON_SESION, 'Requiere E2E_EMAIL y E2E_PASSWORD de una financiera');

/** PATCH a la política con el token de la sesión de la página (sin pasar por la pantalla). */
async function patchPolitica(page: Page, url: string, cuerpo: Record<string, unknown>) {
  return page.evaluate(
    async ({ url, cuerpo }) => {
      const r = await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('access_token')}` },
        body: JSON.stringify(cuerpo),
      });
      return r.status;
    },
    { url, cuerpo },
  );
}

test('índice: tres secciones con sus tarjetas', async ({ page }) => {
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Configuración' })).toBeVisible();

  for (const seccion of ['Operación', 'Equipo y seguridad', 'Financiera y comunicación']) {
    await expect(page.getByRole('main').getByText(seccion, { exact: true })).toBeVisible();
  }
  for (const tarjeta of ['Políticas de préstamos', 'Tu perfil', 'Seguridad', 'Organización', 'Apariencia', 'Canales y alertas']) {
    await expect(page.getByRole('link', { name: new RegExp(`^${tarjeta}`) })).toBeVisible();
  }

  expect(errores).toEqual([]);
});

test('políticas: «Días de gracia» se guarda, sobrevive a recargar y el índice lo refleja', async ({ page }) => {
  test.setTimeout(90_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  const carga = page.waitForResponse((r) => /\/api\/tenants\/settings\/$/.test(new URL(r.url()).pathname) && r.request().method() === 'GET');
  await page.goto('/settings/loans');
  const respuesta = await carga;
  const urlApi = respuesta.url();
  const original = Number((await respuesta.json()).grace_period_days);
  const nuevo = original === 7 ? 8 : 7;

  try {
    await expect(page.getByRole('heading', { level: 1, name: 'Políticas de préstamos' })).toBeVisible();
    const campo = page.locator('#grace_period_days');
    await expect(campo).toHaveValue(String(original));

    await campo.fill(String(nuevo));
    const barra = page.getByRole('region', { name: 'Cambios sin guardar' });
    await expect(barra).toBeVisible();
    await expect(barra).toContainText('1 cambio sin guardar · días de gracia');

    const guardado = page.waitForResponse((r) => r.url() === urlApi && r.request().method() === 'PATCH');
    await barra.getByRole('button', { name: 'Guardar cambios' }).click();
    expect((await guardado).status()).toBe(200);
    await expect(barra).toHaveCount(0);

    await page.reload();
    await expect(page.locator('#grace_period_days')).toHaveValue(String(nuevo));

    await page.goto('/settings');
    const tarjeta = page.getByRole('link', { name: /^Políticas de préstamos/ });
    await expect(tarjeta).toContainText(`tras ${nuevo} días`);
  } finally {
    // Devuelve el valor original aunque algo de arriba falle.
    expect(await patchPolitica(page, urlApi, { grace_period_days: original })).toBe(200);
  }

  expect(errores).toEqual([]);
});

test('e-CF: «Probar ahora» muestra un resultado sin 500', async ({ page }) => {
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  await page.goto('/settings/ecf');
  const boton = page.getByRole('button', { name: 'Probar ahora' });
  await expect(boton).toBeVisible();

  const prueba = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/billing/ecf-provider/status/' && r.request().method() === 'GET',
  );
  await boton.click();
  expect((await prueba).status()).toBeLessThan(500);
  // Sin key guardada el demo responde «No configurado»; con key, «Conectado» o «Sin conexión».
  await expect(page.getByRole('status').filter({ hasText: /^(Conectado|Sin conexión|No configurado)/ })).toBeVisible();

  expect(errores).toEqual([]);
});

test('menú de usuario → «Mi perfil» abre /settings/profile', async ({ page }) => {
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Menú de usuario' }).click();
  await page.getByRole('dialog', { name: 'Menú de usuario' }).getByRole('link', { name: 'Mi perfil' }).click();
  await page.waitForURL(/\/settings\/profile$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Mi perfil' })).toBeVisible();

  expect(errores).toEqual([]);
});
