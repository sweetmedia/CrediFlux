import { describe, expect, it } from 'vitest';
import { movedIds, validatePhoto } from '@/lib/constructora/photos';
import { holdCountdown } from '@/lib/constructora/dates';

const file = (name: string, size = 1000) => new File([new Uint8Array(size)], name);

describe('validatePhoto', () => {
  it('acepta png, jpg, jpeg y webp de hasta 5 MB', () => {
    for (const n of ['a.png', 'a.JPG', 'a.jpeg', 'a.webp']) expect(validatePhoto(file(n))).toBeNull();
  });
  it('rechaza otras extensiones y las de más de 5 MB', () => {
    expect(validatePhoto(file('a.gif'))).toMatch(/png, jpg, jpeg, webp \(no \.gif\)/);
    expect(validatePhoto(file('plano.pdf'))).toMatch(/no \.pdf/);
    expect(validatePhoto(file('sin'))).toMatch(/sin extensión/);
    expect(validatePhoto(file('a.png', 5 * 1024 * 1024 + 1))).toBe('La foto no puede pasar de 5 MB.');
  });
});

describe('movedIds', () => {
  it('intercambia con el vecino y no se sale de los bordes', () => {
    expect(movedIds(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(movedIds(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(movedIds(['a', 'b', 'c'], 0, -1)).toBeNull();
    expect(movedIds(['a', 'b', 'c'], 2, 1)).toBeNull();
  });
});

describe('holdCountdown', () => {
  it('dice hoy, en N días o hace N días', () => {
    expect(holdCountdown('2026-04-10', '2026-04-10')).toBe('vence hoy');
    expect(holdCountdown('2026-04-11', '2026-04-10')).toBe('vence en 1 día');
    expect(holdCountdown('2026-04-13', '2026-04-10')).toBe('vence en 3 días');
    expect(holdCountdown('2026-04-07', '2026-04-10')).toBe('venció hace 3 días');
  });
});
