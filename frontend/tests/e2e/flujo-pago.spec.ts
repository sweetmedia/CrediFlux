import { expect, test, type Page } from '@playwright/test';

/**
 * Punta a punta del cobro: Pagos → Registrar pago → buscar un préstamo en mora → «Ponerse al
 * día» → registrar. El detalle muestra las cuotas vencidas en «Cómo se aplicó» y el pago
 * queda primero en la lista.
 *
 * Necesita una sesión de una financiera (E2E_EMAIL / E2E_PASSWORD, p. ej. el dueño del tenant
 * demo), PLAYWRIGHT_BASE_URL con su subdominio (http://demo.localhost:3102) y el demo recién
 * sembrado (`manage.py tenant_command seed_demo_data --schema=demo --reset`): cada corrida pone
 * al día los préstamos que usa. Chromium cobra el préstamo del prototipo (Carlos Díaz Mora:
 * cuotas 3–4 vencidas con mora de RD$ 500, al día 11,200 · cuota más vieja 5,600 · saldar 46,600,
 * con el interés de 3 cuotas por saldo anticipado);
 * móvil, otro préstamo en mora del demo (Miguel Torres Bautista, 1 cuota vencida) y la rama móvil
 * de la pantalla (atajos como chips, botón fijo), para que los dos proyectos corran a la vez sin
 * pisarse; el préstamo de Juan Carlos Rodríguez Marte queda para `movil.spec.ts`.
 */

const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

test.use({ actionTimeout: 15_000 });
test.skip(!CON_SESION, 'Requiere E2E_EMAIL y E2E_PASSWORD de una financiera');

const PRESTAMO: Record<string, { buscar: string; cliente: string; vencidas: number; atajos?: string[] }> = {
  chromium: {
    buscar: 'Díaz Mora',
    cliente: 'Carlos Díaz Mora',
    vencidas: 2,
    atajos: ['Ponerse al día 11,200.00', 'Cuota más vieja 5,600.00', 'Saldar préstamo 46,600.00'],
  },
  mobile: { buscar: 'Torres Bautista', cliente: 'Miguel Torres Bautista', vencidas: 1 },
};

async function entrar(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Correo').fill(process.env.E2E_EMAIL!);
  await page.getByLabel('Contraseña', { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

test('pagos → registrar → ponerse al día → detalle con su reparto → primero en la lista', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const prestamo = PRESTAMO[testInfo.project.name];
  const movil = testInfo.project.name === 'mobile';
  test.skip(!prestamo, `Sin préstamo de prueba para el proyecto ${testInfo.project.name}`);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);

  // ── Pagos → Registrar pago.
  await page.goto('/payments');
  await page.getByRole('link', { name: 'Registrar pago' }).first().click();
  await page.waitForURL(/\/payments\/new/);

  // ── Buscar el préstamo en mora (búsqueda en el servidor) y elegirlo.
  await page.getByLabel('Buscar por número, cliente o cédula').fill(prestamo.buscar);
  const resultado = page
    .getByRole('radiogroup', { name: 'Préstamos encontrados' })
    .locator('label', { hasText: prestamo.cliente });
  await expect(resultado).toContainText('Mora');
  await resultado.click();
  // Escritorio: ficha «Préstamo elegido»; móvil: el subtítulo de la pantalla cuenta las cuotas vencidas.
  if (movil) await expect(page.getByText(`${prestamo.cliente} · ${prestamo.vencidas} cuota`)).toBeVisible();
  else await expect(page.getByRole('group', { name: 'Préstamo elegido' })).toContainText(prestamo.cliente);

  // ── Atajos del servidor; «Ponerse al día» llena el monto.
  for (const texto of prestamo.atajos ?? []) {
    await expect(page.getByRole('button', { name: texto })).toBeVisible();
  }
  if (prestamo.atajos) {
    await expect(page.getByRole('button', { name: /^Saldar préstamo/ })).toHaveAccessibleDescription(
      'Incluye el interés de 3 cuotas por saldo anticipado.',
    );
  }
  // Móvil: los atajos son chips (role tab).
  await page.getByRole(movil ? 'tab' : 'button', { name: movil ? /^Al día/ : /^Ponerse al día/ }).click();
  const registrar = page.getByRole('button', { name: /^Registrar RD\$/ });
  await expect(registrar).toBeEnabled();
  if (prestamo.atajos) await expect(registrar).toHaveText('Registrar RD$ 11,200.00');

  // Sin WhatsApp: los teléfonos del demo son de muestra.
  const whatsapp = page.getByLabel(/Enviar recibo por WhatsApp/);
  if (await whatsapp.count()) await whatsapp.uncheck();

  await registrar.click();
  await page.waitForURL(/\/payments\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/^Pago registrado/)).toBeVisible();

  // ── Detalle: las cuotas vencidas en «Cómo se aplicó».
  const aplicado = page.locator('section', { has: page.getByRole('heading', { name: 'Cómo se aplicó' }) });
  await expect(aplicado.locator('tbody tr')).toHaveCount(prestamo.vencidas);
  // Con el detalle ya cargado, el título es el número del pago.
  const titulo = page.getByRole('heading', { level: 1 });
  await expect(titulo).not.toHaveText(/Registrar pago/);
  const numero = (await titulo.textContent())?.trim() ?? '';
  expect(numero).not.toBe('');

  // ── De vuelta en la lista, el pago va arriba (lo más reciente primero). El otro proyecto
  // cobra a la vez: si registró después, su pago es el único que puede ir encima.
  await page.goto('/payments');
  const fila = page.locator('tbody tr', { hasText: numero });
  await expect(fila).toContainText(prestamo.cliente);
  const arriba = await page.locator('tbody tr').evaluateAll(
    (filas, n) => filas.slice(0, filas.findIndex((f) => f.textContent?.includes(n))).map((f) => f.textContent ?? ''),
    numero,
  );
  const otros = Object.entries(PRESTAMO)
    .filter(([proyecto]) => proyecto !== testInfo.project.name)
    .map(([, p]) => p.cliente)
    // `movil.spec.ts` cobra a Juan Carlos Rodríguez Marte en el proyecto móvil a la vez.
    .concat('Juan Carlos Rodríguez Marte');
  expect(arriba.length).toBeLessThanOrEqual(otros.length);
  for (const texto of arriba) expect(otros.some((c) => texto.includes(c))).toBe(true);

  expect(errores).toEqual([]);
});
