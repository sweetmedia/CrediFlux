import { describe, expect, it } from 'vitest';
import { esPaginaPublica, esPaginaSinSesion } from './public-pages';

describe('páginas públicas (sin sesión ni sidebar)', () => {
  it.each([
    '/login', '/forgot-password', '/reset-password', '/verify-email', '/verify-email/resend', '/disponibilidad',
    '/disponibilidad/', '/disponibilidad//', '/login/',
  ])('%s es pública', (ruta) => {
    expect(esPaginaPublica(ruta)).toBe(true);
  });

  it.each([
    '/dashboard', '/loans', '/verify-email/otra', '/constructora/sales', '/constructora/sales/', '/disponibilidad/otra',
    '/disponibilidadX', '/disponibilidad/x/',
  ])('%s no es pública', (ruta) => {
    expect(esPaginaPublica(ruta)).toBe(false);
  });
});

describe('páginas que no usan la sesión', () => {
  it.each(['/disponibilidad', '/disponibilidad/', '/disponibilidad//'])('%s no usa la sesión', (ruta) => {
    expect(esPaginaSinSesion(ruta)).toBe(true);
  });
  it.each(['/login', '/login/', '/register', '/disponibilidadX', '/disponibilidad/otra', '/dashboard'])('%s sí puede usarla', (ruta) => {
    expect(esPaginaSinSesion(ruta)).toBe(false);
  });
});
