import fs from 'node:fs';
import path from 'node:path';
import { test as setup } from '@playwright/test';
import { ARCHIVO_SESION, CON_SESION } from './sesion';

// Un solo login por corrida; los proyectos chromium y mobile dependen de éste.
setup('iniciar sesión', async ({ page }) => {
  setup.skip(!CON_SESION, 'Sin E2E_EMAIL / E2E_PASSWORD: las pruebas con sesión se saltan');
  await page.goto('/login');
  await page.getByLabel('Correo').fill(process.env.E2E_EMAIL!);
  await page.getByLabel('Contraseña', { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  fs.mkdirSync(path.dirname(ARCHIVO_SESION), { recursive: true });
  await page.context().storageState({ path: ARCHIVO_SESION });
});
