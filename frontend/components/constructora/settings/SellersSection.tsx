import { SettingsSection } from '@/components/constructora/settings/SettingsParts';
import Link from '@/lib/navigation/link';

/** Los vendedores ya no se editan aquí: tienen su pantalla en el menú de Constructora. */
export function SellersSection() {
  return (
    <SettingsSection
      id="cs-vendedores" eyebrow="07 · Comisiones" title="Vendedores"
      description="La lista de vendedores y la ficha de cada uno (tipo, documento, contacto y cuenta) están en Constructora › Vendedores."
    >
      <Link href="/constructora/sellers" className="cf-btn cf-btn--secondary">Ir a Vendedores</Link>
    </SettingsSection>
  );
}
