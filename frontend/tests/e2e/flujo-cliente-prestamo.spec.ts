import { expect, test, type Page } from '@playwright/test';

/**
 * Punta a punta del núcleo: cliente nuevo (sin datos laborales) → solicitud de préstamo de
 * RD$ 50,000 al 5 % mensual en 12 cuotas (francés) → aprobar → firma del cliente → desembolsar.
 * El detalle muestra la cuota RD$ 5,641.27 y el contrato que nació con la solicitud.
 *
 * Necesita una sesión de una financiera (E2E_EMAIL / E2E_PASSWORD, p. ej. el dueño del tenant
 * demo) y PLAYWRIGHT_BASE_URL con su subdominio (http://demo.localhost:3102). El usuario debe
 * poder aprobar y desembolsar (dueño o admin: la regla de quien aprueba no desembolsa no le
 * aplica) y la política del tenant no debe exigir documentos que este flujo no carga
 * (documento de identidad, garante, garantía o score).
 */

const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 15_000 });
test.skip(!CON_SESION, 'Requiere E2E_EMAIL y E2E_PASSWORD de una financiera');

/** Cédula de 11 dígitos distinta en cada corrida (no se consulta el padrón). */
function cedulaNueva(): string {
  const n = `${Date.now()}${Math.floor(Math.random() * 10)}`.slice(-10);
  return `4${n}`;
}

async function entrar(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Correo').fill(process.env.E2E_EMAIL!);
  await page.getByLabel('Contraseña', { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

async function continuar(page: Page) {
  await page.getByRole('button', { name: /^Continuar/ }).click();
}

test('cliente → préstamo → aprobar → firmar → desembolsar', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  // Único por corrida y por proyecto (chromium y mobile corren a la vez).
  const sufijo = `${testInfo.project.name.slice(0, 3)}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.toUpperCase();
  const apellido = `Prueba${sufijo}`;

  await entrar(page);

  // ── Cliente nuevo: identidad, personales; laborales y referencias se dejan vacíos.
  await page.goto('/customers/new');
  await page.getByRole('textbox', { name: 'Número de cédula' }).fill(cedulaNueva());
  // La cédula completa dispara la consulta al padrón; se continúa cuando termina (la cédula
  // inventada no está en el padrón: los datos se escriben a mano).
  await expect(page.getByText(/No se encontró en el padrón|No se pudo consultar el padrón/)).toBeVisible();
  await continuar(page);

  await page.getByLabel('Nombres').fill('Elena');
  await page.getByLabel('Primer apellido').fill(apellido);
  await page.getByLabel('Fecha de nacimiento').fill('1990-05-15');
  await page.getByLabel('Teléfono', { exact: true }).fill('809-555-0199');
  await page.getByLabel('Dirección actual').fill('Calle Las Flores #12, Los Jardines');
  await page.getByLabel('Ciudad').fill('Santo Domingo');
  await page.getByLabel('Provincia').selectOption({ index: 1 });
  await continuar(page); // → Laboral (opcional)
  await continuar(page); // → Referencias (opcional)
  await page.getByRole('button', { name: 'Revisar y confirmar' }).click();
  await page.getByRole('button', { name: 'Crear cliente' }).click();
  await page.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Cliente creado')).toBeVisible();

  // ── Solicitud de préstamo (6 pasos).
  await page.goto('/loans/new');
  await page.getByLabel('Buscar cliente').fill(apellido);
  // Las opciones son tarjetas (el radio va oculto): se elige con un clic en la tarjeta.
  await page.getByRole('radiogroup', { name: 'Resultados' }).getByText(`Elena ${apellido}`).click();
  await continuar(page);

  await page.getByRole('radiogroup', { name: 'Tipo de préstamo' }).getByText('Personal', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Monto' }).fill('50000');
  await page.getByLabel('Propósito').fill('Capital de trabajo');
  await continuar(page);

  await page.getByRole('textbox', { name: 'Tasa mensual' }).fill('5');
  await page.getByRole('textbox', { name: 'Plazo' }).fill('12');
  await page.getByRole('radiogroup', { name: 'Método de amortización' }).getByText('Francés · cuota fija').click();
  // La calculadora del servidor da la misma cuota que tendrá el cronograma.
  await expect(page.locator('[data-pay="french"]')).toHaveText('RD$ 5,641.27');
  await continuar(page); // → Garantías
  await continuar(page); // → Garantes
  await continuar(page); // → Revisión
  await expect(page.getByText('Contrato', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Crear solicitud' }).click();

  // El préstamo nace con su contrato, pendiente de firma.
  await expect(page.getByText(/Solicitud creada · contrato .+ pendiente de firma/)).toBeVisible();
  await page.waitForURL(/\/loans\/[0-9a-f-]{36}$/);
  const loanUrl = page.url();

  await page.getByRole('tab', { name: /Documentos/ }).click();
  await expect(page.getByRole('tabpanel').getByText('Por firmar')).toBeVisible();

  // ── Aprobar.
  await page.getByRole('button', { name: 'Aprobar', exact: true }).click();
  await page.getByRole('button', { name: 'Aprobar préstamo' }).click();
  await expect(page.getByText('Préstamo aprobado')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Desembolsar' })).toBeDisabled();
  await expect(page.getByText(/El desembolso se habilita cuando el cliente firme el contrato/)).toBeVisible();

  // ── Firma del cliente (firma simple) desde el contrato.
  await page.getByRole('link', { name: 'Contrato', exact: true }).click();
  await page.waitForURL(/\/contracts\/[0-9a-f-]{36}$/);
  await page.getByRole('link', { name: /Firmar/ }).first().click();
  await page.waitForURL(/\/sign$/);
  await page.getByLabel('Firma simple (sin dibujo)').check();
  await page.getByRole('button', { name: 'Firmar Contrato' }).click();
  await page.waitForURL(/\/contracts\/[0-9a-f-]{36}$/);

  // ── Desembolsar.
  await page.goto(loanUrl);
  await page.getByRole('button', { name: 'Desembolsar' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Desembolsar' }).click();
  await expect(page.getByText('Préstamo desembolsado')).toBeVisible();

  // ── El detalle: activo, 12 cuotas de RD$ 5,641.27 y el contrato vigente.
  // En teléfono la pestaña se llama «Cuotas» y «Cuota» es una fila de «Totales del préstamo».
  const movil = testInfo.project.name === 'mobile';
  await expect(page.getByRole('tab', { name: movil ? /^Cuotas/ : /Amortización/ })).toContainText('12');
  await expect(page.getByText('5,641.27').first()).toBeVisible();
  const cuota = movil
    ? page.locator('.m-dato', { has: page.getByText('Cuota', { exact: true }) }).locator('.m-dato__v')
    : page.locator('dt', { hasText: /^Cuota$/ }).locator('xpath=following-sibling::dd[1]');
  await expect(cuota).toHaveText('RD$ 5,641.27');
  await page.getByRole('tab', { name: /Documentos/ }).click();
  await expect(page.getByRole('tabpanel').getByText('Vigente')).toBeVisible();

  expect(errores).toEqual([]);
});
