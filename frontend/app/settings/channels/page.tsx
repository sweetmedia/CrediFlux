import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import Link from '@/lib/navigation/link';
import { Field } from '@/components/ui/field';
import { Seccion } from '../loans/secciones/campos';
import { MarcoAjustes } from '../MarcoAjustes';
import { useBorradorFinanciera, type Errores, type Specs } from '../useBorradorFinanciera';

type Canales = {
  whatsapp_phone_id: string;
  whatsapp_business_account_id: string;
  whatsapp_token: string;
  whatsapp_verify_token: string;
  notification_email_from: string;
  smtp_host: string;
  smtp_port: string;
  smtp_username: string;
  smtp_password: string;
  smtp_use_tls: boolean;
  smtp_use_ssl: boolean;
  imap_host: string;
  imap_port: string;
  imap_username: string;
  imap_password: string;
  imap_use_ssl: boolean;
};

type Secreto = 'whatsapp_token' | 'whatsapp_verify_token' | 'smtp_password' | 'imap_password';

const SPECS: Specs<Canales> = {
  whatsapp_phone_id: { etiqueta: 'phone number id' },
  whatsapp_business_account_id: { etiqueta: 'business account id' },
  whatsapp_token: { etiqueta: 'token de whatsapp', tipo: 'secreto' },
  whatsapp_verify_token: { etiqueta: 'verify token', tipo: 'secreto' },
  notification_email_from: { etiqueta: 'correo remitente de avisos' },
  smtp_host: { etiqueta: 'servidor smtp' },
  smtp_port: { etiqueta: 'puerto smtp', tipo: 'num' },
  smtp_username: { etiqueta: 'usuario smtp' },
  smtp_password: { etiqueta: 'contraseña smtp', tipo: 'secreto' },
  smtp_use_tls: { etiqueta: 'tls', tipo: 'bool', defecto: true },
  smtp_use_ssl: { etiqueta: 'ssl de smtp', tipo: 'bool', defecto: false },
  imap_host: { etiqueta: 'servidor imap' },
  imap_port: { etiqueta: 'puerto imap', tipo: 'num' },
  imap_username: { etiqueta: 'usuario imap' },
  imap_password: { etiqueta: 'contraseña imap', tipo: 'secreto' },
  imap_use_ssl: { etiqueta: 'ssl de imap', tipo: 'bool', defecto: true },
};

/** La «Configuración rápida» de siempre: servidores y puertos de cada proveedor. */
const RAPIDA: { nombre: string; valores: Partial<Canales> }[] = [
  {
    nombre: 'Gmail',
    valores: { smtp_host: 'smtp.gmail.com', smtp_port: '587', smtp_use_tls: true, smtp_use_ssl: false, imap_host: 'imap.gmail.com', imap_port: '993', imap_use_ssl: true },
  },
  {
    nombre: 'Outlook',
    valores: {
      smtp_host: 'smtp-mail.outlook.com',
      smtp_port: '587',
      smtp_use_tls: true,
      smtp_use_ssl: false,
      imap_host: 'outlook.office365.com',
      imap_port: '993',
      imap_use_ssl: true,
    },
  },
  {
    nombre: 'Yahoo',
    valores: { smtp_host: 'smtp.mail.yahoo.com', smtp_port: '587', smtp_use_tls: true, smtp_use_ssl: false, imap_host: 'imap.mail.yahoo.com', imap_port: '993', imap_use_ssl: true },
  },
];

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validar(b: Canales, campos: (keyof Canales)[]): Errores<Canales> {
  const e: Errores<Canales> = {};
  for (const k of ['smtp_port', 'imap_port'] as const) {
    if (!campos.includes(k) || !b[k].trim()) continue;
    const n = Number(b[k]);
    if (!Number.isInteger(n) || n < 1 || n > 65535) e[k] = 'Un puerto entre 1 y 65535.';
  }
  const remitente = b.notification_email_from.trim();
  if (campos.includes('notification_email_from') && remitente && !CORREO.test(remitente)) {
    e.notification_email_from = 'Escribe un correo válido.';
  }
  if ((campos.includes('smtp_use_tls') || campos.includes('smtp_use_ssl')) && b.smtp_use_tls && b.smtp_use_ssl) {
    e.smtp_use_ssl = 'Usa TLS o SSL, no los dos.';
  }
  return e;
}

const OPCIONES = { validar, exito: 'Canales guardados.' };

/**
 * Un secreto guardado se ve como «Guardado · Reemplazar»; el valor nunca vuelve
 * del API. Sin guardar (o al reemplazar) es un campo de contraseña normal.
 */
