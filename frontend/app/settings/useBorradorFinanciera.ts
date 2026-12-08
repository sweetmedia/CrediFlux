import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { tenantsAPI, type Tenant, type TenantUpdateData } from '@/lib/api/tenants';
import { apiFieldErrors } from '@/lib/api/errors';
import { useAuth } from '@/lib/contexts/AuthContext';
import { useCan } from '@/lib/permissions';

/** Caché de `GET /api/tenants/settings/`, compartida por todas las páginas de la financiera. */
export const CLAVE_FINANCIERA = ['tenant-settings'] as const;

/**
 * - `texto`: se manda recortado; vacío se manda vacío (borra el dato).
 * - `num`: se escribe como texto y se manda como número; vacío = `null`.
 * - `bool`: casillas e interruptores.
 * - `secreto`: el API no lo devuelve (sólo `has_*`); el borrador arranca vacío y
 *   sólo se manda si se escribió. Vacío no es un cambio: no borra lo guardado.
 */
export type TipoCampo = 'texto' | 'num' | 'bool' | 'secreto';

export interface SpecCampo {
  /** En minúscula: así sale en la barra de guardado. */
  etiqueta: string;
  tipo?: TipoCampo;
  /** Si el API no trae el campo (o lo trae vacío en un `texto`). */
  defecto?: string | boolean;
}

/** Borrador: texto para todo salvo los `bool`. */
export type ValoresBorrador = Record<string, string | boolean>;
export type Specs<B extends ValoresBorrador> = { [K in keyof B & string]: SpecCampo };
export type Errores<B extends ValoresBorrador> = Partial<Record<keyof B & string, string>>;

const vacio = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

function normalizar<B extends ValoresBorrador>(specs: Specs<B>, t: Partial<Tenant>): B {
  const datos = t as Record<string, unknown>;
  const b: Record<string, string | boolean> = {};
  for (const [k, spec] of Object.entries(specs) as [string, SpecCampo][]) {
    const v = datos[k];
    const tipo = spec.tipo ?? 'texto';
    if (tipo === 'bool') b[k] = typeof v === 'boolean' ? v : !!spec.defecto;
    else if (tipo === 'secreto') b[k] = '';
    else if (vacio(v)) b[k] = typeof spec.defecto === 'string' ? spec.defecto : '';
    else b[k] = String(v);
  }
  return b as B;
}

function igual(tipo: TipoCampo, a: string | boolean, b: string | boolean): boolean {
  if (tipo === 'bool') return a === b;
  if (tipo === 'num') {
    if (vacio(a) || vacio(b)) return vacio(a) && vacio(b);
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
  }
  if (tipo === 'secreto') return vacio(a) && vacio(b);
  return String(a).trim() === String(b).trim();
}

function aApi(tipo: TipoCampo, v: string | boolean): unknown {
  if (tipo === 'bool') return v;
  if (tipo === 'num') return vacio(v) ? null : Number(v);
  // Un secreto va tal cual se escribió (una contraseña puede tener espacios).
  if (tipo === 'secreto') return String(v);
  return String(v).trim();
}

/**
 * Borrador de un subconjunto de la configuración de la financiera: carga una vez,
 * cuenta los cambios, valida y guarda con un PATCH parcial (sólo lo que cambió).
 * Sin `settings.edit` queda en sólo lectura.
 */
