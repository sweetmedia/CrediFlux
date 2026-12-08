/**
 * Secciones 04–07 con el contenido de la página vieja, conectado al borrador
 * nuevo (antes usaba react-hook-form). Task 7 lo reemplaza por el diseño nuevo.
 */
import { useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, CalendarClock, CheckCircle2, CreditCard, DollarSign, FileText, ListOrdered, Settings, Shield } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ordenDe, type CampoPolitica, type CampoTexto, type Concepto, type SeccionProps } from '../useBorradorPolitica';
import { Seccion } from './campos';

type CampoBool = Exclude<CampoPolitica, CampoTexto>;

const CONCEPTO_ETIQUETA: Record<Concepto, string> = { late_fee: 'Mora', interest: 'Interés', principal: 'Capital' };
const CONCEPTO_A: Record<Concepto, string> = { late_fee: 'a la mora', interest: 'al interés', principal: 'al capital' };
const CONCEPTO_A_SU: Record<Concepto, string> = { late_fee: 'a su mora', interest: 'a su interés', principal: 'a su capital' };
const CONCEPTO_TODO: Record<Concepto, string> = { late_fee: 'toda la mora', interest: 'todo el interés', principal: 'todo el capital' };

function ejemploReparto(orden: Concepto[], modo: string | undefined): string {
  const [a, b, c] = orden;
  const inicio = 'Un pago de RD$ 1,000 con mora pendiente va primero';
  if (modo === 'por_concepto') {
    return `${inicio} ${CONCEPTO_A[a]} de las cuotas vencidas y la siguiente, luego ${CONCEPTO_A_SU[b]} y luego ${CONCEPTO_A_SU[c]}, de la más vieja a la más nueva.`;
  }
  return `${inicio} ${CONCEPTO_A[a]}, luego ${CONCEPTO_A[b]} y luego ${CONCEPTO_A[c]} de la cuota más vieja.`;
}

