import { apiClient } from './client';

/** Rol de la financiera (GET /api/users/roles/). `default_permissions` es null en roles propios. */
export interface Role {
  key: string;
  name: string;
  description: string;
  is_system: boolean;
  permissions: string[];
  default_permissions: string[] | null;
  is_modified: boolean;
  user_count: number;
}

export interface RoleInput {
  name: string;
  description: string;
  permissions: string[];
}

const base = '/api/users/roles';

export const rolesAPI = {
  list(): Promise<Role[]> {
    return apiClient.get<Role[]>(`${base}/`);
  },
  get(key: string): Promise<Role> {
    return apiClient.get<Role>(`${base}/${encodeURIComponent(key)}/`);
  },
  create(data: RoleInput): Promise<Role> {
    return apiClient.post<Role>(`${base}/`, data);
  },
  update(key: string, data: Partial<RoleInput>): Promise<Role> {
    return apiClient.patch<Role>(`${base}/${encodeURIComponent(key)}/`, data);
  },
  /** Devuelve un rol de sistema a sus permisos de fábrica. */
  reset(key: string): Promise<Role> {
    return apiClient.post<Role>(`${base}/${encodeURIComponent(key)}/reset/`);
  },
  /** Borra un rol propio; si tiene usuarios hay que pasar `reassignTo` (409 si no). */
  remove(key: string, reassignTo?: string): Promise<void> {
    const q = reassignTo ? `?reassign_to=${encodeURIComponent(reassignTo)}` : '';
    return apiClient.delete<void>(`${base}/${encodeURIComponent(key)}/${q}`);
  },
};
