import { describe, expect, it } from 'vitest';
import { buildPatch, changedFields, compareWithPadron, formFromCustomer } from './form';

const base = formFromCustomer({
  first_name: 'Ana',
  last_name: 'Ramírez',
  id_number: '00156789014',
  phone: '+18295558901',
  alternate_phone: '+18095554532',
  monthly_income: 65000,
  occupation: 'Contadora',
  nickname: 'Anita',
  date_of_birth: '1988-03-12',
  gender: 'F',
});

describe('edición del cliente', () => {
  it('muestra el teléfono local y el ingreso con separadores', () => {
    expect(base.phone).toBe('829-555-8901');
    expect(base.monthly_income).toBe('65,000.00');
    expect(changedFields(base, { ...base })).toEqual([]);
  });

  it('el mismo número escrito de otra forma no es un cambio', () => {
    expect(changedFields(base, { ...base, phone: '(829) 555 8901', monthly_income: '65000' })).toEqual([]);
  });

  it('PATCH sólo con lo cambiado: teléfono en E.164 e ingreso como número', () => {
    expect(buildPatch(base, { ...base, phone: '809-111-2222', monthly_income: '68,000.50' })).toEqual({
      phone: '+18091112222',
      monthly_income: 68000.5,
    });
  });

  it('un dato borrado viaja como null si la API lo admite y como "" si no', () => {
    expect(buildPatch(base, { ...base, occupation: '', alternate_phone: '', monthly_income: '', nickname: '  ' })).toEqual({
      occupation: null,
      alternate_phone: null,
      monthly_income: null,
      nickname: '',
    });
  });

  it('nunca envía la cédula', () => {
    expect(buildPatch(base, { ...base, nickname: 'Doña Ana' })).not.toHaveProperty('id_number');
  });

  it('compara con el padrón sin acentos ni mayúsculas', () => {
    const rows = compareWithPadron(base, { found: true, cedula: '00156789014', nombres: 'ANA', apellido1: 'RAMIREZ', sexo: 'M' });
    expect(rows.map((r) => [r.label, r.matches])).toEqual([
      ['Nombres', true],
      ['Apellidos', true],
      ['Sexo', false],
    ]);
    expect(rows[2].apply).toEqual({ gender: 'M' });
  });
});
