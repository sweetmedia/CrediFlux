import { simboloMoneda } from '@/lib/utils/currency';
import type { SeccionProps } from '../useBorradorPolitica';
import { CampoNumero, Fila, Interruptor, Seccion, Unidad, ayudaDe, montoAntes, montoCorto } from './campos';

export function Aprobacion({ borrador, set, antes, soloLectura, errores, moneda, seg }: SeccionProps) {
  const simbolo = simboloMoneda(moneda);
  const auto = borrador.enable_auto_approval;
  const monto = borrador.auto_approval_max_amount.trim();
  const score = borrador.credit_score_for_auto_approval.trim();

  const textoVivo = !auto
    ? 'Todo préstamo pasa por aprobación.'
    : `${monto ? `Hasta ${simbolo} ${montoCorto(monto)}` : 'Sin monto máximo definido'}${score ? ` con score de ${score} o más.` : ', sin score mínimo.'}`;
  const antesVerif = antes('enhanced_verification_amount');

  return (
    <Seccion id="sl-apr" n="05" titulo="Aprobación y desembolso" desc="Qué se aprueba solo y qué pasa antes de entregar el dinero." herramienta={seg}>
      <Fila
        id="f-auto"
        etiqueta="Aprobación automática"
        htmlFor="enable_auto_approval"
        ayuda={ayudaDe(antes('enable_auto_approval'), textoVivo)}
        cambiada={antes('enable_auto_approval') != null}
      >
        {() => (
          <Interruptor
            id="enable_auto_approval"
            etiqueta="Aprobación automática"
            valor={auto}
            disabled={soloLectura}
            onCambio={(v) => set('enable_auto_approval', v)}
          />
        )}
      </Fila>
      {auto ? (
        <>
          <Fila
            id="f-auto-monto"
            etiqueta="Monto máximo"
            htmlFor="auto_approval_max_amount"
            ayuda={ayudaDe(antes('auto_approval_max_amount') != null ? montoAntes(antes('auto_approval_max_amount')!, simbolo) : null)}
            cambiada={antes('auto_approval_max_amount') != null}
            errores={[errores.auto_approval_max_amount]}
          >
            {(a11y) => (
              <span className="cf-set-row__grupo">
                <Unidad>{simbolo}</Unidad>
                <CampoNumero
                  id="auto_approval_max_amount"
                  aria-label="Monto máximo de auto-aprobación"
                  valor={borrador.auto_approval_max_amount}
                  monto
                  disabled={soloLectura}
                  invalido={!!errores.auto_approval_max_amount}
                  onCambio={(v) => set('auto_approval_max_amount', v)}
                  {...a11y}
                />
              </span>
            )}
          </Fila>
          <Fila
            id="f-auto-score"
            etiqueta="Score mínimo"
            htmlFor="credit_score_for_auto_approval"
            ayuda={ayudaDe(antes('credit_score_for_auto_approval'))}
            cambiada={antes('credit_score_for_auto_approval') != null}
            errores={[errores.credit_score_for_auto_approval]}
          >
            {(a11y) => (
              <CampoNumero
                id="credit_score_for_auto_approval"
                aria-label="Score para auto-aprobación"
                valor={borrador.credit_score_for_auto_approval}
                decimales={0}
                disabled={soloLectura}
                invalido={!!errores.credit_score_for_auto_approval}
                onCambio={(v) => set('credit_score_for_auto_approval', v)}
                {...a11y}
              />
            )}
          </Fila>
        </>
      ) : null}
      <Fila
        id="f-verif"
        etiqueta="Verificación adicional desde"
        htmlFor="enhanced_verification_amount"
        ayuda={ayudaDe(antesVerif != null ? (antesVerif === 'vacío' ? antesVerif : montoAntes(antesVerif, simbolo)) : null)}
        cambiada={antesVerif != null}
        errores={[errores.enhanced_verification_amount]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <Unidad>{simbolo}</Unidad>
            <CampoNumero
              id="enhanced_verification_amount"
              valor={borrador.enhanced_verification_amount}
              monto
              disabled={soloLectura}
              invalido={!!errores.enhanced_verification_amount}
              onCambio={(v) => set('enhanced_verification_amount', v)}
              {...a11y}
            />
          </span>
        )}
      </Fila>
      <Fila
        id="f-desembolso"
        etiqueta="El desembolso necesita aprobación aparte"
        htmlFor="require_disbursement_approval"
        ayuda={ayudaDe(antes('require_disbursement_approval'))}
        cambiada={antes('require_disbursement_approval') != null}
      >
        {() => (
          <Interruptor
            id="require_disbursement_approval"
            etiqueta="El desembolso necesita aprobación aparte"
            valor={borrador.require_disbursement_approval}
            disabled={soloLectura}
            onCambio={(v) => set('require_disbursement_approval', v)}
          />
        )}
      </Fila>
      <Fila
        id="f-parcial"
        etiqueta="Permitir desembolso parcial"
        htmlFor="allow_partial_disbursement"
        ayuda={ayudaDe(antes('allow_partial_disbursement'))}
        cambiada={antes('allow_partial_disbursement') != null}
      >
        {() => (
          <Interruptor
            id="allow_partial_disbursement"
            etiqueta="Permitir desembolso parcial"
            valor={borrador.allow_partial_disbursement}
            disabled={soloLectura}
            onCambio={(v) => set('allow_partial_disbursement', v)}
          />
        )}
      </Fila>
    </Seccion>
  );
}
