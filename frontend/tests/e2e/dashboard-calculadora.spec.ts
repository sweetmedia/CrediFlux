import { expect, test, type Page } from '@playwright/test';

/**
 * Punta a punta del dashboard y la calculadora: el dueño entra y ve el dashboard de Gerencia
 * (cartera bruta y la meta de cobro sin definir), cambia el periodo a Trimestre, abre la
 * Calculadora, elige el método Francés y «Crear préstamo con estos términos» abre el alta del
 * préstamo con el monto de la simulación.
 *
 * Necesita una sesión del dueño de una financiera (E2E_EMAIL / E2E_PASSWORD, p. ej. el dueño
 * del tenant demo), PLAYWRIGHT_BASE_URL con su subdominio (http://demo.localhost:3102) y el demo
 * sembrado (`manage.py tenant_command seed_demo_data --schema=demo --reset`), sin meta de cobro.
 * Sólo lee: no crea el préstamo.
 */

const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

test.use({ actionTimeout: 15_000 });
test.skip(!CON_SESION, 'Requiere E2E_EMAIL y E2E_PASSWORD del dueño de una financiera');

async function entrar(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Correo').fill(process.env.E2E_EMAIL!);
  await page.getByLabel('Contraseña', { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

test('gerencia → trimestre → calculadora → francés → crear préstamo con el monto', async ({ page }, testInfo) => {
  const movil = testInfo.project.name === 'mobile';
  test.setTimeout(90_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);

  // ── Dashboard de Gerencia (el dueño): cartera bruta y la meta de cobro por definir.
  await page.goto('/dashboard');
  if (movil) {
    // Teléfono: Inicio, sin selector de periodo ni meta de cobro.
    await expect(page.getByText('Cartera activa', { exact: true })).toBeVisible();
    await expect(page.getByText('Por cobrar hoy', { exact: true })).toBeVisible();
  } else {
    await expect(page.getByText('Cartera bruta', { exact: true })).toBeVisible();
    await expect(page.getByText('Define tu meta de cobro mensual')).toBeVisible();

    // ── Periodo: Trimestre.
    const periodo = page.getByRole('tablist', { name: 'Periodo' });
    const trimestre = periodo.getByRole('tab', { name: 'Trimestre', exact: true });
    await trimestre.click();
    await expect(trimestre).toHaveAttribute('aria-selected', 'true');
    await expect(periodo.getByRole('tab', { name: 'Mes', exact: true })).toHaveAttribute('aria-selected', 'false');
    // Las cifras del periodo se recalculan sin romper la página.
    await expect(page.getByText('Cartera bruta', { exact: true })).toBeVisible();
  }

  // ── Calculadora por el menú (en móvil, primero se abre el menú plegado).
  const abrirMenu = page.getByRole('button', { name: 'Abrir menú' });
  if (await abrirMenu.isVisible()) await abrirMenu.click();
  await page
    .getByRole('navigation', { name: 'Navegación principal' })
    .getByRole('link', { name: 'Calculadora', exact: true })
    .click();
  await page.waitForURL(/\/calculator$/);

  const monto = page.getByLabel('Monto del préstamo');
  await expect(monto).toHaveValue('100,000.00');
  await page.getByLabel('Método').selectOption({ label: 'Francés · cuota fija' });
  await expect(page.getByLabel('Método')).toHaveValue('french');

  // ── Crear préstamo con estos términos → alta con el monto y el método de la simulación.
  await page.getByRole('link', { name: 'Crear préstamo con estos términos' }).click();
  await page.waitForURL(/\/loans\/new\?/);
  const params = new URL(page.url()).searchParams;
  expect(params.get('principal')).toBe('100000.00');
  expect(params.get('method')).toBe('french');
  await expect(
    page.locator('dl div', { has: page.locator('dt', { hasText: /^Monto$/ }) }).locator('dd'),
  ).toHaveText('RD$ 100,000.00');

  expect(errores).toEqual([]);
});