export function useBorradorFinanciera<B extends ValoresBorrador>(
  specs: Specs<B>,
  opciones: {
    /** Errores locales (en español) antes de mandar; `campos` son los que cambiaron. */
    validar?: (b: B, campos: (keyof B & string)[]) => Errores<B>;
    /** Toast al guardar. */
    exito?: string;
  } = {},
) {
  const can = useCan();
  const soloLectura = !can('settings.edit');
  const qc = useQueryClient();
  const { refreshTenant } = useAuth();
  const { validar, exito = 'Cambios guardados.' } = opciones;

  const consulta = useQuery({
    queryKey: CLAVE_FINANCIERA,
    queryFn: () => tenantsAPI.getSettings(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const llaves = useMemo(() => Object.keys(specs) as (keyof B & string)[], [specs]);
  const tipo = useCallback((k: keyof B & string): TipoCampo => specs[k].tipo ?? 'texto', [specs]);
  const original = useMemo(() => (consulta.data ? normalizar(specs, consulta.data) : null), [consulta.data, specs]);

  // Con una versión nueva del servidor (tras guardar, o al subir el logo) el borrador se
  // rebasa sobre ella, pero lo que el usuario cambió y no guardó se queda: subir un logo
  // no se lleva una razón social a medio editar.
  const [base, setBase] = useState<B | null>(original);
  const [borrador, setBorrador] = useState<B | null>(original);
  const [errores, setErrores] = useState<Errores<B>>({});
  const [resumenError, setResumenError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  if (base !== original) {
    const sucios = base && borrador && original ? llaves.filter((k) => !igual(tipo(k), borrador[k], base[k])) : [];
    setBase(original);
    setBorrador(original && sucios.length ? { ...original, ...Object.fromEntries(sucios.map((k) => [k, borrador![k]])) } : original);
  }

  const set = useCallback(
    <K extends keyof B & string>(k: K, v: B[K]) => {
      if (soloLectura) return;
      setBorrador((b) => (b ? { ...b, [k]: v } : b));
      setErrores((e) => {
        if (!(k in e)) return e;
        const resto = { ...e };
        delete resto[k];
        return resto;
      });
    },
    [soloLectura],
  );

  /** Varios campos a la vez (p. ej. la «Configuración rápida» del correo). */
  const setVarios = useCallback(
    (valores: Partial<B>) => {
      if (soloLectura) return;
      setBorrador((b) => (b ? { ...b, ...valores } : b));
      setErrores({});
    },
    [soloLectura],
  );

  const cambiados = useMemo(
    () => (borrador && original ? llaves.filter((k) => !igual(tipo(k), borrador[k], original[k])) : []),
    [borrador, original, llaves, tipo],
  );
  const etiquetas = useMemo(() => cambiados.map((k) => specs[k].etiqueta), [cambiados, specs]);

  const descartar = useCallback(() => {
    setBorrador(original);
    setErrores({});
    setResumenError(null);
  }, [original]);

  const guardar = useCallback(async (): Promise<boolean> => {
    if (soloLectura || !borrador || !cambiados.length) return false;
    const locales: Errores<B> = validar ? validar(borrador, cambiados) : {};
    for (const k of cambiados) {
      if (tipo(k) !== 'num' || locales[k] || vacio(borrador[k])) continue;
      const n = Number(borrador[k]);
      if (Number.isNaN(n) || n < 0) locales[k] = 'Escribe un número válido.';
    }
    if (Object.values(locales).some(Boolean)) {
      setErrores(locales);
      setResumenError('Revisa los campos marcados.');
      return false;
    }
    const cuerpo = Object.fromEntries(cambiados.map((k) => [k, aApi(tipo(k), borrador[k])]));
    setGuardando(true);
    setResumenError(null);
    try {
      const res = await tenantsAPI.updateSettings(cuerpo as TenantUpdateData);
      setErrores({});
      // Sin `tenant` en la respuesta: lo guardado sobre lo que había. Los secretos no van a
      // la caché (sólo `has_*`): el texto plano no se queda en memoria.
      const secretos = cambiados.filter((k) => tipo(k) === 'secreto');
      const servidor: Tenant =
        res?.tenant ??
        ({
          ...qc.getQueryData<Tenant>(CLAVE_FINANCIERA),
          ...Object.fromEntries(Object.entries(cuerpo).filter(([k]) => !secretos.includes(k as keyof B & string))),
          ...Object.fromEntries(secretos.map((k) => [`has_${k}`, true])),
        } as Tenant);
      // Lo guardado deja de ser un cambio: el borrador pasa a ser la copia del servidor
      // (los secretos vuelven a vacío). Sin esto, el rebase conservaría el secreto escrito
      // como si siguiera sin guardar.
      const guardado = normalizar(specs, servidor);
      setBase(guardado);
      setBorrador(guardado);
      qc.setQueryData(CLAVE_FINANCIERA, servidor);
      if (!res?.tenant) void qc.invalidateQueries({ queryKey: CLAVE_FINANCIERA });
      void qc.invalidateQueries({ queryKey: ['settings-summary'] });
      void refreshTenant?.();
      toast.success(exito);
      return true;
    } catch (e) {
      const etiquetasApi = Object.fromEntries(llaves.map((k) => [k, specs[k].etiqueta]));
      const r = apiFieldErrors(e, etiquetasApi);
      setErrores(Object.fromEntries(Object.entries(r.fields).filter(([k]) => k in specs)) as Errores<B>);
      setResumenError(r.summary);
      return false;
    } finally {
      setGuardando(false);
    }
  }, [soloLectura, borrador, cambiados, validar, tipo, qc, refreshTenant, exito, llaves, specs]);

  return {
    /** Lo que devolvió el API (logo, plan, `has_*`…). */
    financiera: consulta.data ?? null,
    original,
    borrador,
    set,
    setVarios,
    cambiados,
    etiquetas,
    hayCambios: cambiados.length > 0 && !soloLectura,
    guardar,
    descartar,
    guardando,
    errores,
    resumenError,
    soloLectura,
    errorCarga: consulta.error,
    recargar: consulta.refetch,
  };
}
