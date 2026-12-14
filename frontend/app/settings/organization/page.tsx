import { useRef, useState, type ChangeEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import Link from '@/lib/navigation/link';
import { useAuth } from '@/lib/contexts/AuthContext';
import { tenantsAPI } from '@/lib/api/tenants';
import { getApiErrorMessage, getApiUrl } from '@/lib/api/client';
import { timezoneOptions } from '@/lib/timezones';
import { Field } from '@/components/ui/field';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Seccion } from '../loans/secciones/campos';
import { MONEDAS } from '../loans/useBorradorPolitica';
import { MarcoAjustes } from '../MarcoAjustes';
import { CLAVE_FINANCIERA, useBorradorFinanciera, type Errores, type Specs } from '../useBorradorFinanciera';

type Organizacion = {
  business_name: string;
  tax_id: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  timezone: string;
};

const ZONA_POR_DEFECTO = 'America/Santo_Domingo';

const SPECS: Specs<Organizacion> = {
  business_name: { etiqueta: 'razón social' },
  tax_id: { etiqueta: 'RNC' },
  email: { etiqueta: 'correo' },
  phone: { etiqueta: 'teléfono' },
  address: { etiqueta: 'dirección' },
  city: { etiqueta: 'ciudad' },
  state: { etiqueta: 'provincia' },
  country: { etiqueta: 'país' },
  postal_code: { etiqueta: 'código postal' },
  timezone: { etiqueta: 'zona horaria', defecto: ZONA_POR_DEFECTO },
};

const PLANES: Record<string, string> = { basic: 'Básico', professional: 'Profesional', enterprise: 'Empresarial' };

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validar(b: Organizacion): Errores<Organizacion> {
  const e: Errores<Organizacion> = {};
  if (b.business_name.trim().length < 2) e.business_name = 'Escribe la razón social.';
  if (!b.email.trim()) e.email = 'Escribe el correo de la financiera.';
  else if (!CORREO.test(b.email.trim())) e.email = 'Escribe un correo válido.';
  return e;
}

const OPCIONES = { validar, exito: 'Organización guardada.' };

function urlArchivo(ruta: string | null | undefined): string | null {
  if (!ruta) return null;
  return ruta.startsWith('http') ? ruta : `${getApiUrl()}${ruta}`;
}

