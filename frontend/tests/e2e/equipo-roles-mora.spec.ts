import { expect, test, type Page } from '@playwright/test';
import { entrar } from './sesion';

/**
 * F4a: mora con cobrador, equipo y roles.
 *
 * Necesita una sesión de una financiera (E2E_EMAIL / E2E_PASSWORD, p. ej. el dueño del tenant demo),
 * PLAYWRIGHT_BASE_URL con su subdominio (http://demo.localhost:3102) y el demo recién sembrado
 * (`manage.py tenant_command seed_demo_data --schema=demo --reset`), que trae al cobrador
 * «Ramón Cobrador» (3 préstamos en mora a su nombre), el préstamo en mora de Francisca Espinal
 * sin cobrador y el rol propio «Supervisor de zona».
 *
 * Lo que cambia lo deja como estaba (quita el cobrador, devuelve el permiso, borra la copia del
 * rol), así que se puede repetir sin volver a sembrar. Los recorridos de pago cobran a los otros
 * préstamos en mora, no al de Francisca. En teléfono la mora no asigna (sin selección en lote):
 * sólo se recorre la lista.
 */

const CON_SESION = Boolean(process.env.E2E_EMAIL && process.env.E2E_PASSWORD);

test.use({ actionTimeout: 15_000 });
test.skip(!CON_SESION, 'Requiere E2E_EMAIL y E2E_PASSWORD de una financiera');

const COBRADOR = 'Ramón Cobrador';
const CLIENTE_SIN_COBRADOR = 'Francisca Espinal Vargas';

/** Marca la fila del cliente y abre «Asignar cobrador»; devuelve el diálogo. */
async function abrirAsignar(page: Page, cliente: string) {
  await page.getByRole('checkbox', { name: `Seleccionar ${cliente}` }).check();
  await page.getByRole('button', { name: 'Asignar cobrador' }).click();
  const dialogo = page.getByRole('dialog', { name: 'Asignar cobrador' });
  await expect(dialogo).toBeVisible();
  return dialogo;
}

