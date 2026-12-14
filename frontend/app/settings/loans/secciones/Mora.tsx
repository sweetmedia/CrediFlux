import { simboloMoneda } from '@/lib/utils/currency';
import { FRECUENCIAS_MORA, TIPOS_MORA, type SeccionProps } from '../useBorradorPolitica';
import { CampoNumero, Fila, Seccion, Selector, Unidad, ayudaDe, montoAntes, tasaAntes } from './campos';

export function Mora({ borrador, set, antes, soloLectura, errores, moneda, seg }: SeccionProps) {
  const tipo = borrador.late_fee_type;
  const fijo = tipo === 'fixed';
  const campoMonto = fijo ? 'late_fee_fixed_amount' : 'late_fee_percentage';
  const antesMonto = antes(campoMonto);
  const simbolo = simboloMoneda(moneda);

  return (
    <Seccion id="sl-mora" n="03" titulo="Mora" desc="Se cobra primero, antes que el interés y el capital de cada cuota." herramienta={fijo ? seg : null}>
      <Fila
        id="f-mora-tipo"
        etiqueta="Tipo de cargo"
        htmlFor="late_fee_type"
        ayuda={ayudaDe(antes('late_fee_type'))}
        cambiada={antes('late_fee_type') != null}
        errores={[errores.late_fee_type]}
      >
        {(a11y) => (
          <Selector id="late_fee_type" valor={tipo} opciones={TIPOS_MORA} disabled={soloLectura} onCambio={(v) => set('late_fee_type', v)} {...a11y} />
        )}
      </Fila>

      {tipo !== 'none' ? (
        <>
          <Fila
            id="f-mora-monto"
            etiqueta="Monto"
            htmlFor={campoMonto}
            ayuda={ayudaDe(antesMonto != null && fijo ? montoAntes(antesMonto, simbolo) : antesMonto != null ? `${tasaAntes(antesMonto)}%` : null)}
            cambiada={antesMonto != null}
            errores={[errores[campoMonto]]}
          >
            {(a11y) => (
              <span className="cf-set-row__grupo">
                {fijo ? <Unidad>{simbolo}</Unidad> : null}
                <CampoNumero
                  key={campoMonto}
                  id={campoMonto}
                  valor={borrador[campoMonto]}
                  monto={fijo}
                  disabled={soloLectura}
                  invalido={!!errores[campoMonto]}
                  onCambio={(v) => set(campoMonto, v)}
                  {...a11y}
                />
                {fijo ? null : <Unidad>%</Unidad>}
              </span>
            )}
          </Fila>
          <Fila
            id="f-mora-gracia"
            etiqueta="Días de gracia"
            htmlFor="grace_period_days"
            ayuda={ayudaDe(antes('grace_period_days'), 'La mora empieza el día siguiente.')}
            cambiada={antes('grace_period_days') != null}
            errores={[errores.grace_period_days]}
          >
            {(a11y) => (
              <span className="cf-set-row__grupo">
                <CampoNumero
                  id="grace_period_days"
                  valor={borrador.grace_period_days}
                  decimales={0}
                  disabled={soloLectura}
                  invalido={!!errores.grace_period_days}
                  onCambio={(v) => set('grace_period_days', v)}
                  {...a11y}
                />
                <Unidad>días</Unidad>
              </span>
            )}
          </Fila>
          <Fila
            id="f-mora-frecuencia"
            etiqueta="Se aplica"
            htmlFor="late_fee_frequency"
            ayuda={ayudaDe(antes('late_fee_frequency'))}
            cambiada={antes('late_fee_frequency') != null}
            errores={[errores.late_fee_frequency]}
          >
            {(a11y) => (
              <Selector
                id="late_fee_frequency"
                valor={borrador.late_fee_frequency}
                opciones={FRECUENCIAS_MORA}
                disabled={soloLectura}
                onCambio={(v) => set('late_fee_frequency', v)}
                {...a11y}
              />
            )}
          </Fila>
        </>
      ) : null}
    </Seccion>
  );
}
