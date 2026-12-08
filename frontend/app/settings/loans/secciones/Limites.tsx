import { simboloMoneda } from '@/lib/utils/currency';
import type { CampoTexto, SeccionProps } from '../useBorradorPolitica';
import { CampoNumero, Fila, Seccion, Unidad, ayudaDe, montoAntes, tasaAntes } from './campos';

const SIN_TOPE = 'sin tope';
/** Los únicos topes que el backend acepta vacíos (`null`); los demás piden un número. */
const ADMITE_VACIO = new Set<CampoTexto>(['max_loan_amount', 'min_interest_rate', 'max_interest_rate']);

type Par = { min: CampoTexto; max: CampoTexto };

export function Limites({ borrador, set, antes, soloLectura, errores, moneda, seg }: SeccionProps) {
  const simbolo = simboloMoneda(moneda);

  /** «Antes: 2.0 a 5.0» si cambió alguno de los dos topes (el que no cambió va con su valor de hoy). */
  const antesPar = ({ min, max }: Par, fmt: (v: string) => string = (v) => v): string | null => {
    const aMin = antes(min);
    const aMax = antes(max);
    if (aMin == null && aMax == null) return null;
    const txt = (a: string | null, k: CampoTexto) => {
      const v = a ?? (borrador[k] || SIN_TOPE);
      return Number.isNaN(Number(v)) ? v : fmt(v);
    };
    return `${txt(aMin, min)} a ${txt(aMax, max)}`;
  };

  const campo = (k: CampoTexto, etiqueta: string, a11y: { 'aria-describedby'?: string }, opts: { decimales?: number; monto?: boolean } = {}) => (
    <CampoNumero
      id={k}
      aria-label={etiqueta}
      valor={borrador[k]}
      decimales={opts.decimales}
      monto={opts.monto}
      placeholder={ADMITE_VACIO.has(k) ? SIN_TOPE : undefined}
      disabled={soloLectura}
      invalido={!!errores[k]}
      onCambio={(v) => set(k, v)}
      {...a11y}
    />
  );

  const monto: Par = { min: 'min_loan_amount', max: 'max_loan_amount' };
  const plazo: Par = { min: 'min_loan_term_months', max: 'max_loan_term_months' };
  const tasa: Par = { min: 'min_interest_rate', max: 'max_interest_rate' };
  const antesMonto = antesPar(monto, (v) => montoAntes(v, simbolo));
  const antesPlazo = antesPar(plazo, (v) => `${v} meses`);
  const antesTasaPar = antesPar(tasa, tasaAntes);
  const antesTasa = antesTasaPar == null ? null : `${antesTasaPar}%`;
  const antesActivos = antes('max_active_loans_per_customer');

  return (
    <Seccion id="sl-lim" n="02" titulo="Límites" desc="Monto máximo y tasas: vacío = sin tope." herramienta={seg}>
      <Fila
        id="f-monto"
        etiqueta="Monto"
        ayuda={ayudaDe(antesMonto)}
        cambiada={antesMonto != null}
        errores={[errores.min_loan_amount, errores.max_loan_amount]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <Unidad>{simbolo}</Unidad>
            {campo('min_loan_amount', 'Monto mínimo', a11y, { monto: true })}
            <Unidad>a</Unidad>
            {campo('max_loan_amount', 'Monto máximo', a11y, { monto: true })}
          </span>
        )}
      </Fila>
      <Fila
        id="f-plazos"
        etiqueta="Plazo"
        ayuda={ayudaDe(antesPlazo)}
        cambiada={antesPlazo != null}
        errores={[errores.min_loan_term_months, errores.max_loan_term_months]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            {campo('min_loan_term_months', 'Plazo mínimo', a11y, { decimales: 0 })}
            <Unidad>a</Unidad>
            {campo('max_loan_term_months', 'Plazo máximo', a11y, { decimales: 0 })}
            <Unidad>meses</Unidad>
          </span>
        )}
      </Fila>
      <Fila
        id="f-tasas"
        etiqueta="Tasa"
        ayuda={ayudaDe(antesTasa, 'Los oficiales no pueden salirse de este rango.')}
        cambiada={antesTasa != null}
        errores={[errores.min_interest_rate, errores.max_interest_rate]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            {campo('min_interest_rate', 'Tasa mínima', a11y)}
            <Unidad>a</Unidad>
            {campo('max_interest_rate', 'Tasa máxima', a11y)}
            <Unidad>% mensual</Unidad>
          </span>
        )}
      </Fila>
      <Fila
        id="f-activos"
        etiqueta="Préstamos activos por cliente"
        htmlFor="max_active_loans_per_customer"
        ayuda={ayudaDe(antesActivos)}
        cambiada={antesActivos != null}
        errores={[errores.max_active_loans_per_customer]}
      >
        {(a11y) => (
          <CampoNumero
            id="max_active_loans_per_customer"
            valor={borrador.max_active_loans_per_customer}
            decimales={0}
            disabled={soloLectura}
            invalido={!!errores.max_active_loans_per_customer}
            onCambio={(v) => set('max_active_loans_per_customer', v)}
            {...a11y}
          />
        )}
      </Fila>
    </Seccion>
  );
}
