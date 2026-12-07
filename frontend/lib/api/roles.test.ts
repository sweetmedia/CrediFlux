import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
const del = vi.fn();
vi.mock('@/lib/api/client', () => ({
  apiClient: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    patch: (...a: unknown[]) => patch(...a),
    delete: (...a: unknown[]) => del(...a),
  },
}));

import { rolesAPI } from './roles';
import { usersAPI } from './users';
import { loansAPI } from './loans';

beforeEach(() => {
  [get, post, patch, del].forEach((m) => m.mockReset().mockResolvedValue({}));
});

describe('rolesAPI', () => {
  it('list y get usan /api/users/roles/', async () => {
    await rolesAPI.list();
    expect(get).toHaveBeenCalledWith('/api/users/roles/');
    await rolesAPI.get('cajero');
    expect(get).toHaveBeenCalledWith('/api/users/roles/cajero/');
  });

  it('create y update', async () => {
    const body = { name: 'Cajero', description: '', permissions: ['loans.view'] };
    await rolesAPI.create(body);
    expect(post).toHaveBeenCalledWith('/api/users/roles/', body);
    await rolesAPI.update('cajero', { permissions: [] });
    expect(patch).toHaveBeenCalledWith('/api/users/roles/cajero/', { permissions: [] });
  });

  it('reset hace POST …/reset/', async () => {
    await rolesAPI.reset('manager');
    expect(post).toHaveBeenCalledWith('/api/users/roles/manager/reset/');
  });

  it("remove('cajero', 'cashier') pasa reassign_to", async () => {
    await rolesAPI.remove('cajero', 'cashier');
    expect(del).toHaveBeenCalledWith('/api/users/roles/cajero/?reassign_to=cashier');
  });

  it('remove sin destino no manda parámetro', async () => {
    await rolesAPI.remove('cajero');
    expect(del).toHaveBeenCalledWith('/api/users/roles/cajero/');
  });
});

describe('usersAPI (equipo)', () => {
  it('getTeamMembers manda ordering y filtros, omite vacíos', async () => {
    await usersAPI.getTeamMembers({ search: 'ana', role: '', is_active: false, ordering: '-rol', page: 2 });
    const url = get.mock.calls[0][0] as string;
    expect(url).toContain('/api/users/team/?');
    expect(url).toContain('ordering=-rol');
    expect(url).toContain('is_active=false');
    expect(url).toContain('search=ana');
    expect(url).not.toContain('role=');
  });

  it('setTeamMemberPassword hace POST …/set-password/', async () => {
    await usersAPI.setTeamMemberPassword(7, 'Clave-Temporal1');
    expect(post).toHaveBeenCalledWith('/api/users/team/7/set-password/', { password: 'Clave-Temporal1' });
  });
});

describe('loansAPI (cobradores y mora)', () => {
  it('getCollectors y assignCollector', async () => {
    await loansAPI.getCollectors();
    expect(get).toHaveBeenCalledWith('/api/loans/collectors/');
    await loansAPI.assignCollector(['a', 'b'], null);
    expect(post).toHaveBeenCalledWith('/api/loans/assign-collector/', { loan_ids: ['a', 'b'], collector_id: null });
  });

  it('getOverdueBoard serializa los filtros', async () => {
    await loansAPI.getOverdueBoard({ tramo: '31-60', con_promesa: true, sin_gestion: false, collector: 'none', ordering: '-dias', page: 3 });
    const url = get.mock.calls[0][0] as string;
    expect(url.startsWith('/api/loans/overdue-board/?')).toBe(true);
    expect(url).toContain('tramo=31-60');
    expect(url).toContain('con_promesa=1');
    expect(url).not.toContain('sin_gestion');
    expect(url).toContain('collector=none');
    expect(url).toContain('page=3');
  });
});
