/**
 * Menú de la app (ShellV1 del canvas F3). Los grupos plegables recuerdan su
 * estado; cada ítem pide un permiso y un grupo sin ítems visibles se oculta. Facturas
 * recibidas, Proveedores (F6) e Impresos (F7) entran cuando existan sus rutas.
 */
import {
  Banknote, BarChart3, Bell, Building2, Calculator, CheckSquare, ClipboardCheck, DollarSign, FilePlus,
  FileSignature, FileSpreadsheet, FileText, HandCoins, HardHat, Hash, LayoutDashboard, List, MapPin,
  Contact, MessageSquare, PenLine, Percent, Phone, Receipt, Settings, Shield, Sparkles, UserCog, UserPlus,
  Users, type LucideIcon,
} from 'lucide-react';

/*
 * Códigos más finos del catálogo (contracts.create/templates, comms.tasks,
 * collections.mobile/contacts/reminders) se limitan a _PRESTAMOS/_COBRANZA y
 * esconderían entradas que hoy ven contador, cajero y visualizador; por eso
 * esos ítems piden el código de «ver» de su módulo.
 */
export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Código de permiso para verlo; sin él, siempre visible. */
  permission?: string;
  /** Módulo del tenant que lo habilita (`tenant.modules`); sin él, no depende de ningún módulo. */
  module?: string;
}

export interface NavGroup {
  id: string;
  label: string;
  /** Los grupos fijos (Overview, Administración) no se pliegan. */
  collapsible: boolean;
  /** Plegado la primera vez (luego manda lo que eligió el usuario). */
  collapsedByDefault?: boolean;
  /** Módulo que habilita el grupo entero; los ítems lo heredan. */
  module?: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'overview', label: 'Overview', collapsible: false, items: [
      { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { href: '/calculator', label: 'Calculadora', icon: Calculator, permission: 'loans.calculator' },
      { href: '/ai', label: 'Asistente IA', icon: Sparkles, permission: 'ai.access' },
    ],
  },
  {
    id: 'operacion', label: 'Operación', collapsible: true, items: [
      { href: '/loans', label: 'Préstamos', icon: FileText, permission: 'loans.view' },
      { href: '/customers', label: 'Clientes', icon: Users, permission: 'customers.view' },
      { href: '/payments', label: 'Pagos', icon: DollarSign, permission: 'payments.view' },
      { href: '/cashbox', label: 'Caja', icon: Banknote, permission: 'cashbox.view' },
    ],
  },
  {
    id: 'constructora', label: 'Constructora', collapsible: true, module: 'constructora', items: [
      { href: '/constructora/projects', label: 'Proyectos', icon: Building2, permission: 'constructora.projects.view' },
      { href: '/constructora/sales', label: 'Ventas', icon: HandCoins, permission: 'constructora.sales.view' },
      { href: '/constructora/leads', label: 'Prospectos', icon: UserPlus, permission: 'constructora.leads.view' },
      { href: '/constructora/commissions', label: 'Comisiones', icon: Percent, permission: 'constructora.commissions.view' },
      { href: '/constructora/sellers', label: 'Vendedores', icon: Contact, permission: 'constructora.sales.view' },
    ],
  },
  {
    id: 'cobranza', label: 'Cobranza', collapsible: true, items: [
      { href: '/collections', label: 'Mesa de cobranza', icon: Phone, permission: 'collections.view' },
      { href: '/collections/contacts', label: 'Gestiones', icon: PenLine, permission: 'collections.view' },
      { href: '/collections/reminders', label: 'Recordatorios', icon: Bell, permission: 'collections.view' },
      { href: '/collector', label: 'Cobrador móvil', icon: MapPin, permission: 'collections.view' },
      { href: '/collections/reports', label: 'Reportes', icon: BarChart3, permission: 'collections.view' },
    ],
  },
  {
    id: 'facturacion', label: 'Facturación', collapsible: true, collapsedByDefault: true, items: [
      { href: '/billing', label: 'Facturas e-CF', icon: Receipt, permission: 'billing.view' },
      { href: '/billing/sequences', label: 'Secuencias e-NCF', icon: Hash, permission: 'billing.view' },
      { href: '/billing/certificates', label: 'Certificados', icon: Shield, permission: 'billing.view' },
      { href: '/billing/dgii-reports', label: 'Reportes DGII', icon: FileSpreadsheet, permission: 'billing.reports' },
    ],
  },
  {
    id: 'contratos', label: 'Contratos', collapsible: true, collapsedByDefault: true, items: [
      { href: '/contracts', label: 'Contratos', icon: FileSignature, permission: 'contracts.view' },
      { href: '/contracts/generate', label: 'Contrato para préstamo existente', icon: FilePlus, permission: 'contracts.view' },
      { href: '/contract-templates', label: 'Plantillas', icon: List, permission: 'contracts.view' },
    ],
  },
  {
    id: 'comunicaciones', label: 'Comunicaciones', collapsible: true, collapsedByDefault: true, items: [
      { href: '/communications', label: 'Mensajes', icon: MessageSquare, permission: 'comms.view' },
      { href: '/tasks', label: 'Tareas', icon: CheckSquare, permission: 'comms.view' },
    ],
  },
  {
    id: 'admin', label: 'Administración', collapsible: false, items: [
      { href: '/users', label: 'Equipo', icon: UserCog, permission: 'team.view' },
      { href: '/settings/roles', label: 'Roles y permisos', icon: Shield, permission: 'team.view' },
      { href: '/audit', label: 'Auditoría', icon: ClipboardCheck, permission: 'settings.audit' },
      { href: '/settings', label: 'Configuración', icon: Settings, permission: 'settings.view' },
      { href: '/settings/constructora', label: 'Constructora', icon: HardHat, permission: 'constructora.settings', module: 'constructora' },
    ],
  },
];

/**
 * Grupos con sus ítems filtrados por permiso y por módulo del tenant; los grupos que quedan
 * vacíos se omiten. Sin `modules` (sesión sin datos del tenant) sólo cuenta el módulo base.
 */
export function visibleNavGroups(
  groups: NavGroup[],
  can: (code: string) => boolean,
  modules: readonly string[] = ['loans'],
): NavGroup[] {
  const has = (module?: string) => !module || modules.includes(module);
  return groups
    .filter((g) => has(g.module))
    .map((g) => ({
      ...g,
      items: g.items.filter((i) => has(i.module) && (!i.permission || can(i.permission))),
    }))
    .filter((g) => g.items.length > 0);
}

/** Marca activa la ruta exacta o una hija; `/collections` no se activa en `/collections/contacts`. */
export function activeHref(pathname: string, hrefs: string[]): string | undefined {
  return hrefs
    .filter((h) => pathname === h || pathname.startsWith(h + '/'))
    .sort((a, b) => b.length - a.length)[0];
}

/** Etiqueta de la sección para la miga de pan de la barra superior. */
export function sectionFor(pathname: string): { group: string; item?: string } {
  const all = NAV_GROUPS.flatMap((g) => g.items.map((i) => ({ g, i })));
  const href = activeHref(pathname, all.map((x) => x.i.href));
  const hit = all.find((x) => x.i.href === href);
  return hit ? { group: hit.g.label, item: hit.i.label } : { group: '' };
}
