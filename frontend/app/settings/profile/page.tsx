import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import axios from 'axios';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import Link from '@/lib/navigation/link';
import { useAvisoSalida } from '@/lib/navigation';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';
import { authAPI } from '@/lib/api/auth';
import { getApiErrorMessage, getApiUrl } from '@/lib/api/client';
import { PageHeader } from '@/components/cf/PageHeader';
import { Field } from '@/components/ui/field';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useIsMobile } from '@/components/layout/useIsMobile';
import { MSticky } from '@/components/mobile';
import type { ProfileUpdateData, User } from '@/types';

type CampoTexto = 'first_name' | 'last_name' | 'phone' | 'job_title' | 'department' | 'bio';
type Campo = CampoTexto | 'receive_notifications';
type Borrador = Record<CampoTexto, string> & { receive_notifications: boolean };

/** Orden de la barra («teléfono y departamento») y del envío. */
const CAMPOS: Campo[] = ['first_name', 'last_name', 'phone', 'job_title', 'department', 'bio', 'receive_notifications'];

const ETIQUETAS: Record<Campo, string> = {
  first_name: 'nombre',
  last_name: 'apellido',
  phone: 'teléfono',
  job_title: 'cargo',
  department: 'departamento',
  bio: 'biografía',
  receive_notifications: 'avisos por correo',
};

function desdeUsuario(u: User): Borrador {
  return {
    first_name: u.first_name ?? '',
    last_name: u.last_name ?? '',
    phone: u.phone ?? '',
    job_title: u.job_title ?? '',
    department: u.department ?? '',
    bio: u.bio ?? '',
    receive_notifications: !!u.receive_notifications,
  };
}

