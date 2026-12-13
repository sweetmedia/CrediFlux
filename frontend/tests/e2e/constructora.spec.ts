import { expect, test } from '@playwright/test';

/**
 * Recorrido de punta a punta del módulo Constructora: Proyectos → Residencial Gabriel III → mapa →
 * la venta canónica (VT-2025-0042) → balance en PDF → pago por Zelle con comprobante → «por confirmar».
 *
 * Necesita un backend con el módulo `constructora` encendido y los datos de
 * `python manage.py constructora_demo --schema <tenant>`, y un usuario que pueda ver proyectos y
 * ventas y registrar pagos (el dueño sirve). Sin E2E_EMAIL / E2E_PASSWORD se salta.
 *
 *   E2E_EMAIL=... E2E_PASSWORD=... PLAYWRIGHT_BASE_URL=http://demo.localhost:3131 \
 *     npm run test:e2e -- constructora.spec.ts --project=chromium
 *
 * OJO: registra un pago de verdad en el tenant al que apunta; úsalo sólo contra una base de demo.
 */

const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

// PNG de 1×1 píxel: el comprobante mínimo que acepta el backend (png, jpg, webp o pdf, hasta 10 MB).
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

test.skip(!CON_SESION, 'Define E2E_EMAIL y E2E_PASSWORD (y el demo de Constructora cargado) para correr este recorrido.');

test('proyecto → mapa → venta canónica → balance en PDF → pago por Zelle por confirmar', async ({ page }) => {
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  // Entra.
  await page.goto('/login');
  await page.getByLabel('Correo').fill(process.env.E2E_EMAIL!);
  await page.getByLabel('Contraseña', { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));

  // Proyectos → Gabriel III.
  await page.goto('/constructora/projects');
  await expect(page.getByRole('heading', { level: 1, name: 'Proyectos' })).toBeVisible();
  await page.getByRole('link', { name: 'Residencial Gabriel III' }).first().click();
  await expect(page.getByRole('heading', { name: 'Mapa de unidades' })).toBeVisible();

  // Mapa → la 302 del Edificio 3 (la de la venta canónica) → su ficha → «Ver venta».
  await page.getByRole('button', { name: /Edificio 3 · 302 ·/ }).click();
  await page.getByRole('link', { name: 'Ver venta' }).click();
  await expect(page.getByText('VT-2025-0042').first()).toBeVisible();

  // Balance de cuotas: el backend responde un PDF.
  const pdf = page.waitForResponse((r) => /\/balance\.pdf/.test(r.url()) && r.request().method() === 'GET');
  await page.getByRole('button', { name: 'Imprimir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Balance de cuotas', exact: true }).click();
  const respuesta = await pdf;
  expect(respuesta.status()).toBe(200);
  expect(respuesta.headers()['content-type']).toContain('application/pdf');

  // Registrar pago → Zelle, con comprobante.
  await page.getByRole('link', { name: 'Registrar pago' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Registrar pago' })).toBeVisible();
  await page.getByText('Zelle', { exact: true }).click();
  await page.getByLabel('Monto recibido').fill('100.00');
  await page.getByLabel('Referencia').fill('E2E ZELLE 0001');
  await page.getByLabel('Comprobante').setInputFiles({ name: 'comprobante.png', mimeType: 'image/png', buffer: PNG_1X1 });
  await page.getByRole('button', { name: 'Registrar pago' }).click();

  // Resultado: el depósito entra a una cuenta de banco y queda por confirmar.
  const resultado = page.getByTestId('payment-result');
  await expect(resultado).toBeVisible();
  await expect(resultado.getByText(/por confirmar/i)).toBeVisible();
  await expect(resultado.getByText(/Adjunto: comprobante\.png/)).toBeVisible();
  const numero = (await resultado.getByRole('heading', { level: 2 }).innerText()).split('·')[1].trim();

  // De vuelta en la venta, el pago aparece por confirmar.
  await resultado.getByRole('link', { name: 'Volver a la venta' }).click();
  const fila = page.getByRole('row').filter({ hasText: numero });
  await expect(fila).toBeVisible();
  await expect(fila.getByText('Zelle', { exact: true })).toBeVisible();
  await expect(fila.getByText(/por confirmar/i)).toBeVisible();

  expect(errores).toEqual([]);
});
