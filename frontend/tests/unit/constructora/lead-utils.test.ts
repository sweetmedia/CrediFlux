import { describe, expect, it } from 'vitest';
import { isStale, whatsappNumber } from '@/lib/constructora/leads';

describe('whatsappNumber', () => {
  it('sólo dígitos', () => expect(whatsappNumber('+1 (718) 555-0119')).toBe('17185550119'));
  it('diez dígitos llevan el 1 de país', () => expect(whatsappNumber('829-555-0142')).toBe('18295550142'));
  it('once dígitos que empiezan en 1 quedan como están', () => expect(whatsappNumber('1-809-555-0125')).toBe('18095550125'));
  it('con menos de diez dígitos no hay enlace', () => {
    expect(whatsappNumber('555-0142')).toBeNull();
    expect(whatsappNumber('abc')).toBeNull();
    expect(whatsappNumber('')).toBeNull();
  });
});

describe('isStale', () => {
  const now = Date.parse('2026-04-10T12:00:00Z');
  it('sólo los nuevos de más de 24 h', () => {
    expect(isStale({ status: 'nuevo', created_at: '2026-04-09T11:59:00Z' }, now)).toBe(true);
    expect(isStale({ status: 'nuevo', created_at: '2026-04-09T12:01:00Z' }, now)).toBe(false);
    expect(isStale({ status: 'contactado', created_at: '2026-04-01T00:00:00Z' }, now)).toBe(false);
  });
});