export default function OrganizationPage() {
  const b = useBorradorFinanciera<Organizacion>(SPECS, OPCIONES);
  const { refreshTenant } = useAuth();
  const qc = useQueryClient();
  const [confirmar, dialogo] = useConfirm();
  const [subiendoLogo, setSubiendoLogo] = useState(false);
  const archivo = useRef<HTMLInputElement>(null);

  // El logo se sube o se quita al momento, fuera de la barra de guardado.
  const trasLogo = async (tenant: unknown) => {
    if (tenant) qc.setQueryData(CLAVE_FINANCIERA, tenant);
    else void qc.invalidateQueries({ queryKey: CLAVE_FINANCIERA });
    void qc.invalidateQueries({ queryKey: ['settings-summary'] });
    await refreshTenant?.();
  };

  const subirLogo = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || b.soloLectura) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Elige una imagen PNG.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('El logo debe pesar menos de 5 MB.');
      return;
    }
    setSubiendoLogo(true);
    try {
      const res = await tenantsAPI.uploadLogo(file);
      await trasLogo(res?.tenant);
      toast.success('Logo actualizado.');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'No se pudo subir el logo.'));
    } finally {
      setSubiendoLogo(false);
    }
  };

  const quitarLogo = async () => {
    const ok = await confirmar({
      title: '¿Quitar el logo?',
      description: 'Los contratos, recibos y la app vuelven a mostrar el logo por defecto.',
      confirmLabel: 'Quitar logo',
      cancelLabel: 'Cancelar',
      variant: 'destructive',
    });
    if (!ok) return;
    setSubiendoLogo(true);
    try {
      const res = await tenantsAPI.removeLogo();
      await trasLogo(res?.tenant);
      toast.success('Logo quitado.');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'No se pudo quitar el logo.'));
    } finally {
      setSubiendoLogo(false);
    }
  };

  const contenido = () => {
    const borrador = b.borrador!;
    const f = b.financiera;
    const texto = (campo: keyof Organizacion & string, etiqueta: string, extra?: { tipo?: string; autoComplete?: string; mono?: boolean; placeholder?: string; hint?: string }) => (
      <Field label={etiqueta} error={b.errores[campo]} hint={extra?.hint}>
        <input
          id={`org-${campo}`}
          type={extra?.tipo ?? 'text'}
          className={`cf-input${extra?.mono ? ' cf-mono' : ''}`}
          autoComplete={extra?.autoComplete}
          placeholder={extra?.placeholder}
          value={borrador[campo]}
          onChange={(e) => b.set(campo, e.target.value)}
        />
      </Field>
    );
    const moneda = f?.default_currency && Object.hasOwn(MONEDAS, f.default_currency) ? f.default_currency : 'DOP';
    const logo = urlArchivo(f?.logo);

    return (
      <>
        <Seccion id="org-datos" n="01" titulo="Datos de la financiera" desc="Aparecen en contratos, recibos, facturas y avisos al cliente.">
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            <div className="sm:col-span-2">{texto('business_name', 'Razón social', { autoComplete: 'organization', hint: 'Nombre legal registrado en la DGII.' })}</div>
            {texto('tax_id', 'RNC', { mono: true, placeholder: '1-30-12345-6' })}
            {texto('email', 'Correo', { tipo: 'email', autoComplete: 'email' })}
            {texto('phone', 'Teléfono', { tipo: 'tel', autoComplete: 'tel', mono: true, placeholder: '809-555-0101' })}
            <div className="space-y-2">
              <p className="text-sm font-medium leading-none text-forest-900">Moneda por defecto</p>
              <p className="text-[14px] text-forest-900">{MONEDAS[moneda]}</p>
              <Link href="/settings/loans#valores-por-defecto" className="text-[12px] text-sage-600 underline decoration-dotted underline-offset-2 hover:text-forest-900">
                Cámbiala en Políticas de préstamos
              </Link>
            </div>
          </div>
        </Seccion>

        <Seccion id="org-dir" n="02" titulo="Dirección" desc="La dirección legal de la financiera.">
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
            <div className="sm:col-span-2">{texto('address', 'Dirección', { autoComplete: 'street-address', placeholder: 'Av. 27 de Febrero #101' })}</div>
            {texto('city', 'Ciudad', { autoComplete: 'address-level2' })}
            {texto('state', 'Provincia', { autoComplete: 'address-level1' })}
            {texto('country', 'País', { autoComplete: 'country-name' })}
            {texto('postal_code', 'Código postal', { autoComplete: 'postal-code', mono: true })}
          </div>
        </Seccion>

        <Seccion id="org-logo" n="03" titulo="Logo" desc="Sale en la app, los contratos y los recibos. Se guarda al elegirlo.">
          <div className="flex flex-wrap items-center gap-5">
            <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded border border-forest-900/15 bg-white">
              {logo ? (
                <img src={logo} alt="Logo de la financiera" className="max-h-16 max-w-16 object-contain" />
              ) : (
                <span className="text-[11px] text-sage-600">Sin logo</span>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              {b.soloLectura ? null : (
                <span className="flex flex-wrap gap-2">
                  <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={subiendoLogo} onClick={() => archivo.current?.click()}>
                    {subiendoLogo ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
                    {logo ? 'Cambiar logo' : 'Subir logo'}
                  </button>
                  {logo ? (
                    <button
                      type="button"
                      className="cf-btn cf-btn--ghost cf-btn--sm"
                      style={{ color: 'var(--flame-700)' }}
                      disabled={subiendoLogo}
                      onClick={() => void quitarLogo()}
                    >
                      Quitar
                    </button>
                  ) : null}
                </span>
              )}
              <span className="text-[12px] text-sage-600">PNG de 512 px o más, fondo transparente. Hasta 5 MB.</span>
              {b.soloLectura ? null : (
                <input ref={archivo} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label="Logo" onChange={(e) => void subirLogo(e)} />
              )}
            </div>
          </div>
        </Seccion>

        <Seccion id="org-zona" n="04" titulo="Zona horaria">
          <div className="sm:max-w-md">
            <Field
              label="Zona horaria de la financiera"
              error={b.errores.timezone}
              hint="Define qué día es «hoy» para pagos, atrasos y mora, y la hora local a la que salen los recordatorios (09:00) y se calcula la mora (00:30)."
            >
              <select id="org-timezone" className="cf-select" value={borrador.timezone} onChange={(e) => b.set('timezone', e.target.value)}>
                {timezoneOptions(borrador.timezone).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Seccion>

        <Seccion id="org-plan" n="05" titulo="Suscripción" desc="Sólo lectura. Para cambiar de plan, escríbenos." ultima>
          <dl className="grid grid-cols-2 gap-6 sm:max-w-md">
            <div>
              <dt className="text-[12px] text-sage-600">Plan</dt>
              <dd className="mt-1 font-display text-[16px] font-semibold text-forest-900">
                {f?.subscription_plan ? (PLANES[f.subscription_plan] ?? f.subscription_plan) : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[12px] text-sage-600">Usuarios máximos</dt>
              <dd className="cf-mono mt-1 text-[16px] font-medium text-forest-900">{f?.max_users ?? '—'}</dd>
            </div>
          </dl>
        </Seccion>
      </>
    );
  };

  return (
    <>
      <MarcoAjustes
        b={b}
        eyebrow={<>Configuración &nbsp;—&nbsp; la financiera</>}
        titulo="Organización"
        subtitulo="Los datos legales y de contacto de la financiera."
        cargando="Cargando la organización…"
      >
        {contenido}
      </MarcoAjustes>
      {dialogo}
    </>
  );
}
