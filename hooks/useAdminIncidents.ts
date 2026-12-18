"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type IncidentSeverity = "info" | "warning" | "critical";
export type IncidentStatus = "open" | "acknowledged" | "resolved";

export interface AdminIncidentRow {
  id: string;
  organization_id: string | null;
  type: string;
  severity: IncidentSeverity;
  payload: Record<string, unknown>;
  status: IncidentStatus;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
  tenant_name: string | null;
  tenant_slug: string | null;
}

export interface AdminIncidentsFilters {
  status?: IncidentStatus;
  severity?: IncidentSeverity;
  tenant_id?: string;
}

interface ListResponse {
  data: AdminIncidentRow[];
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

export type IncidentOrder = "created_at" | "type" | "severity";
export function useAdminIncidents(
  filters: AdminIncidentsFilters = {},
  pagina = 1,
  tamanho = 20,
  ordem?: IncidentOrder,
  direcao: "asc" | "desc" = "asc",
) {
  return useQuery({
    queryKey: ["admin", "incidents", filters, pagina, tamanho, ordem, direcao] as const,
    queryFn: async () => {
      const qs = new URLSearchParams();
      qs.set("status", filters.status ?? "open");
      if (filters.severity) qs.set("severity", filters.severity);
      if (filters.tenant_id) qs.set("tenant_id", filters.tenant_id);
      qs.set("page", String(pagina));
      qs.set("limit", String(tamanho));
      if (ordem) {
        qs.set("order_by", ordem);
        qs.set("order_dir", direcao);
      }
      return apiClient.get<ListResponse>(`/api/v1/admin/incidents?${qs.toString()}`);
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}
