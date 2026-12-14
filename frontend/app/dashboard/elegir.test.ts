import { describe, expect, it } from 'vitest';
import type { User } from '@/types';
import { elegirDashboard, puedeAlternar } from './elegir';

const usuario = (role: string, is_tenant_owner = false) => ({ role, is_tenant_owner }) as unknown as User;
const con = (...codigos: string[]) => (c: string) => codigos.includes(c);
const todo = () => true;

describe('elegirDashboard', () => {
  it('el dueño ve Gerencia, cualquiera sea su rol', () => {
    expect(elegirDashboard(usuario('collector', true), todo)).toBe('gerencia');
    expect(elegirDashboard(usuario('viewer', true), todo)).toBe('gerencia');
  });

  it('admin y manager ven Gerencia', () => {
    expect(elegirDashboard(usuario('admin'), todo)).toBe('gerencia');
    expect(elegirDashboard(usuario('manager'), todo)).toBe('gerencia');
  });

  it('collector y collection_supervisor con collections.view ven Cobranza', () => {
    expect(elegirDashboard(usuario('collector'), con('collections.view'))).toBe('cobranza');
    expect(elegirDashboard(usuario('collection_supervisor'), con('collections.view'))).toBe('cobranza');
  });

  it('collector sin collections.view ve Gerencia (recortada por el servidor)', () => {
    expect(elegirDashboard(usuario('collector'), con())).toBe('gerencia');
    expect(elegirDashboard(usuario('collection_supervisor'), con('loans.view'))).toBe('gerencia');
  });

  it('cajero, consulta y un rol propio ven Gerencia aunque tengan collections.view', () => {
    expect(elegirDashboard(usuario('cashier'), todo)).toBe('gerencia');
    expect(elegirDashboard(usuario('viewer'), todo)).toBe('gerencia');
    expect(elegirDashboard(usuario('cobros_zona_norte'), todo)).toBe('gerencia');
  });
});

describe('puedeAlternar', () => {
  it('dueño, admin y manager con collections.view pueden ver las dos', () => {
    expect(puedeAlternar(usuario('viewer', true), todo)).toBe(true);
    expect(puedeAlternar(usuario('admin'), con('collections.view'))).toBe(true);
    expect(puedeAlternar(usuario('manager'), con('collections.view'))).toBe(true);
  });

  it('sin collections.view, o con otro rol, no hay enlace para alternar', () => {
    expect(puedeAlternar(usuario('manager'), con('loans.view'))).toBe(false);
    expect(puedeAlternar(usuario('collector'), todo)).toBe(false);
    expect(puedeAlternar(usuario('cashier'), todo)).toBe(false);
  });
});
