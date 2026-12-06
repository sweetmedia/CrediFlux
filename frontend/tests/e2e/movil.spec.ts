import { expect, test, type Page } from '@playwright/test';

/**
 * Recorrido del cobro en teléfono (proyecto `mobile`, Pixel 7, < 768 px): Inicio → barra inferior
 * «Clientes» → buscar → fila con los días de mora → ficha → préstamo → «Registrar pago» fijo →
 * atajo «Al día» → «Registrar RD$ …» → detalle del pago.
 *
 * Cobra a Juan Carlos Rodríguez Marte (cuotas 2–3 vencidas); `flujo-pago.spec.ts` cobra a
 * Miguel Torres Bautista en el mismo proyecto, así que los dos pueden correr a la vez.
 *
 * Necesita una sesión de una financiera (E2E_EMAIL / E2E_PASSWORD, p. ej. el dueño del tenant
 * demo), PLAYWRIGHT_BASE_URL con su subdominio (http://demo.localhost:3102) y el demo recién
 * sembrado (`manage.py tenant_command seed_demo_data --schema=demo --reset`): cada corrida pone
 * al día el préstamo que usa.
 */

const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

test.use({ actionTimeout: 15_000 });
test.skip(!CON_SESION, 'Requiere E2E_EMAIL y E2E_PASSWORD de una financiera');

async function entrar(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Correo').fill(process.env.E2E_EMAIL!);
  await page.getByLabel('Contraseña', { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

test('inicio → clientes → ficha → préstamo → registrar pago al día → detalle del pago', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Recorrido sólo para teléfono');
  test.setTimeout(90_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);

  // ── Inicio: lo que hay por cobrar hoy y un KPI en cifra corta (M o K).
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: /^(Buenos días|Buenas tardes|Buenas noches)/ })).toBeVisible();
  await expect(page.getByText('Por cobrar hoy', { exact: true })).toBeVisible();
  await expect(page.locator('.m-kpi__n', { hasText: /\d[MK]$/ }).first()).toBeVisible();

  // ── Barra inferior → Clientes → buscar.
  const barra = page.getByRole('navigation', { name: 'Navegación inferior' });
  await barra.getByRole('link', { name: 'Clientes' }).click();
  await page.waitForURL(/\/customers$/);
  await page.getByRole('searchbox', { name: 'Buscar clientes' }).fill('Rodríguez Marte');
  const fila = page.getByRole('link', { name: /Juan Carlos Rodríguez Marte/ });
  await expect(fila).toHaveCount(1);
  await expect(fila).toContainText(/\d+ D$/);

  // ── Ficha del cliente → tarjeta del préstamo.
  await fila.click();
  await page.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Juan Carlos Rodríguez Marte');
  await page.locator('a.m-prest').first().click();
  await page.waitForURL(/\/loans\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Balance de capital')).toBeVisible();
  // En el préstamo no hay barra inferior: sólo la barra fija con «Registrar pago».
  await expect(barra).toHaveCount(0);

  // ── Registrar pago → atajo «Al día» → botón fijo.
  await page.getByRole('link', { name: 'Registrar pago' }).click();
  await page.waitForURL(/\/payments\/new\?loan=/);
  await expect(page.getByText(/Juan Carlos Rodríguez Marte · 2 cuotas vencidas/)).toBeVisible();
  await page.getByRole('tab', { name: /^Al día · / }).click();
  const registrar = page.getByRole('button', { name: /^Registrar RD\$/ });
  await expect(registrar).toBeEnabled();

  // Sin WhatsApp: los teléfonos del demo son de muestra.
  const whatsapp = page.getByLabel(/Enviar recibo por WhatsApp/);
  if (await whatsapp.count()) await whatsapp.uncheck();

  await registrar.click();
  await page.waitForURL(/\/payments\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/^Pago registrado/)).toBeVisible();

  // ── Detalle del pago: las dos cuotas vencidas quedaron cubiertas.
  const aplicado = page.locator('section', { has: page.getByRole('heading', { name: 'Cómo se aplicó' }) });
  await expect(aplicado.locator('tbody tr')).toHaveCount(2);

  expect(errores).toEqual([]);
});