test('mora: sin cobrador → asignar al cobrador del demo → la fila sale con su nombre', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'La asignación en lote es de escritorio');
  test.setTimeout(90_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  await page.goto('/loans/overdue');
  await expect(page.getByRole('heading', { level: 1, name: 'Préstamos en mora' })).toBeVisible();

  // Chip «Sin cobrador»: queda el préstamo de Francisca.
  await page.getByRole('button', { name: /^Sin cobrador/ }).click();
  const fila = page.getByRole('row', { name: new RegExp(CLIENTE_SIN_COBRADOR) });
  await expect(fila).toHaveCount(1);
  await expect(fila.getByText('Sin asignar')).toBeVisible();

  // Selección + «Asignar cobrador» → elegir al cobrador del demo → Asignar.
  const dialogo = await abrirAsignar(page, CLIENTE_SIN_COBRADOR);
  await expect(dialogo.getByText('1 préstamo seleccionado.')).toBeVisible();
  const selector = dialogo.getByLabel('Cobrador');
  await expect(selector.locator('option', { hasText: COBRADOR })).toHaveCount(1);
  const valor = await selector.locator('option', { hasText: COBRADOR }).getAttribute('value');
  await selector.selectOption(valor!);
  await dialogo.getByRole('button', { name: 'Asignar', exact: true }).click();
  await expect(page.getByText('Cobrador asignado a 1 préstamo.')).toBeVisible();

  // Ya no es «sin cobrador»: con el filtro por el cobrador la fila sale con su nombre.
  await expect(page.getByRole('row', { name: new RegExp(CLIENTE_SIN_COBRADOR) })).toHaveCount(0);
  await page.getByRole('button', { name: /^Sin cobrador/ }).click(); // apaga el chip
  await page.getByRole('combobox', { name: 'Cobrador' }).selectOption(valor!);
  const asignada = page.getByRole('row', { name: new RegExp(CLIENTE_SIN_COBRADOR) });
  await expect(asignada).toHaveCount(1);
  await expect(asignada).toContainText(COBRADOR);

  // Deja el demo como estaba: quita el cobrador.
  const dialogo2 = await abrirAsignar(page, CLIENTE_SIN_COBRADOR);
  await dialogo2.getByRole('button', { name: 'Quitar cobrador' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Quitar cobrador' }).click();
  await expect(page.getByText('Cobrador quitado de 1 préstamo.')).toBeVisible();
  await page.getByRole('combobox', { name: 'Cobrador' }).selectOption('none');
  const libre = page.getByRole('row', { name: new RegExp(CLIENTE_SIN_COBRADOR) });
  await expect(libre).toContainText('Sin asignar');

  expect(errores).toEqual([]);
});

test('mora en teléfono: la lista trae los préstamos y se filtra por la búsqueda', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Recorrido sólo para teléfono');
  test.setTimeout(60_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  await page.goto('/loans/overdue');
  await expect(page.getByRole('heading', { level: 1, name: 'Préstamos en mora' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Buscar préstamos en mora' })).toBeVisible();

  await page.getByRole('searchbox', { name: 'Buscar préstamos en mora' }).fill('Espinal');
  const fila = page.getByRole('link', { name: new RegExp(CLIENTE_SIN_COBRADOR) });
  await expect(fila).toHaveCount(1);
  await expect(fila).toContainText(/\d+ D$/);
  // Sin selección en lote ni columna de cobrador en el teléfono.
  await expect(page.getByRole('checkbox')).toHaveCount(0);

  expect(errores).toEqual([]);
});

test('equipo: buscar al cobrador → detalle → «Rol y permisos» dice «de 51 permisos»', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Equipo se recorre en escritorio');
  test.setTimeout(60_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  await page.goto('/users');
  await expect(page.getByRole('heading', { level: 1, name: /Equipo/ })).toBeVisible();

  await page.getByRole('searchbox', { name: 'Buscar en el equipo' }).fill('cobrador@demo.com');
  const fila = page.getByRole('row', { name: /cobrador@demo\.com/ });
  await expect(fila).toHaveCount(1);
  await expect(fila).toContainText(COBRADOR);
  await fila.click();

  await page.waitForURL(/\/users\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: COBRADOR })).toBeVisible();
  await page.getByRole('tab', { name: 'Rol y permisos' }).click();
  await expect(page.getByText(/\d+ de 51 permisos · sólo lectura/)).toBeVisible();
  await expect(page.getByRole('link', { name: /Editar el rol Cobrador/ })).toBeVisible();

  expect(errores).toEqual([]);
});

test('roles: Supervisor de zona cambia un permiso y sobrevive a recargar; duplicar Cajero y borrar la copia', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Roles se recorre en escritorio');
  test.setTimeout(120_000);
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(e.message));

  await entrar(page);
  await page.goto('/settings/roles');
  await expect(page.getByRole('heading', { level: 1, name: 'Roles y permisos' })).toBeVisible();

  // ── Rol propio: un permiso cambia, se guarda y sigue tras recargar.
  const lista = page.getByRole('navigation', { name: 'Roles' });
  await lista.getByRole('button', { name: /^Supervisor de zona/ }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Supervisor de zona' })).toBeVisible();

  const permiso = page.getByRole('checkbox').first();
  const etiqueta = await permiso.getAttribute('aria-label');
  const antes = await permiso.isChecked();
  const mismo = () => page.getByRole('checkbox', { name: etiqueta! });

  const cambiar = async () => {
    await mismo().locator('xpath=ancestor::label').click();
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByText('Permisos guardados.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Cambios sin guardar' })).toHaveCount(0);
  };

  await cambiar();
  await expect(mismo()).toBeChecked({ checked: !antes });
  await page.goto('/settings/roles?rol=supervisor-de-zona');
  await expect(page.getByRole('heading', { level: 2, name: 'Supervisor de zona' })).toBeVisible();
  await expect(mismo()).toBeChecked({ checked: !antes });

  // Devuelve el permiso.
  await cambiar();
  await expect(mismo()).toBeChecked({ checked: antes });

  // ── Duplicar «Cajero» y eliminar la copia (sin usuarios: pide confirmar).
  const copia = `Cajero copia ${Date.now() % 1_000_000}`;
  await lista.getByRole('button', { name: /^Cajero/ }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Cajero' })).toBeVisible();
  await page.getByRole('button', { name: 'Duplicar' }).click();
  const dialogo = page.getByRole('dialog', { name: 'Duplicar rol' });
  await dialogo.getByLabel('Nombre').fill(copia);
  await dialogo.getByRole('button', { name: 'Crear rol' }).click();
  await expect(page.getByText('Rol creado.')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: copia })).toBeVisible();
  await expect(lista.getByRole('button', { name: new RegExp(`^${copia}`) })).toBeVisible();

  await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await page.getByRole('button', { name: 'Eliminar rol' }).click();
  await expect(page.getByText('Rol eliminado.')).toBeVisible();
  await expect(lista.getByRole('button', { name: new RegExp(`^${copia}`) })).toHaveCount(0);

  expect(errores).toEqual([]);
});
