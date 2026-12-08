import type { CampoPolitica, CampoTexto, SeccionProps } from '../useBorradorPolitica';
import { Casilla, CampoNumero, Fila, Seccion, Unidad, ayudaDe } from './campos';

type CampoBool = Exclude<CampoPolitica, CampoTexto>;

const CANALES: [CampoBool, string][] = [
  ['enable_whatsapp_reminders', 'WhatsApp'],
  ['enable_sms_reminders', 'SMS'],
  ['enable_email_reminders', 'Correo'],
];

export function Recordatorios({ borrador, set, antes, soloLectura, errores }: SeccionProps) {
  return (
    <Seccion id="sl-rec" n="07" titulo="Recordatorios" desc="Avisos al cliente antes de que venza su cuota." ultima>
      <Fila id="f-canales" etiqueta="Canales" cambiada={CANALES.some(([k]) => antes(k) != null)}>
        {() => (
          <span role="group" aria-labelledby="f-canales-l" className="flex flex-wrap gap-x-5 gap-y-2 text-[13px]">
            {CANALES.map(([k, etiqueta]) => (
              <Casilla key={k} id={k} etiqueta={etiqueta} valor={borrador[k]} disabled={soloLectura} onCambio={(v) => set(k, v)} />
            ))}
          </span>
        )}
      </Fila>
      <Fila
        id="f-dias-antes"
        etiqueta="Días antes del vencimiento"
        htmlFor="reminder_days_before"
        ayuda={ayudaDe(antes('reminder_days_before'))}
        cambiada={antes('reminder_days_before') != null}
        errores={[errores.reminder_days_before]}
      >
        {(a11y) => (
          <span className="cf-set-row__grupo">
            <CampoNumero
              id="reminder_days_before"
              valor={borrador.reminder_days_before}
              decimales={0}
              disabled={soloLectura}
              invalido={!!errores.reminder_days_before}
              onCambio={(v) => set('reminder_days_before', v)}
              {...a11y}
            />
            <Unidad>días</Unidad>
          </span>
        )}
      </Fila>
    </Seccion>
  );
}
