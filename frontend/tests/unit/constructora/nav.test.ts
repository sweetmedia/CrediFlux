import { describe, expect, it } from 'vitest';
import { NAV_GROUPS, visibleNavGroups } from '@/components/layout/nav';

const labels = (groups: ReturnType<typeof visibleNavGroups>, id: string) =>
  groups.find((g) => g.id === id)?.items.map((i) => i.label);

describe('menú del módulo Constructora', () => {
  it('sin el módulo no hay grupo ni ítem de configuración', () => {
    const groups = visibleNavGroups(NAV_GROUPS, () => true, ['loans']);
    expect(groups.find((g) => g.id === 'constructora')).toBeUndefined();
    expect(labels(groups, 'admin')).not.toContain('Constructora');
  });

  it('con el módulo salen los cinco ítems, después de Operación', () => {
    const groups = visibleNavGroups(NAV_GROUPS, () => true, ['loans', 'constructora']);
    expect(labels(groups, 'constructora')).toEqual(['Proyectos', 'Ventas', 'Prospectos', 'Comisiones', 'Vendedores']);
    const ids = groups.map((g) => g.id);
    expect(ids.indexOf('constructora')).toBe(ids.indexOf('operacion') + 1);
    expect(groups.find((g) => g.id === 'admin')?.items.find((i) => i.label === 'Constructora')?.href).toBe(
      '/settings/constructora',
    );
  });

  it('cada ítem pide su permiso', () => {
    const groups = visibleNavGroups(NAV_GROUPS, (c) => c === 'constructora.sales.view', ['constructora']);
    expect(labels(groups, 'constructora')).toEqual(['Ventas', 'Vendedores']);
    expect(labels(groups, 'admin') ?? []).not.toContain('Constructora');
  });

  it('el ajuste de Constructora pide `constructora.settings`', () => {
    const groups = visibleNavGroups(NAV_GROUPS, (c) => c === 'constructora.settings', ['constructora']);
    expect(labels(groups, 'admin')).toEqual(['Constructora']);
    expect(groups.find((g) => g.id === 'constructora')).toBeUndefined();
  });

  it('sin el argumento de módulos se comporta como un tenant sólo con préstamos', () => {
    const groups = visibleNavGroups(NAV_GROUPS, () => true);
    expect(groups.find((g) => g.id === 'constructora')).toBeUndefined();
  });
});
