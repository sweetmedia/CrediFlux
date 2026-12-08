import { useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, CalendarClock, ListOrdered } from 'lucide-react';
import { simboloMoneda } from '@/lib/utils/currency';
import { METODOS_PAGO, ordenDe, SIN_METODOS_ERROR, type CampoPolitica, type CampoTexto, type Concepto, type SeccionProps } from '../useBorradorPolitica';
import { Casilla, Fila, Seccion } from './campos';

type CampoBool = Exclude<CampoPolitica, CampoTexto>;

const METODOS: Record<(typeof METODOS_PAGO)[number], string> = {
  enable_cash_payments: 'Efectivo',
  enable_bank_transfer_payments: 'Transferencia',
  enable_check_payments: 'Cheque',
  enable_mobile_payments: 'Pago móvil',
  enable_card_payments: 'Tarjeta',
};

const CONCEPTO_ETIQUETA: Record<Concepto, string> = { late_fee: 'Mora', interest: 'Interés', principal: 'Capital' };
const CONCEPTO_A: Record<Concepto, string> = { late_fee: 'a la mora', interest: 'al interés', principal: 'al capital' };
const CONCEPTO_A_SU: Record<Concepto, string> = { late_fee: 'a su mora', interest: 'a su interés', principal: 'a su capital' };
const CONCEPTO_TODO: Record<Concepto, string> = { late_fee: 'toda la mora', interest: 'todo el interés', principal: 'todo el capital' };

function ejemploReparto(orden: Concepto[], modo: string | undefined, simbolo: string): string {
  const [a, b, c] = orden;
  const inicio = `Un pago de ${simbolo} 1,000 con mora pendiente va primero`;
  if (modo === 'por_concepto') {
    return `${inicio} ${CONCEPTO_A[a]} de las cuotas vencidas y la siguiente, luego ${CONCEPTO_A_SU[b]} y luego ${CONCEPTO_A_SU[c]}, de la más vieja a la más nueva.`;
  }
  return `${inicio} ${CONCEPTO_A[a]}, luego ${CONCEPTO_A[b]} y luego ${CONCEPTO_A[c]} de la cuota más vieja.`;
}

