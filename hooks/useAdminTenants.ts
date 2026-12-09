"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AdminTenantRow {
  id: string;
  slug: string;
  display_name: string;
  legal_name: string | null;
  cnpj: string | null;
  status: string;
  onboarded_at: string | null;
  suspended_at: string | null;
  /** `administrativa` | `cobranca` — a de cobrança não sai pela rota /reactivate. */
  suspended_kind: string | null;
  created_at: string;
  user_count: Array<{ count: number }> | null;
  conversations_count: Array<{ count: number }> | null;
}

export interface AdminTenantsFilters {
  q?: string;
  status?: "active" | "suspended" | "onboarding" | "redacted";
}

interface ListResponse {
  data: AdminTenantRow[];
  meta?: {
    cursor?: string | null;
    has_more?: boolean;
    page?: number;
    page_size?: number;
    total?: number;
    total_pages?: number;
  };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export type AdminTenantsOrder = "slug" | "display_name" | "created_at";

/**
 * TODOS os tenants, para preencher o SELETOR de filtro (não a tabela paginada).
 *
 * Antes estas duas telas usavam o hook infinito e nunca chamavam
 * `fetchNextPage`: o dropdown listava só os 30 primeiros tenants, e o resto não
 * existia para o filtro — buscar um usuário deles devolvia vazio. Aqui cada
 * página é percorrida até o cursor acabar, com teto defensivo contra cursor
 * que não anda.
 */
export function useAdminTenantsTodos() {
  return useQuery({
    queryKey: ["admin", "tenants", "todos"] as const,
    queryFn: async () => {
      const todos: AdminTenantRow[] = [];
      let cursor: string | undefined;
      for (let pagina = 0; pagina < 100; pagina += 1) {
        const qs = new URLSearchParams({ limit: "100" });
        if (cursor) qs.set("cursor", cursor);
        const res = await apiClient.get<ListResponse>(`/api/v1/admin/tenants?${qs.toString()}`);
        todos.push(...(res.data ?? []));
        const proximo = res.meta?.has_more ? (res.meta.cursor ?? null) : null;
        if (!proximo) break;
        cursor = proximo;
      }
      return todos;
    },
    staleTime: 30_000,
  });
}

export function useAdminTenantsPage(
  filters: AdminTenantsFilters = {},
  pagina = 1,
  tamanho = 20,
  ordem?: AdminTenantsOrder,
  direcao: "asc" | "desc" = "asc",
) {
  return useQuery({
    queryKey: ["admin", "tenants", "page", filters, pagina, tamanho, ordem, direcao] as const,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (filters.q) qs.set("q", filters.q);
      if (filters.status) qs.set("status", filters.status);
      qs.set("page", String(pagina));
      qs.set("limit", String(tamanho));
      if (ordem) {
        qs.set("order_by", ordem);
        qs.set("order_dir", direcao);
      }
      return apiClient.get<ListResponse>(`/api/v1/admin/tenants?${qs.toString()}`);
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
