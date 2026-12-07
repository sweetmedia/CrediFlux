import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConstructoraPage } from '@/components/constructora/ConstructoraPage';
import { BankAccountsSection } from '@/components/constructora/settings/BankAccountsSection';
import { CurrencySection } from '@/components/constructora/settings/CurrencySection';
import { ExchangeRateSection } from '@/components/constructora/settings/ExchangeRateSection';
import { ProjectRulesSection } from '@/components/constructora/settings/ProjectRulesSection';
import { PromiseSection } from '@/components/constructora/settings/PromiseSection';
import { PublicApiSection } from '@/components/constructora/settings/PublicApiSection';
import { SalesRulesSection } from '@/components/constructora/settings/SalesRulesSection';
import { SellersSection } from '@/components/constructora/settings/SellersSection';
import { TeamSection } from '@/components/constructora/settings/TeamSection';
import { useConstructoraSettings } from '@/hooks/useConstructora';
import { forbiddenMessage } from '@/lib/constructora/errors';
import { useCan } from '@/lib/permissions';

function SettingsContent() {
  const can = useCan();
  const settingsQ = useConstructoraSettings();
  const settings = settingsQ.data;

  if (settingsQ.error) {
    return (
      <div className="p-6">
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            {forbiddenMessage(settingsQ.error, 'constructora.settings', 'la configuración') ?? 'No se pudo cargar la configuración de la constructora.'}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!settings) return <div className="p-6 text-[13px] text-sage-600" role="status" aria-busy="true">Cargando…</div>;

  return (
    <div className="px-6 pb-16">
      <CurrencySection settings={settings} />
      <ExchangeRateSection />
      <SalesRulesSection settings={settings} />
      <PromiseSection settings={settings} />
      {can('constructora.projects.view') && <ProjectRulesSection />}
      {can('constructora.sales.view') && <SellersSection />}
      <PublicApiSection settings={settings} />
      <TeamSection settings={settings} />
      {can('cashbox.registers') && <BankAccountsSection />}
    </div>
  );
}

/** Configuración › Constructora: monedas y tasa, reglas de las ventas, promesa, proyectos, vendedores, API pública, equipo y cuentas de banco. */
export default function SettingsConstructoraPage() {
  return (
    <ConstructoraPage
      permission="constructora.settings"
      eyebrow="Configuración — sólo el dueño o un administrador"
      title="Constructora"
      description="La tasa de cambio, las reglas de las ventas, las comisiones y la conexión con la página web. Cada sección se guarda por separado."
    >
      <SettingsContent />
    </ConstructoraPage>
  );
}
