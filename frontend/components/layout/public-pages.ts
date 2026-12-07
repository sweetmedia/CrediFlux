/**
 * Páginas que se ven sin sesión y sin sidebar (`AppLayout`). `/verify-email` es el destino del
 * enlace de verificación de correo, que el backend arma con el dominio del tenant, y
 * `/verify-email/resend` pide uno nuevo.
 */
export const PUBLIC_PAGES = [
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/select-tenant',
  '/reset-password',
  '/verify-email',
  '/verify-email/resend',
  '/disponibilidad',
  '/v2-probe',
];

/** Quita las barras finales: `/login/` es `/login`. Nada más se normaliza (`/disponibilidadX` no es `/disponibilidad`). */
function sinBarraFinal(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

export function esPaginaPublica(pathname: string): boolean {
  return PUBLIC_PAGES.includes(sinBarraFinal(pathname));
}

/**
 * Páginas que no deben tocar la sesión en absoluto: `AuthProvider` no pide perfil ni tenant ni
 * toca los tokens guardados. Es un conjunto aparte de `PUBLIC_PAGES` a propósito: `/login`,
 * `/register`… son públicas pero dependen de la sesión (p. ej. un usuario con sesión que abre /login).
 */
const SIN_SESION = ['/disponibilidad'];

export function esPaginaSinSesion(pathname: string): boolean {
  return SIN_SESION.includes(sinBarraFinal(pathname));
}
