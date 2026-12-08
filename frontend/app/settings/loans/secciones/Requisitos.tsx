import { simboloMoneda } from '@/lib/utils/currency';
import type { CampoPolitica, CampoTexto, SeccionProps } from '../useBorradorPolitica';
import { Casilla, CampoNumero, Fila, Interruptor, Seccion, Unidad, ayudaDe, montoAntes } from './campos';

type CampoBool = Exclude<CampoPolitica, CampoTexto>;

const SIEMPRE = 'Vacío: siempre.';

const DOCUMENTOS: [CampoBool, string][] = [
  ['require_proof_of_income', 'Comprobante de ingresos'],
  ['require_proof_of_address', 'Comprobante de dirección'],
  ['require_bank_statement', 'Estado de cuenta bancario'],
  ['require_employment_letter', 'Carta de trabajo'],
];

export function Requisitos({ borrador, set, antes, soloLectura, errores, moneda }: SeccionProps) {
  const simbolo = simboloMoneda(moneda);

  /** Fila «bandera + umbral en dinero»: umbral vacío con la bandera activa = siempre. */
  const umbral = (id: string, etiqueta: string, bandera: CampoBool, banderaEtiqueta: string, campo: CampoTexto) => {
    const aBandera = antes(bandera);
    const aMonto = antes(campo);
    const previo = aMonto != null ? `Antes: ${aMonto === 'vacío' ? 'siempre' : montoAntes(aMonto, simbolo)}` : aBandera != null ? `Antes: ${aBandera}` : null;
    return (
      <Fila id={id} etiqueta={etiqueta} ayuda={ayudaDe(previo, SIEMPRE)} cambiada={aBandera != null || aMonto != null} errores={[errores[campo]]}>
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <Interruptor id={bandera} etiqueta={banderaEtiqueta} valor={borrador[bandera]} disabled={soloLectura} onCambio={(v) => set(bandera, v)} />
            <Unidad>{simbolo}</Unidad>
            <CampoNumero
              id={campo}
              aria-label={etiqueta}
              valor={borrador[campo]}
              monto
              placeholder="siempre"
              disabled={soloLectura}
              invalido={!!errores[campo]}
              onCambio={(v) => set(campo, v)}
              {...a11y}
            />
          </span>
        )}
      </Fila>
    );
  };

  const documentosCambiados = DOCUMENTOS.some(([k]) => antes(k) != null);

  return (
    <Seccion id="sl-req" n="04" titulo="Requisitos" desc="Lo que hace falta para aprobar un préstamo.">
      {umbral('f-garante', 'Garante obligatorio desde', 'require_guarantor', 'Garante obligatorio', 'guarantor_required_above')}
      {umbral('f-garantia', 'Garantía obligatoria desde', 'require_collateral_default', 'Garantía obligatoria', 'collateral_required_above')}
      <Fila
        id="f-score"
        etiqueta="Score mínimo"
        ayuda={ayudaDe(antes('minimum_credit_score') ?? antes('require_credit_score'), 'Entre 300 y 850.')}
        cambiada={antes('require_credit_score') != null || antes('minimum_credit_score') != null}
        errores={[errores.minimum_credit_score]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <Interruptor
              id="require_credit_score"
              etiqueta="Score obligatorio"
              valor={borrador.require_credit_score}
              disabled={soloLectura}
              onCambio={(v) => set('require_credit_score', v)}
            />
            <CampoNumero
              id="minimum_credit_score"
              aria-label="Score mínimo"
              valor={borrador.minimum_credit_score}
              decimales={0}
              disabled={soloLectura}
              invalido={!!errores.minimum_credit_score}
              onCambio={(v) => set('minimum_credit_score', v)}
              {...a11y}
            />
          </span>
        )}
      </Fila>
      <Fila id="f-documentos" etiqueta="Documentos" ayuda="Cédula siempre. Los demás, según marques." cambiada={documentosCambiados}>
        {() => (
          <span role="group" aria-labelledby="f-documentos-l" className="flex flex-col gap-2 text-[13px]">
            {DOCUMENTOS.map(([k, etiqueta]) => (
              <Casilla key={k} id={k} etiqueta={etiqueta} valor={borrador[k]} disabled={soloLectura} onCambio={(v) => set(k, v)} />
            ))}
          </span>
        )}
      </Fila>
    </Seccion>
  );
}
