import { useQuery } from '@tanstack/react-query';
import Link from '@/lib/navigation/link';
import { PageHeader } from '@/components/cf/PageHeader';
import { AlertList, type AlertItem } from '@/components/cf/AlertList';
import { ErrorState } from '@/components/ui/error-state';
import { getApiErrorMessage } from '@/lib/api/client';
import { tenantsAPI, type SettingsSummary } from '@/lib/api/tenants';
import { useModules } from '@/lib/modules';
import { useCan } from '@/lib/permissions';
import { formatMoney, simboloMoneda } from '@/lib/utils/currency';

interface Estado {
  texto: string;
  /** Punto de estado: `ok` conectado, `warn` requiere revisar. */
  punto?: 'ok' | 'warn';
}

interface Tarjeta {
  titulo: string;
  desc: string;
  href: string;
  estado?: Estado;
}

const PROVEEDOR: Record<string, string> = { nexconnect: 'NexConnect', direct: 'DGII directo', none: 'Sin facturación' };
const AMBIENTE: Record<string, string> = { ecf: 'producción', certecf: 'certificación', testecf: 'pruebas' };

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

function estadoPolitica(p: SettingsSummary['politica']): string {
  const tasa =
    p.tasa_min != null && p.tasa_max != null
      ? `${p.tasa_min}–${p.tasa_max}%`
      : p.tasa_min != null
        ? `Tasa desde ${p.tasa_min}%`
        : p.tasa_max != null
          ? `Tasa hasta ${p.tasa_max}%`
          : 'Tasa sin tope';
  let mora = 'sin mora';
  const dias = plural(p.gracia, 'día', 'días');
  if (p.mora_tipo === 'fixed' && p.mora_valor != null) {
    mora = `mora ${formatMoney(p.mora_valor, `${simboloMoneda(p.moneda)} `)} tras ${dias}`;
  } else if (p.mora_tipo === 'percentage' && p.mora_valor != null) {
    mora = `mora ${Number(p.mora_valor)}% tras ${dias}`;
  }
  return `${tasa} · ${mora}`;
}

function estadoEcf(e: NonNullable<SettingsSummary['ecf']>): Estado {
  const proveedor = PROVEEDOR[e.proveedor] ?? e.proveedor;
  if (e.proveedor === 'none') return { texto: proveedor };
  const base = `${proveedor} · ${AMBIENTE[e.ambiente] ?? e.ambiente}`;
  if (e.proveedor === 'nexconnect') {
    return e.has_api_key ? { texto: `${base} · conectado`, punto: 'ok' } : { texto: `${base} · sin API key`, punto: 'warn' };
  }
  return { texto: base };
}

function estadoCanales(c: SettingsSummary['canales']): Estado {
  const activos = [c.whatsapp && 'WhatsApp', c.correo && 'correo'].filter(Boolean) as string[];
  return activos.length ? { texto: activos.join(' · '), punto: 'ok' } : { texto: 'Sin canales configurados' };
}

