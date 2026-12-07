import React, { createContext, useContext, useState, useEffect } from 'react';
import { getApiUrl } from '../api/client';

interface TenantConfig {
  currency: string;
  currency_symbol: string;
  decimal_places: number;
  company_name: string;
}

interface ConfigContextType {
  config: TenantConfig;
  isLoading: boolean;
  /** `true` mientras se muestran los valores por omisión (la petición falló o no trajo `company_name`). */
  isDefault: boolean;
}

export const defaultConfig: TenantConfig = {
  currency: 'DOP',
  currency_symbol: 'RD$',
  decimal_places: 2,
  company_name: 'CrediFlux',
};

const ConfigContext = createContext<ConfigContextType>({
  config: defaultConfig,
  isLoading: true,
  isDefault: true,
});

export function ConfigProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<TenantConfig>(defaultConfig);
  const [isLoading, setIsLoading] = useState(true);
  const [isDefault, setIsDefault] = useState(true);

  useEffect(() => {
    const fetchConfig = async () => {
      try {
        const apiUrl = getApiUrl();
        const response = await fetch(`${apiUrl}/api/config/`);

        if (response.ok) {
          const data = await response.json();
          setConfig(data);
          setIsDefault(!data?.company_name);
        }
      } catch (error) {
        console.error('Error fetching tenant config:', error);
        // Keep default config on error
      } finally {
        setIsLoading(false);
      }
    };

    fetchConfig();
  }, []);

  return (
    <ConfigContext.Provider value={{ config, isLoading, isDefault }}>
      {children}
    </ConfigContext.Provider>
  );
}

export function useConfig() {
  const context = useContext(ConfigContext);
  if (context === undefined) {
    throw new Error('useConfig must be used within a ConfigProvider');
  }
  return context;
}