function CampoSecreto({
  id,
  etiqueta,
  nuevo,
  estado,
  guardado,
  abierto,
  onAbrir,
  onCerrar,
  valor,
  onCambio,
  soloLectura,
  error,
  placeholder,
}: {
  id: string;
  etiqueta: string;
  /** «Token de acceso nuevo», «Contraseña nueva». */
  nuevo: string;
  /** «Guardado» / «Guardada». */
  estado: string;
  guardado: boolean;
  abierto: boolean;
  onAbrir: () => void;
  onCerrar: () => void;
  valor: string;
  onCambio: (v: string) => void;
  soloLectura: boolean;
  error?: string;
  placeholder?: string;
}) {
  if (guardado && !abierto) {
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium leading-none text-forest-900">{etiqueta}</p>
        <div className="flex min-h-10 items-center justify-between gap-3 rounded border border-forest-900/10 bg-white px-3 py-1.5">
          <span className="flex items-center gap-2">
            <span className="cf-badge cf-badge--activo">{estado}</span>
            <span className="cf-mono text-[13px] text-sage-600" aria-hidden="true">
              ••••••••
            </span>
          </span>
          {soloLectura ? null : (
            <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" aria-label={`Reemplazar ${etiqueta.toLowerCase()}`} onClick={onAbrir}>
              Reemplazar
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div>
      <Field label={guardado ? nuevo : etiqueta} error={error}>
        <input
          id={id}
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          className="cf-input cf-mono"
          placeholder={placeholder}
          value={valor}
          onChange={(e) => onCambio(e.target.value)}
        />
      </Field>
      {guardado ? (
        <button
          type="button"
          className="cf-btn cf-btn--ghost cf-btn--sm mt-2"
          onClick={() => {
            onCambio('');
            onCerrar();
          }}
        >
          Cancelar
        </button>
      ) : null}
    </div>
  );
}

export default function ChannelsPage() {
  const b = useBorradorFinanciera<Canales>(SPECS, OPCIONES);
  const [abiertos, setAbiertos] = useState<ReadonlySet<Secreto>>(new Set());
  const cerrarTodos = () => setAbiertos(new Set());

  // Al descartar o guardar, los secretos vuelven a «Guardado».
  const marco = {
    ...b,
    descartar: () => {
      b.descartar();
      cerrarTodos();
    },
    guardar: async () => {
      const ok = await b.guardar();
      if (ok) cerrarTodos();
      return ok;
    },
  };

  const contenido = () => {
    const d = b.borrador!;
    const f = b.financiera;
    const texto = (campo: keyof Canales & string, etiqueta: string, extra?: { tipo?: string; mono?: boolean; placeholder?: string; hint?: string }) => (
      <Field label={etiqueta} error={b.errores[campo]} hint={extra?.hint}>
        <input
          id={`ch-${campo}`}
          type={extra?.tipo ?? 'text'}
          inputMode={extra?.tipo === 'number' ? 'numeric' : undefined}
          className={`cf-input${extra?.mono ? ' cf-mono' : ''}`}
          placeholder={extra?.placeholder}
          spellCheck={false}
          value={d[campo] as string}
          onChange={(e) => b.set(campo, e.target.value)}
        />
      </Field>
    );
    const casilla = (campo: 'smtp_use_tls' | 'smtp_use_ssl' | 'imap_use_ssl', etiqueta: string) => (
      <div>
        <label className="flex items-center gap-2 text-[13px] text-forest-900">
          <input type="checkbox" className="cf-checkbox" checked={d[campo]} onChange={(e) => b.set(campo, e.target.checked)} />
          {etiqueta}
        </label>
        {b.errores[campo] ? <p className="mt-1 text-xs text-danger-fg">{b.errores[campo]}</p> : null}
      </div>
    );
    const secreto = (campo: Secreto, etiqueta: string, nuevo: string, estado: string, guardado: boolean, placeholder?: string) => (
      <CampoSecreto
        id={`ch-${campo}`}
        etiqueta={etiqueta}
        nuevo={nuevo}
        estado={estado}
        guardado={guardado}
        abierto={abiertos.has(campo)}
        onAbrir={() => setAbiertos((s) => new Set(s).add(campo))}
        onCerrar={() =>
          setAbiertos((s) => {
            const n = new Set(s);
            n.delete(campo);
            return n;
          })
        }
        valor={d[campo]}
        onCambio={(v) => b.set(campo, v)}
        soloLectura={b.soloLectura}
        error={b.errores[campo]}
        placeholder={placeholder}
      />
    );

    return (
      <>
        <Seccion id="ch-wa" n="01" titulo="WhatsApp Business" desc="Recordatorios, recibos y enlaces de firma por WhatsApp Cloud API (Meta).">
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            {texto('whatsapp_phone_id', 'Phone number ID', { mono: true, placeholder: '123456789012345', hint: 'El ID del número en Meta, no el teléfono.' })}
            {texto('whatsapp_business_account_id', 'Business account ID', { mono: true, placeholder: '123456789012345' })}
            {secreto('whatsapp_token', 'Token de acceso', 'Token de acceso nuevo', 'Guardado', !!f?.has_whatsapp_token, 'EAA…')}
            {secreto('whatsapp_verify_token', 'Verify token del webhook', 'Verify token nuevo', 'Guardado', !!f?.has_whatsapp_verify_token)}
          </div>
          <p className="mt-4 text-[12px] text-sage-600">
            Los datos salen de Meta Business Suite › WhatsApp › Configuración de la API. Los tokens se guardan cifrados y no se vuelven a mostrar.
          </p>
        </Seccion>

        <Seccion id="ch-correo" n="02" titulo="Correo" desc="El servidor con el que la app envía (SMTP) y lee (IMAP) los correos de la financiera.">
          <div className="mb-6 sm:max-w-md">
            {texto('notification_email_from', 'Correo remitente de avisos', {
              tipo: 'email',
              placeholder: 'avisos@tufinanciera.do',
              hint: 'De esta dirección salen los correos de la app. Vacío: el de la plataforma.',
            })}
          </div>

          {b.soloLectura ? null : (
            <div className="mb-6">
              <p className="mb-2 text-sm font-medium leading-none text-forest-900">Configuración rápida</p>
              <div className="flex flex-wrap gap-2">
                {RAPIDA.map((r) => (
                  <button key={r.nombre} type="button" className="cf-btn cf-btn--secondary cf-btn--sm" onClick={() => b.setVarios(r.valores)}>
                    {r.nombre}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[12px] text-sage-600">Llena servidores y puertos. El usuario y la contraseña los escribes tú.</p>
            </div>
          )}

          <h3 className="mb-3 font-display text-[14px] font-semibold text-forest-900">Envío (SMTP)</h3>
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            {texto('smtp_host', 'Servidor SMTP', { mono: true, placeholder: 'smtp.gmail.com' })}
            {texto('smtp_port', 'Puerto SMTP', { tipo: 'number', mono: true, placeholder: '587' })}
            {texto('smtp_username', 'Usuario SMTP', { placeholder: 'avisos@tufinanciera.do' })}
            {secreto('smtp_password', 'Contraseña SMTP', 'Contraseña SMTP nueva', 'Guardada', !!f?.has_smtp_password)}
            {casilla('smtp_use_tls', 'Usar TLS (recomendado, puerto 587)')}
            {casilla('smtp_use_ssl', 'Usar SSL (puerto 465)')}
          </div>

          <h3 className="mb-3 mt-8 font-display text-[14px] font-semibold text-forest-900">Recepción (IMAP)</h3>
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            {texto('imap_host', 'Servidor IMAP', { mono: true, placeholder: 'imap.gmail.com' })}
            {texto('imap_port', 'Puerto IMAP', { tipo: 'number', mono: true, placeholder: '993' })}
            {texto('imap_username', 'Usuario IMAP', { placeholder: 'avisos@tufinanciera.do' })}
            {secreto('imap_password', 'Contraseña IMAP', 'Contraseña IMAP nueva', 'Guardada', !!f?.has_imap_password)}
            {casilla('imap_use_ssl', 'Usar SSL (recomendado, puerto 993)')}
          </div>

          <p className="mt-5 text-[12px] text-sage-600">
            Gmail pide una «contraseña de aplicación» (Cuenta de Google › Seguridad). En Outlook con verificación en dos pasos, también.
          </p>
        </Seccion>

        <Seccion id="ch-rec" n="03" titulo="Recordatorios a clientes" desc="Qué canales se usan y cuántos días antes del vencimiento se avisa." ultima>
          <Link
            href="/settings/loans#recordatorios"
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-forest-900 underline decoration-dotted underline-offset-2"
          >
            Se configuran en Políticas de préstamos
            <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
          </Link>
        </Seccion>
      </>
    );
  };

  return (
    <MarcoAjustes
      b={marco}
      eyebrow={<>Configuración &nbsp;—&nbsp; la financiera</>}
      titulo="Canales y alertas"
      subtitulo="WhatsApp y correo con los que la financiera escribe a sus clientes y a su equipo."
      cargando="Cargando los canales…"
    >
      {contenido}
    </MarcoAjustes>
  );
}
