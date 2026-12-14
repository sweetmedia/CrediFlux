import { describe, expect, it } from 'vitest';
import { textoBarra, unirY } from './textoBarra';

describe('texto de la barra de guardado', () => {
  it('une con «,» y «y»', () => {
    expect(unirY([])).toBe('');
    expect(unirY(['a'])).toBe('a');
    expect(unirY(['a', 'b'])).toBe('a y b');
    expect(unirY(['a', 'b', 'c'])).toBe('a, b y c');
  });

  it('cuenta etiquetas sin repetir', () => {
    expect(textoBarra(['color'])).toBe('1 cambio sin guardar · color');
    expect(textoBarra(['reparto de pagos', 'reparto de pagos', 'rnc'])).toBe('2 cambios sin guardar · reparto de pagos y rnc');
  });
});
