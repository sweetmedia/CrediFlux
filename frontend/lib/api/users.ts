import { apiClient } from './client';
import { PaginatedResponse } from '@/types';

export interface User {
  id: number;
  email: string;
  username: string;
  first_name: string;
  last_name: string;
  full_name: string;
  phone?: string;
  role: string;
  /** Nombre del rol en la financiera; el dueño sale como «Dueño». */
  role_name?: string;
  is_2fa_enabled?: boolean;
  job_title?: string;
  department?: string;
  is_active: boolean;
  is_tenant_owner: boolean;
  is_staff: boolean;
  email_verified: boolean;
  created_at: string;
  updated_at: string;
  last_login_at?: string;
  /** ¿Puede quien consulta gestionarlo (editar, desactivar, restablecer clave)? Lo decide el servidor. */
  can_manage: boolean;
}

export interface CreateUserData {
  email: string;
  username?: string;
  first_name: string;
  last_name: string;
  phone?: string;
  password: string;
  role?: string;
  job_title?: string;
  department?: string;
}

export interface UpdateUserData {
  first_name?: string;
  last_name?: string;
  phone?: string;
  role?: string;
  job_title?: string;
  department?: string;
  is_active?: boolean;
}

/** GET /api/users/team/: paginado + cupo de usuarios activos. */
export type TeamList = PaginatedResponse<User> & { activos: number; max_users: number | null };

export interface TeamParams {
  page?: number;
  page_size?: number;
  search?: string;
  role?: string;
  is_active?: boolean;
  /** `nombre` (defecto), `rol`, `last_login_at`, `created_at`; `-` invierte. */
  ordering?: string;
}

export const usersAPI = {
  // Get all team members
  async getTeamMembers(params?: TeamParams): Promise<TeamList> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
          queryParams.append(key, String(value));
        }
      });
    }
    return apiClient.get<TeamList>(
      `/api/users/team/?${queryParams.toString()}`
    );
  },

  // Get team member by ID
  async getTeamMember(id: string): Promise<User> {
    return apiClient.get<User>(`/api/users/team/${id}/`);
  },

  // Create new team member
  async createTeamMember(data: CreateUserData): Promise<User> {
    return apiClient.post<User>('/api/users/team/create/', data);
  },

  /** Cambia sólo los campos enviados (PATCH, team.edit; `role` además pide team.assign_roles). */
  async updateTeamMember(id: string, data: UpdateUserData): Promise<User> {
    return apiClient.patch<User>(`/api/users/team/${id}/`, data);
  },

  // Deactivate team member
  async deleteTeamMember(id: string): Promise<void> {
    return apiClient.delete(`/api/users/team/${id}/`);
  },

  /** Fija una contraseña temporal (cierra las sesiones del usuario); 204. */
  async setTeamMemberPassword(id: number | string, password: string): Promise<void> {
    return apiClient.post(`/api/users/team/${id}/set-password/`, { password });
  },

  // Get current user profile
  async getProfile(): Promise<User> {
    return apiClient.get<User>('/api/users/profile/');
  },

  // Update current user profile
  async updateProfile(data: Partial<User>): Promise<User> {
    return apiClient.put<User>('/api/users/profile/update/', data);
  },

  // Change password
  async changePassword(data: {
    current_password: string;
    new_password: string;
    confirm_password: string;
  }): Promise<void> {
    return apiClient.post('/api/users/profile/change-password/', data);
  },
};
