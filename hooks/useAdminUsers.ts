"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AdminUserRow {
  user_id: string;
  organization_id: string;
  role: string;
  accepted_at: string | null;
  revoked_at: string | null;
  tenant_name: string;
  tenant_slug: string;
  email: string | null;
  full_name: string | null;
  last_sign_in_at: string | null;
  created_at: string;
}

export interface AdminUsersFilters {
  q?: string;
  tenant_id?: string;
  role?: "viewer" | "agent" | "manager" | "admin";
}

interface ListResponse {
  data: AdminUserRow[];
  meta?: {
    cursor?: string | null;
    has_more?: boolean;
    page: number;
    page_size: number;
    total: number;
    total_pages: number;
  };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export type AdminUsersOrder =
  "email" | "full_name" | "tenant_name" | "role" | "last_sign_in_at" | "status";

export function useAdminUsers(
  filters: AdminUsersFilters = {},
  pagina = 1,
  tamanho = 20,
  ordem?: AdminUsersOrder,
  direcao: "asc" | "desc" = "asc",
) {
  return useQuery({
    queryKey: ["admin", "users", filters, pagina, tamanho, ordem, direcao] as const,
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (filters.q) qs.set("q", filters.q);
      if (filters.tenant_id) qs.set("tenant_id", filters.tenant_id);
      if (filters.role) qs.set("role", filters.role);
      qs.set("page", String(pagina));
      qs.set("limit", String(tamanho));
      if (ordem) {
        qs.set("order_by", ordem);
        qs.set("order_dir", direcao);
      }
      return apiClient.get<ListResponse>(`/api/v1/admin/users?${qs.toString()}`);
    },
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}
