import { FRECUENCIAS, TIPOS_PRESTAMO, type SeccionProps } from '../useBorradorPolitica';
import { CampoNumero, Fila, Seccion, Selector, Unidad, ayudaDe } from './campos';
import { Monedas } from './Monedas';

export function ValoresPorDefecto({
  borrador,
  set,
  antes,
  soloLectura,
  errores,
  onMonedaDefecto,
}: SeccionProps & { onMonedaDefecto: (moneda: string) => void }) {
  return (
    <Seccion id="sl-def" n="01" titulo="Valores por defecto" desc="Lo que trae un préstamo nuevo antes de que el oficial lo cambie.">
      <Fila
        id="f-tipo"
        etiqueta="Tipo de préstamo"
        htmlFor="default_loan_type"
        ayuda={ayudaDe(antes('default_loan_type'))}
        cambiada={antes('default_loan_type') != null}
        errores={[errores.default_loan_type]}
      >
        {(a11y) => (
          <Selector
            id="default_loan_type"
            valor={borrador.default_loan_type}
            opciones={TIPOS_PRESTAMO}
            disabled={soloLectura}
            onCambio={(v) => set('default_loan_type', v)}
            {...a11y}
          />
        )}
      </Fila>
      <Fila
        id="f-frecuencia"
        etiqueta="Frecuencia de pago"
        htmlFor="default_payment_frequency"
        ayuda={ayudaDe(antes('default_payment_frequency'))}
        cambiada={antes('default_payment_frequency') != null}
        errores={[errores.default_payment_frequency]}
      >
        {(a11y) => (
          <Selector
            id="default_payment_frequency"
            valor={borrador.default_payment_frequency}
            opciones={FRECUENCIAS}
            disabled={soloLectura}
            onCambio={(v) => set('default_payment_frequency', v)}
            {...a11y}
          />
        )}
      </Fila>
      <Fila
        id="f-plazo"
        etiqueta="Plazo"
        htmlFor="default_loan_term_months"
        ayuda={ayudaDe(antes('default_loan_term_months'))}
        cambiada={antes('default_loan_term_months') != null}
        errores={[errores.default_loan_term_months]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <CampoNumero
              id="default_loan_term_months"
              valor={borrador.default_loan_term_months}
              decimales={0}
              disabled={soloLectura}
              invalido={!!errores.default_loan_term_months}
              onCambio={(v) => set('default_loan_term_months', v)}
              {...a11y}
            />
            <Unidad>meses</Unidad>
          </span>
        )}
      </Fila>
      <Fila
        id="f-tasa"
        etiqueta="Tasa de interés"
        htmlFor="default_interest_rate"
        ayuda={ayudaDe(antes('default_interest_rate'))}
        cambiada={antes('default_interest_rate') != null}
        errores={[errores.default_interest_rate]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <CampoNumero
              id="default_interest_rate"
              valor={borrador.default_interest_rate}
              disabled={soloLectura}
              invalido={!!errores.default_interest_rate}
              onCambio={(v) => set('default_interest_rate', v)}
              {...a11y}
            />
            <Unidad>% mensual</Unidad>
          </span>
        )}
      </Fila>
      <Fila
        id="f-gracia-primer-pago"
        etiqueta="Gracia antes del primer pago"
        htmlFor="default_grace_period_days"
        ayuda={ayudaDe(antes('default_grace_period_days'), 'Días que se suman a la fecha del primer pago. No es la gracia de la mora.')}
        cambiada={antes('default_grace_period_days') != null}
        errores={[errores.default_grace_period_days]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <CampoNumero
              id="default_grace_period_days"
              valor={borrador.default_grace_period_days}
              decimales={0}
              disabled={soloLectura}
              invalido={!!errores.default_grace_period_days}
              onCambio={(v) => set('default_grace_period_days', v)}
              {...a11y}
            />
            <Unidad>días</Unidad>
          </span>
        )}
      </Fila>
      <Monedas borrador={borrador} set={set} antes={antes} soloLectura={soloLectura} errores={errores} onMonedaDefecto={onMonedaDefecto} />
    </Seccion>
  );
}
