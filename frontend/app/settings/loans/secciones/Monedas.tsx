import { MONEDAS, type SeccionProps } from '../useBorradorPolitica';
import { Casilla, Fila, Interruptor, Selector, ayudaDe } from './campos';

/**
 * Filas de moneda de «01 Valores por defecto»: la moneda por defecto y las demás
 * en que se presta. Cambiar la de por defecto pasa por `onMonedaDefecto` (pide confirmación).
 */
export function Monedas({
  borrador,
  set,
  antes,
  soloLectura,
  errores,
  onMonedaDefecto,
}: Pick<SeccionProps, 'borrador' | 'set' | 'antes' | 'soloLectura' | 'errores'> & { onMonedaDefecto: (moneda: string) => void }) {
  const defecto = borrador.default_currency;
  const otras = Object.keys(MONEDAS).filter((c) => c !== defecto);
  const marcadas = borrador.supported_currencies;
  const alternar = (c: string, si: boolean) =>
    set('supported_currencies', si ? [...marcadas.filter((x) => x !== c), c] : marcadas.filter((x) => x !== c));
  const antesOtras = antes('allow_multiple_currencies') ?? antes('supported_currencies');

  return (
    <>
      <Fila
        id="f-moneda"
        etiqueta="Moneda por defecto"
        htmlFor="default_currency"
        ayuda={ayudaDe(antes('default_currency'))}
        cambiada={antes('default_currency') != null}
        errores={[errores.default_currency]}
      >
        {(a11y) => (
          <Selector id="default_currency" valor={defecto} opciones={MONEDAS} disabled={soloLectura} onCambio={onMonedaDefecto} {...a11y} />
        )}
      </Fila>
      <Fila
        id="f-otras-monedas"
        etiqueta="Permitir préstamos en otras monedas"
        htmlFor="allow_multiple_currencies"
        ayuda={ayudaDe(antesOtras, 'Cada moneda tiene sus propios montos en Límites, Mora, Requisitos y Aprobación.')}
        cambiada={antesOtras != null}
        errores={[errores.allow_multiple_currencies, errores.supported_currencies]}
      >
        {(a11y) => (
          <span className="flex flex-col gap-3">
            <Interruptor
              id="allow_multiple_currencies"
              etiqueta="Permitir préstamos en otras monedas"
              valor={borrador.allow_multiple_currencies}
              disabled={soloLectura}
              onCambio={(v) => set('allow_multiple_currencies', v)}
              {...a11y}
            />
            {borrador.allow_multiple_currencies ? (
              <span role="group" aria-label="Otras monedas" className="flex flex-col gap-2 text-[13px]">
                {otras.map((c) => (
                  <Casilla
                    key={c}
                    id={`moneda-${c}`}
                    etiqueta={MONEDAS[c]}
                    valor={marcadas.includes(c)}
                    disabled={soloLectura}
                    onCambio={(v) => alternar(c, v)}
                  />
                ))}
              </span>
            ) : null}
          </span>
        )}
      </Fila>
    </>
  );
}