/** «a», «a y b», «a, b y c». */
function unirY(partes: string[]): string {
  if (partes.length <= 1) return partes.join('');
  return `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
}

function textoBarra(cambios: Campo[]): string {
  const n = cambios.length;
  return `${n} ${n === 1 ? 'cambio sin guardar' : 'cambios sin guardar'} · ${unirY(cambios.map((c) => ETIQUETAS[c]))}`;
}

function urlArchivo(ruta: string | null | undefined): string | null {
  if (!ruta) return null;
  return ruta.startsWith('http') ? ruta : `${getApiUrl()}${ruta}`;
}

/** Primer mensaje de cada campo de un 400 de DRF. */
function erroresDeCampo(err: unknown): Partial<Record<Campo, string>> {
  if (!axios.isAxiosError(err) || err.response?.status !== 400) return {};
  const data = err.response.data as Record<string, unknown> | undefined;
  const out: Partial<Record<Campo, string>> = {};
  for (const c of CAMPOS) {
    const v = data?.[c];
    if (v) out[c] = Array.isArray(v) ? String(v[0]) : String(v);
  }
  return out;
}

export default function ProfilePage() {
  const { user, refreshUser } = useAuth();
  const can = useCan();
  const movil = useIsMobile();
  const [confirmar, dialogo] = useConfirm();

  const [base, setBase] = useState<Borrador | null>(null);
  const [borrador, setBorrador] = useState<Borrador | null>(null);
  const [errores, setErrores] = useState<Partial<Record<Campo, string>>>({});
  const [errorGeneral, setErrorGeneral] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [subiendoFoto, setSubiendoFoto] = useState(false);
  const archivo = useRef<HTMLInputElement>(null);

  // El borrador arranca del usuario de la sesión; luego sólo cambia al guardar o descartar.
  useEffect(() => {
    if (user && !base) {
      const b = desdeUsuario(user);
      setBase(b);
      setBorrador(b);
    }
  }, [user, base]);

  const cambios = base && borrador ? CAMPOS.filter((c) => borrador[c] !== base[c]) : [];
  const hayCambios = cambios.length > 0;

  useAvisoSalida(hayCambios, () =>
    confirmar({
      title: 'Tienes cambios sin guardar. ¿Salir sin guardar?',
      confirmLabel: 'Salir sin guardar',
      cancelLabel: 'Seguir editando',
      variant: 'destructive',
    }),
  );

  const set = <K extends Campo>(campo: K, valor: Borrador[K]) => {
    setBorrador((b) => (b ? { ...b, [campo]: valor } : b));
    setErrores((e) => ({ ...e, [campo]: undefined }));
  };

  const descartar = () => {
    setBorrador(base);
    setErrores({});
    setErrorGeneral('');
  };

  const guardar = async () => {
    if (!borrador || !base) return;
    const faltan: Partial<Record<Campo, string>> = {};
    if (!borrador.first_name.trim()) faltan.first_name = 'Escribe tu nombre.';
    if (!borrador.last_name.trim()) faltan.last_name = 'Escribe tu apellido.';
    if (Object.keys(faltan).length) {
      setErrores(faltan);
      return;
    }
    // Sólo lo que cambió.
    const datos: ProfileUpdateData = {};
    for (const c of cambios) {
      if (c === 'receive_notifications') datos.receive_notifications = borrador.receive_notifications;
      else datos[c] = borrador[c].trim();
    }
    setGuardando(true);
    setErrorGeneral('');
    try {
      await authAPI.updateProfile(datos);
      const guardado = { ...borrador };
      for (const c of cambios) if (c !== 'receive_notifications') guardado[c] = borrador[c].trim();
      setBase(guardado);
      setBorrador(guardado);
      setErrores({});
      await refreshUser();
      toast.success('Perfil guardado.');
    } catch (err) {
      const porCampo = erroresDeCampo(err);
      if (Object.keys(porCampo).length) setErrores(porCampo);
      else setErrorGeneral(getApiErrorMessage(err, 'No se pudo guardar el perfil.'));
    } finally {
      setGuardando(false);
    }
  };

  // La foto se sube o se quita al momento, fuera de la barra de guardado (como antes en General).
  const subirFoto = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Elige una imagen (PNG, JPG o GIF).');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('La imagen debe pesar menos de 5 MB.');
      return;
    }
    setSubiendoFoto(true);
    try {
      await authAPI.updateProfile({ avatar: file });
      await refreshUser();
      toast.success('Foto actualizada.');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'No se pudo subir la foto.'));
    } finally {
      setSubiendoFoto(false);
    }
  };

  const quitarFoto = async () => {
    const ok = await confirmar({
      title: '¿Quitar tu foto de perfil?',
      description: 'Se mostrarán tus iniciales en su lugar.',
      confirmLabel: 'Quitar foto',
      cancelLabel: 'Cancelar',
      variant: 'destructive',
    });
    if (!ok) return;
    setSubiendoFoto(true);
    try {
      await authAPI.updateProfile({ avatar: null });
      await refreshUser();
      toast.success('Foto quitada.');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'No se pudo quitar la foto.'));
    } finally {
      setSubiendoFoto(false);
    }
  };

  const encabezado = (
    <>
      {can('settings.view') ? (
        <Link href="/settings" className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-sage-600 hover:text-forest-900">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Configuración
        </Link>
      ) : null}
      <PageHeader
        eyebrow={<>Tu cuenta &nbsp;—&nbsp; sólo tú la cambias</>}
        title="Mi perfil"
        subtitle="Tus datos en esta financiera. Tu equipo los ve en las fichas y en la bitácora."
      />
    </>
  );

  if (!user || !borrador) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8" aria-busy="true">
        <p className="py-16 text-center text-[13px] text-sage-600">Cargando tu perfil…</p>
      </main>
    );
  }

  const foto = urlArchivo(user.avatar);
  const iniciales = `${user.first_name?.charAt(0) ?? ''}${user.last_name?.charAt(0) ?? ''}`.toUpperCase();
  const texto = (campo: CampoTexto, etiqueta: string, extra?: { placeholder?: string; tipo?: string; autoComplete?: string }) => (
    <Field label={etiqueta} error={errores[campo]}>
      <input
        id={`perfil-${campo}`}
        type={extra?.tipo ?? 'text'}
        className="cf-input"
        autoComplete={extra?.autoComplete}
        placeholder={extra?.placeholder}
        value={borrador[campo]}
        onChange={(e) => set(campo, e.target.value)}
      />
    </Field>
  );

  const barra = hayCambios ? (
    <div className={`cf-save-bar cf-edit-savebar${movil ? ' cf-save-bar--movil' : ''}`} role="region" aria-label="Cambios sin guardar">
      <span className="cf-save-bar__status">
        <span className="h-2 w-2 shrink-0 rounded-full bg-sun-500" aria-hidden="true" />
        <span className="truncate">{textoBarra(cambios)}</span>
      </span>
      <span className="cf-save-bar__actions">
        <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={guardando} onClick={descartar}>
          Descartar
        </button>
        <button type="button" className="cf-btn cf-btn--sun cf-btn--sm" disabled={guardando} onClick={() => void guardar()}>
          {guardando ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
          Guardar cambios
        </button>
      </span>
    </div>
  ) : null;

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 pt-8 sm:px-8">
      <div className="mx-auto max-w-[960px] pb-8">
        {encabezado}

        {errorGeneral ? (
          <div role="alert" className="cf-alert-flame mb-6">
            <div className="min-w-0 break-words">
              <strong className="font-display font-semibold">No se guardaron los cambios.</strong> {errorGeneral}
            </div>
          </div>
        ) : null}

        <section id="pf-datos" className="cf-sec" style={{ paddingTop: 0, borderBottom: 0 }} aria-labelledby="pf-datos-t">
          <div className="cf-sec__head">
            <div className="cf-sec__eyebrow">01</div>
            <h2 id="pf-datos-t" className="cf-sec__title">Tus datos</h2>
            <p className="cf-sec__desc">Nombre, contacto y cargo con los que te ve tu equipo.</p>
          </div>

          <div className="mb-6 flex flex-wrap items-center gap-4">
            {foto ? (
              <img src={foto} alt="Tu foto de perfil" className="h-16 w-16 rounded-full border border-forest-900/10 object-cover" />
            ) : (
              <span className="cf-avatar cf-avatar--sage" style={{ width: 64, height: 64, fontSize: 16 }} aria-hidden="true">
                {iniciales}
              </span>
            )}
            <div className="flex flex-col gap-1.5">
              <span className="flex flex-wrap gap-2">
                <button type="button" className="cf-btn cf-btn--secondary cf-btn--sm" disabled={subiendoFoto} onClick={() => archivo.current?.click()}>
                  {subiendoFoto ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
                  {foto ? 'Cambiar foto' : 'Subir foto'}
                </button>
                {foto ? (
                  <button type="button" className="cf-btn cf-btn--ghost cf-btn--sm" disabled={subiendoFoto} onClick={() => void quitarFoto()}>
                    Quitar
                  </button>
                ) : null}
              </span>
              <span className="text-[12px] text-sage-600">PNG, JPG o GIF, hasta 5 MB. Se guarda al elegirla.</span>
              <input ref={archivo} type="file" accept="image/*" className="hidden" aria-label="Foto de perfil" onChange={(e) => void subirFoto(e)} />
            </div>
          </div>

          <fieldset disabled={guardando} className="m-0 grid min-w-0 grid-cols-1 gap-x-6 gap-y-5 border-0 p-0 sm:grid-cols-2">
            {texto('first_name', 'Nombre', { autoComplete: 'given-name' })}
            {texto('last_name', 'Apellido', { autoComplete: 'family-name' })}
            <Field label="Correo" hint="Es tu usuario para entrar; no se cambia aquí.">
              <input id="perfil-email" type="email" className="cf-input" readOnly value={user.email} />
            </Field>
            {texto('phone', 'Teléfono', { tipo: 'tel', autoComplete: 'tel', placeholder: '809-555-0101' })}
            {texto('job_title', 'Cargo', { autoComplete: 'organization-title', placeholder: 'Ej.: Oficial de crédito' })}
            {texto('department', 'Departamento', { placeholder: 'Ej.: Créditos' })}
            <div className="sm:col-span-2">
              <Field label="Biografía" error={errores.bio}>
                <textarea id="perfil-bio" className="cf-input" rows={3} value={borrador.bio} onChange={(e) => set('bio', e.target.value)} />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-[13px] text-forest-900 sm:col-span-2">
              <input
                type="checkbox"
                className="cf-checkbox"
                checked={borrador.receive_notifications}
                onChange={(e) => set('receive_notifications', e.target.checked)}
              />
              Recibir avisos por correo
            </label>
          </fieldset>
        </section>
      </div>

      {barra ? movil ? <MSticky>{barra}</MSticky> : barra : null}
      {dialogo}
    </main>
  );
}
