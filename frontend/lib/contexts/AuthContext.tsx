import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useRouter } from '@/lib/navigation';
import { authAPI } from '@/lib/api/auth';
import { esPaginaSinSesion } from '@/components/layout/public-pages';
import { User, Tenant, LoginCredentials, TenantLoginResponse, AuthResponse, TwoFactorLoginRequired } from '@/types';

interface AuthContextType {
  user: User | null;
  tenant: Tenant | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (credentials: LoginCredentials) => Promise<TenantLoginResponse | TwoFactorLoginRequired>;
  complete2FALogin: (code: string, tempToken: string, useBackupCode?: boolean) => Promise<AuthResponse>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  refreshTenant: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const router = useRouter();

  // Initialize auth state from localStorage
  const initializeAuth = useCallback(async () => {
    try {
      setIsLoading(true);

      // Páginas públicas que nunca usan la sesión (p. ej. /disponibilidad): sin peticiones ni tocar
      // los tokens guardados, para que un token viejo no cierre la sesión ni redirija al visitante.
      if (typeof window !== 'undefined' && esPaginaSinSesion(window.location.pathname)) {
        setUser(null);
        setTenant(null);
        setIsLoading(false);
        return;
      }

      // Check if we have a token
      if (!authAPI.isAuthenticated()) {
        setUser(null);
        setTenant(null);
        setIsLoading(false);
        return;
      }

      // Load user and tenant from localStorage first (for instant UI)
      const storedUser = authAPI.getStoredUser();
      const storedTenant = authAPI.getStoredTenant();

      if (storedUser && storedTenant) {
        setUser(storedUser);
        setTenant(storedTenant);
      }

      // Then fetch fresh data from API
      try {
        const freshUser = await authAPI.getProfile();
        setUser(freshUser);

        // Update localStorage with fresh data
        if (typeof window !== 'undefined') {
          localStorage.setItem('user', JSON.stringify(freshUser));
        }

        // El tenant guardado trae URLs de archivos firmadas que expiran (1 h):
        // se refresca al cargar la app, sin bloquear ni cerrar sesión si falla.
        import('@/lib/api/tenants')
          .then(({ tenantsAPI }) => tenantsAPI.getSettings())
          .then((freshTenant) => {
            // `tenantsAPI.Tenant` y `@/types` Tenant divergen (deuda previa, igual que en refreshTenant).
            setTenant(freshTenant as unknown as Tenant);
            if (typeof window !== 'undefined') {
              localStorage.setItem('tenant', JSON.stringify(freshTenant));
            }
          })
          .catch((tenantError) => console.error('Failed to refresh tenant:', tenantError));
      } catch (error) {
        console.error('Failed to fetch user profile:', error);
        // Sólo un rechazo de credenciales (401/403, ya sin refresh posible) cierra la
        // sesión. Un 429, un 5xx o la red caída son pasajeros: se sigue con el usuario
        // guardado. Cerrar aquí además manda el refresh a la lista negra en el backend.
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (status === 401 || status === 403 || !(storedUser && storedTenant)) {
          await handleLogout();
        }
      }
    } catch (error) {
      console.error('Error initializing auth:', error);
      setUser(null);
      setTenant(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    initializeAuth();
  }, [initializeAuth]);

  const handleLogin = async (credentials: LoginCredentials): Promise<TenantLoginResponse | TwoFactorLoginRequired> => {
    try {
      const response = await authAPI.login(credentials);

      // Check if 2FA is required
      if ('requires_2fa' in response && response.requires_2fa) {
        return response as TwoFactorLoginRequired;
      }

      // Normal login - set user and tenant
      const loginResponse = response as TenantLoginResponse;
      setUser(loginResponse.user);
      setTenant(loginResponse.tenant);

      return loginResponse;
    } catch (error) {
      throw error;
    }
  };

  const handle2FALogin = async (code: string, tempToken: string, useBackupCode: boolean = false): Promise<AuthResponse> => {
    try {
      const response = await authAPI.verify2FALogin(code, tempToken, useBackupCode);

      setUser(response.user);

      // Fetch tenant info since it might not be in 2FA response
      try {
        const { tenantsAPI } = await import('@/lib/api/tenants');
        const tenantData = await tenantsAPI.getSettings();
        setTenant(tenantData);

        if (typeof window !== 'undefined') {
          localStorage.setItem('tenant', JSON.stringify(tenantData));
        }
      } catch (tenantError) {
        console.error('Failed to fetch tenant after 2FA login:', tenantError);
      }

      return response;
    } catch (error) {
      throw error;
    }
  };

  const handleLogout = async () => {
    try {
      await authAPI.logout();
    } catch (error) {
      console.error('Error during logout:', error);
    } finally {
      setUser(null);
      setTenant(null);
      router.push('/login');
    }
  };

  const refreshUser = async () => {
    try {
      const freshUser = await authAPI.getProfile();
      setUser(freshUser);

      // Update localStorage
      if (typeof window !== 'undefined') {
        localStorage.setItem('user', JSON.stringify(freshUser));
      }
    } catch (error) {
      console.error('Failed to refresh user:', error);
      throw error;
    }
  };

  const refreshTenant = async () => {
    try {
      // Import tenantsAPI dynamically to avoid circular dependency
      const { tenantsAPI } = await import('@/lib/api/tenants');
      const freshTenant = await tenantsAPI.getSettings();
      setTenant(freshTenant);

      // Update localStorage
      if (typeof window !== 'undefined') {
        localStorage.setItem('tenant', JSON.stringify(freshTenant));
      }
    } catch (error) {
      console.error('Failed to refresh tenant:', error);
      throw error;
    }
  };

  const value: AuthContextType = {
    user,
    tenant,
    isAuthenticated: !!user,
    isLoading,
    login: handleLogin,
    complete2FALogin: handle2FALogin,
    logout: handleLogout,
    refreshUser,
    refreshTenant,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
}