export function Viejo({ borrador, set, errores }: SeccionProps) {
  const interruptor = (k: CampoBool, etiqueta: string) => (
    <div className="flex items-center space-x-2">
      <Switch id={k} checked={borrador[k]} onCheckedChange={(v) => set(k, v)} />
      <Label htmlFor={k} className="cursor-pointer">
        {etiqueta}
      </Label>
    </div>
  );
  const numero = (k: CampoTexto, etiqueta: string) => (
    <div className="space-y-2">
      <Label htmlFor={k}>{etiqueta}</Label>
      <Input id={k} type="number" step="0.01" value={borrador[k]} onChange={(e) => set(k, e.target.value)} />
      {errores[k] ? <p className="cf-error">{errores[k]}</p> : null}
    </div>
  );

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
    <>
      <Seccion id="sl-req" n="04" titulo="Requisitos">
        <div className="space-y-6">
          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-[#163300]" />
                <CardTitle>Requisitos de Garante</CardTitle>
              </div>
              <CardDescription>Configura los requisitos de fiador/garante</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {interruptor('require_guarantor', 'Requerir garante por defecto')}
              {numero('guarantor_required_above', 'Requerir garante para préstamos mayores a')}
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-[#163300]" />
                <CardTitle>Requisitos de Colateral</CardTitle>
              </div>
              <CardDescription>Configura los requisitos de garantía/colateral</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {interruptor('require_collateral_default', 'Requerir colateral por defecto')}
              {numero('collateral_required_above', 'Requerir colateral para préstamos mayores a')}
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-[#163300]" />
                <CardTitle>Requisitos de Score Crediticio</CardTitle>
              </div>
              <CardDescription>Configura los requisitos de historial crediticio</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {interruptor('require_credit_score', 'Requerir score crediticio para aprobación')}
              {borrador.require_credit_score ? numero('minimum_credit_score', 'Score Crediticio Mínimo (300-850)') : null}
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <FileText className="h-5 w-5 text-[#163300]" />
                <CardTitle>Requisitos de Documentación</CardTitle>
              </div>
              <CardDescription>Cédula siempre. Los demás, según marques.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {interruptor('require_proof_of_income', 'Requerir comprobante de ingresos')}
              {interruptor('require_proof_of_address', 'Requerir comprobante de domicilio')}
              {interruptor('require_bank_statement', 'Requerir estado de cuenta bancario')}
              {interruptor('require_employment_letter', 'Requerir carta de empleo')}
            </CardContent>
          </Card>
        </div>
      </Seccion>

      <Seccion id="sl-apr" n="05" titulo="Aprobación y desembolso">
        <div className="space-y-6">
          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-[#163300]" />
                <CardTitle>Auto-Aprobación</CardTitle>
              </div>
              <CardDescription>Configura la aprobación automática de préstamos</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {interruptor('enable_auto_approval', 'Habilitar auto-aprobación de préstamos')}
              {borrador.enable_auto_approval ? (
                <div className="grid gap-4 pt-4 md:grid-cols-2">
                  {numero('auto_approval_max_amount', 'Monto Máximo para Auto-Aprobación')}
                  {numero('credit_score_for_auto_approval', 'Score Crediticio Mínimo (300-850)')}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-[#163300]" />
                <CardTitle>Verificación Adicional</CardTitle>
              </div>
              <CardDescription>Documentos adicionales requeridos para montos altos</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {numero('enhanced_verification_amount', 'Monto a partir del cual se requiere verificación adicional')}
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <DollarSign className="h-5 w-5 text-[#163300]" />
                <CardTitle>Configuración de Desembolso</CardTitle>
              </div>
              <CardDescription>Opciones para el desembolso de fondos</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {interruptor('require_disbursement_approval', 'Requiere aprobación adicional para desembolsar')}
              {interruptor('allow_partial_disbursement', 'Permitir desembolsos parciales')}
            </CardContent>
          </Card>
        </div>
      </Seccion>

      <Seccion id="sl-pag" n="06" titulo="Pagos">
        <div className="space-y-6">
          <Card className="rounded-3xl border-slate-200/80 shadow-none">
            <CardHeader>
              <div className="flex items-center gap-2">
                <CreditCard className="h-5 w-5 text-[#163300]" />
                <CardTitle>Métodos de Pago Aceptados</CardTitle>
              </div>
              <CardDescription>Selecciona los métodos de pago que acepta tu organización</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {interruptor('enable_cash_payments', 'Aceptar pagos en efectivo')}
              {interruptor('enable_check_payments', 'Aceptar pagos con cheque')}
              {interruptor('enable_bank_transfer_payments', 'Aceptar transferencias bancarias')}
              {interruptor('enable_card_payments', 'Aceptar pagos con tarjeta de crédito/débito')}
              {interruptor('enable_mobile_payments', 'Aceptar pagos móviles')}
            </CardContent>
          </Card>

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
                  {ejemploReparto(ordenPagos, modoPagos)}
                </p>
                <p className="cf-hint">El cambio aplica a los pagos que se registren desde ahora; los ya registrados conservan su reparto.</p>
              </div>
            </div>
          </section>
        </div>
      </Seccion>

      <Seccion id="sl-rec" n="07" titulo="Recordatorios" ultima>
        <Card className="rounded-3xl border-slate-200/80 shadow-none">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Settings className="h-5 w-5 text-[#163300]" />
              <CardTitle>Configuración de Notificaciones</CardTitle>
            </div>
            <CardDescription>Recordatorios y notificaciones a clientes</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {interruptor('enable_email_reminders', 'Enviar recordatorios por email')}
            {interruptor('enable_sms_reminders', 'Enviar recordatorios por SMS')}
            {interruptor('enable_whatsapp_reminders', 'Enviar recordatorios por WhatsApp')}
            {numero('reminder_days_before', 'Días antes del vencimiento para enviar recordatorio')}
          </CardContent>
        </Card>
      </Seccion>
    </>
  );
}