export function Pagos({ borrador, set, antes, soloLectura, errores, moneda }: SeccionProps) {
  const simbolo = simboloMoneda(moneda);
  const sinMetodos = !METODOS_PAGO.some((k: CampoBool) => borrador[k]);
  const errorMetodos = soloLectura ? undefined : sinMetodos ? SIN_METODOS_ERROR : errores.metodos_pago;

  const ordenPagos = ordenDe(borrador.payment_concept_order);
  const modoPagos = borrador.payment_allocation_mode;
  const sobrantePagos = borrador.payment_excess_mode;

  // Tras mover, el foco sigue al concepto: si el botón pulsado quedó desactivado (primero/último), pasa al otro
  const focoMover = useRef<{ concepto: Concepto; dir: 'subir' | 'bajar' } | null>(null);
  const moverConcepto = (indice: number, delta: -1 | 1) => {
    const nuevo = [...ordenPagos];
    const concepto = nuevo[indice];
    [nuevo[indice], nuevo[indice + delta]] = [nuevo[indice + delta], nuevo[indice]];
    const destino = indice + delta;
    const dir = delta === -1 ? 'subir' : 'bajar';
    const quedaDesactivado = delta === -1 ? destino === 0 : destino === nuevo.length - 1;
    focoMover.current = { concepto, dir: quedaDesactivado ? (dir === 'subir' ? 'bajar' : 'subir') : dir };
    set('payment_concept_order', nuevo.join(','));
  };
  const ordenClave = ordenPagos.join(',');
  useEffect(() => {
    const foco = focoMover.current;
    if (!foco) return;
    focoMover.current = null;
    document.querySelector<HTMLButtonElement>(`[data-mover="${foco.concepto}-${foco.dir}"]`)?.focus();
  }, [ordenClave]);

  const errorSaldar = errores.early_payoff_min_installments;

  return (
    <Seccion id="sl-pag" n="06" titulo="Pagos" desc="Cómo se cobra, qué pasa al saldar antes y en qué orden se aplica cada pago.">
      <Fila id="f-metodos" etiqueta="Métodos aceptados" cambiada={METODOS_PAGO.some((k) => antes(k) != null)} errores={[errorMetodos]}>
        {(a11y) => (
          <span role="group" aria-labelledby="f-metodos-l" aria-describedby={a11y['aria-describedby']} className="flex flex-wrap gap-x-5 gap-y-2 text-[13px]">
            {METODOS_PAGO.map((k) => (
              <Casilla key={k} id={k} etiqueta={METODOS[k]} valor={borrador[k]} disabled={soloLectura} onCambio={(v) => set(k, v)} />
            ))}
          </span>
        )}
      </Fila>
      <Fila id="f-revertir" etiqueta="Revertir un pago" ayuda="Siempre con el código del dueño o de un administrador.">
        {() => <span className="cf-hint" style={{ marginTop: 0 }}>Fijo</span>}
      </Fila>

      <div className="mt-6 space-y-6">
        {/* Saldo anticipado (DS nuevo: cf-root aporta los tokens claro/oscuro) */}
        <section className="cf-root cf-card cf-reparto" aria-labelledby="saldo-anticipado-titulo">
          <div className="cf-reparto__head">
            <CalendarClock className="h-5 w-5" aria-hidden="true" />
            <div>
              <h2 id="saldo-anticipado-titulo" className="cf-sec__title">
                Saldo anticipado
              </h2>
              <p className="cf-sec__desc">Qué se cobra cuando el cliente salda el préstamo antes del plazo.</p>
            </div>
          </div>
          <div className="cf-stack">
            <div className="cf-field">
              <label className="cf-label" htmlFor="early_payoff_min_installments">
                Cuotas mínimas al saldar antes del plazo
              </label>
              <input
                id="early_payoff_min_installments"
                type="number"
                inputMode="numeric"
                className="cf-input cf-input--mono cf-reparto__num"
                aria-describedby="early_payoff_min_installments-ayuda"
                aria-invalid={errorSaldar ? 'true' : undefined}
                aria-errormessage={errorSaldar ? 'early_payoff_min_installments-error' : undefined}
                value={borrador.early_payoff_min_installments}
                onChange={(e) => set('early_payoff_min_installments', e.target.value)}
              />
              <p id="early_payoff_min_installments-ayuda" className="cf-hint">
                Al saldar antes del plazo, las primeras N cuotas pendientes se cobran completas, con su interés (0 = sólo el
                capital de las restantes). Va en los contratos que se generen desde ahora con la cláusula de saldo anticipado;
                cada préstamo cobra lo que dice su contrato, aunque cambies este número después.
              </p>
              {errorSaldar ? (
                <p id="early_payoff_min_installments-error" className="cf-error" role="alert">
                  {errorSaldar}
                </p>
              ) : null}
            </div>
          </div>
        </section>

        {/* Cómo se aplican los pagos (sección en el DS nuevo: cf-root aporta los tokens claro/oscuro) */}
        <section className="cf-root cf-card cf-reparto" aria-labelledby="reparto-titulo">
          <div className="cf-reparto__head">
            <ListOrdered className="h-5 w-5" aria-hidden="true" />
            <div>
              <h2 id="reparto-titulo" className="cf-sec__title">
                Cómo se aplican los pagos
              </h2>
              <p className="cf-sec__desc">
                Define a qué se destina cada pago: el orden de los conceptos, cómo recorrer las cuotas y qué hacer con lo que sobre.
              </p>
            </div>
          </div>

          <div className="cf-stack">
            <div>
              <span className="cf-label">Orden de los conceptos</span>
              <ol className="cf-reparto__list">
                {ordenPagos.map((concepto, i) => (
                  <li key={concepto} className="cf-reparto__item">
                    <span className="cf-reparto__n">{i + 1}.</span>
                    <span data-testid="concepto-orden" className="cf-reparto__name">
                      {CONCEPTO_ETIQUETA[concepto]}
                    </span>
                    <button
                      type="button"
                      className="cf-btn cf-btn--secondary cf-btn--icon"
                      aria-label={`Subir ${CONCEPTO_ETIQUETA[concepto]}`}
                      data-mover={`${concepto}-subir`}
                      disabled={i === 0}
                      onClick={() => moverConcepto(i, -1)}
                    >
                      <ArrowUp className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="cf-btn cf-btn--secondary cf-btn--icon"
                      aria-label={`Bajar ${CONCEPTO_ETIQUETA[concepto]}`}
                      data-mover={`${concepto}-bajar`}
                      disabled={i === ordenPagos.length - 1}
                      onClick={() => moverConcepto(i, 1)}
                    >
                      <ArrowDown className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ol>
            </div>

            <fieldset className="cf-reparto__group">
              <legend className="cf-label">Cómo recorrer las cuotas</legend>
              <label className="cf-reparto__opt">
                <input
                  type="radio"
                  name="payment_allocation_mode"
                  checked={modoPagos === 'por_cuota'}
                  onChange={() => set('payment_allocation_mode', 'por_cuota')}
                />
                <span>Cuota por cuota</span>
              </label>
              <label className="cf-reparto__opt">
                <input
                  type="radio"
                  name="payment_allocation_mode"
                  checked={modoPagos === 'por_concepto'}
                  onChange={() => set('payment_allocation_mode', 'por_concepto')}
                />
                <span>
                  Por concepto: primero {CONCEPTO_TODO[ordenPagos[0]]}, luego {CONCEPTO_TODO[ordenPagos[1]]} y luego{' '}
                  {CONCEPTO_TODO[ordenPagos[2]]}
                </span>
              </label>
            </fieldset>

            <fieldset className="cf-reparto__group">
              <legend className="cf-label">Si el pago sobra</legend>
              <label className="cf-reparto__opt">
                <input
                  type="radio"
                  name="payment_excess_mode"
                  checked={sobrantePagos === 'abono_ultimas'}
                  onChange={() => set('payment_excess_mode', 'abono_ultimas')}
                />
                <span>Abono a capital: reduce las últimas cuotas</span>
              </label>
              <label className="cf-reparto__opt">
                <input
                  type="radio"
                  name="payment_excess_mode"
                  checked={sobrantePagos === 'adelantar_cuotas'}
                  onChange={() => set('payment_excess_mode', 'adelantar_cuotas')}
                />
                <span>Adelantar las cuotas siguientes</span>
              </label>
            </fieldset>

            <div className="cf-reparto__note">
              <p data-testid="ejemplo-reparto" aria-live="polite">
                {ejemploReparto(ordenPagos, modoPagos, simbolo)}
              </p>
              <p className="cf-hint">El cambio aplica a los pagos que se registren desde ahora; los ya registrados conservan su reparto.</p>
            </div>
          </div>
        </section>
      </div>
    </Seccion>
  );
}