function secciones(s: SettingsSummary, constructora: boolean): { titulo: string; tarjetas: Tarjeta[] }[] {
  const operacion: Tarjeta[] = [
    {
      titulo: 'Políticas de préstamos',
      desc: 'Tasas, montos, plazos, mora, requisitos, aprobación, pagos y recordatorios.',
      href: '/settings/loans',
      estado: { texto: estadoPolitica(s.politica) },
    },
  ];
  if (s.ecf) {
    operacion.push({
      titulo: 'Facturación electrónica',
      desc: 'Proveedor e-CF, ambiente DGII y API key.',
      href: '/settings/ecf',
      estado: estadoEcf(s.ecf),
    });
  }
  // Sólo con el módulo activo en la cuenta y el permiso de configurarlo.
  if (constructora) {
    operacion.push({
      titulo: 'Constructora',
      desc: 'Tasa de cambio, reglas de las ventas, promesa, comisiones, página web y cuentas de banco.',
      href: '/settings/constructora',
    });
  }
  operacion.push({ titulo: 'Tu perfil', desc: 'Tu foto, cargo y los datos de tu cuenta.', href: '/settings/profile' });

  const equipo: Tarjeta[] = [];
  if (s.roles) {
    equipo.push({
      titulo: 'Roles y permisos',
      desc: 'Roles del sistema, roles propios y sus permisos.',
      href: '/settings/roles',
      estado: { texto: `${plural(s.roles.total, 'rol', 'roles')} · ${plural(s.roles.propios, 'propio', 'propios')}` },
    });
  }
  if (s.equipo) {
    equipo.push({
      titulo: 'Equipo',
      desc: 'Usuarios y roles asignados.',
      href: '/users',
      estado: {
        texto: `${plural(s.equipo.activos, 'activo', 'activos')}${s.equipo.max_users ? ` de ${s.equipo.max_users}` : ''}`,
      },
    });
  }
  const seg = s.seguridad;
  equipo.push({
    titulo: 'Seguridad',
    desc: 'Tu contraseña y la verificación en dos pasos.',
    href: '/settings/security',
    estado: seg
      ? { texto: `2FA: ${seg.con_2fa} de ${seg.activos} usuarios`, punto: seg.con_2fa < seg.activos ? 'warn' : 'ok' }
      : undefined,
  });

  const financiera: Tarjeta[] = [
    {
      titulo: 'Organización',
      desc: 'Razón social, RNC, dirección, logo y datos de contacto.',
      href: '/settings/organization',
      estado: { texto: s.organizacion.tax_id ? `RNC ${s.organizacion.tax_id}` : 'Sin RNC' },
    },
    {
      titulo: 'Apariencia',
      desc: 'Color de la financiera, tema por defecto y logo en recibos.',
      href: '/settings/appearance',
      estado: { texto: s.apariencia.has_logo ? 'Con logo' : 'Sin logo' },
    },
    {
      titulo: 'Canales y alertas',
      desc: 'WhatsApp y correo para clientes y equipo.',
      href: '/settings/channels',
      estado: estadoCanales(s.canales),
    },
  ];

  return [
    { titulo: 'Operación', tarjetas: operacion },
    { titulo: 'Equipo y seguridad', tarjetas: equipo },
    { titulo: 'Financiera y comunicación', tarjetas: financiera },
  ];
}

export default function SettingsPage() {
  const resumen = useQuery({ queryKey: ['settings-summary'], queryFn: () => tenantsAPI.getSummary() });
  const s = resumen.data;
  const modules = useModules();
  const can = useCan();
  const constructora = modules.includes('constructora') && can('constructora.settings');

  if (!s) {
    return (
      <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
        <div className="mx-auto max-w-[1400px]">
          <PageHeader eyebrow="Administración" title="Configuración" />
          {resumen.isError ? (
            <ErrorState
              message={getApiErrorMessage(resumen.error, 'No se pudo cargar la configuración.')}
              onRetry={() => void resumen.refetch()}
            />
          ) : (
            <p className="cf-mono" role="status">Cargando…</p>
          )}
        </div>
      </main>
    );
  }

  const alertas: AlertItem[] = s.alertas.map((a) => ({
    severity: a.severidad,
    title: a.titulo,
    href: a.href,
    text: a.detalle,
  }));

  return (
    <main className="cf-root cf-screen min-h-[calc(100dvh-56px)] px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-[1400px]">
        <PageHeader
          eyebrow={`Administración — ${s.organizacion.business_name}`}
          title="Configuración"
          subtitle="Cómo opera tu financiera: políticas de préstamo, facturación, equipo, seguridad y apariencia. Cada cambio queda en la bitácora."
        />

        {alertas.length > 0 ? (
          <section className="set-attn">
            <div className="set-eyebrow">Requiere atención · {alertas.length}</div>
            <AlertList items={alertas} />
          </section>
        ) : null}

        {secciones(s, constructora).map((sec) => (
          <section key={sec.titulo} className="set-group">
            <div className="set-eyebrow">{sec.titulo}</div>
            <div className="set-grid">
              {sec.tarjetas.map((t) => (
                <Link key={t.href} href={t.href} className="cf-card set-card">
                  <span className="set-card__title">{t.titulo}</span>
                  <span className="set-card__desc">{t.desc}</span>
                  {t.estado ? (
                    <span className="set-card__state">
                      {t.estado.punto ? <span className={`set-dot set-dot--${t.estado.punto}`} aria-hidden="true" /> : null}
                      <span className="cf-mono">{t.estado.texto}</span>
                    </span>
                  ) : null}
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
