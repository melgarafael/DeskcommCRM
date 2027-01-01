"use client";
import { useInfiniteQuery, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AdminConversationRow {
  id: string;
  organization_id: string;
  contact_id: string | null;
  channel: string;
  status: string;
  last_inbound_at: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count_for_assignee: number;
  created_at: string;
  organizations: { display_name: string; slug: string } | null;
  contacts: { name: string | null; phone_number: string | null } | null;
}

export interface AdminInboxFilters {
  q?: string;
  status?: "pending" | "open" | "resolved";
  tenant_id?: string;
}

export interface ListResponse {
  data: AdminConversationRow[];
  meta?: { cursor?: string | null; has_more?: boolean };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

function buscarPagina(filters: AdminInboxFilters, cursor?: string): Promise<ListResponse> {
  const qs = new URLSearchParams();
  if (filters.q) qs.set("q", filters.q);
  if (filters.status) qs.set("status", filters.status);
  if (filters.tenant_id) qs.set("tenant_id", filters.tenant_id);
  if (cursor) qs.set("cursor", cursor);
  qs.set("limit", "30");
  return apiClient.get<ListResponse>(`/api/v1/admin/inbox/conversations?${qs.toString()}`);
}

const chaveDaLista = (filters: AdminInboxFilters) => ["admin", "inbox", filters] as const;

/**
 * Põe o topo novo por cima do que já está carregado.
 *
 * As linhas que saíram do topo continuam na página 1, e o cursor dela não muda:
 * trocar a página inteira deixaria um buraco entre ela e a página 2, que foi
 * buscada com o cursor antigo.
 */
export function comTopoNovo(
  atual: InfiniteData<ListResponse, string | undefined>,
  topo: ListResponse,
): InfiniteData<ListResponse, string | undefined> {
  const primeira = atual.pages[0];
  if (!primeira) return atual;
  const novos = new Set(topo.data.map((r) => r.id));
  const semRepetir = (p: ListResponse) => ({ ...p, data: p.data.filter((r) => !novos.has(r.id)) });
  return {
    ...atual,
    pages: [
      { ...primeira, data: [...topo.data, ...semRepetir(primeira).data] },
      ...atual.pages.slice(1).map(semRepetir),
    ],
  };
}

/** Relê só a primeira página, qualquer que seja o tanto já carregado. */
export async function atualizarTopoDoInbox(
  qc: QueryClient,
  filters: AdminInboxFilters,
): Promise<void> {
  const topo = await buscarPagina(filters);
  qc.setQueryData<InfiniteData<ListResponse, string | undefined>>(chaveDaLista(filters), (atual) =>
    atual ? comTopoNovo(atual, topo) : atual,
  );
}

export function useAdminInbox(filters: AdminInboxFilters = {}) {
  return useInfiniteQuery({
    queryKey: chaveDaLista(filters),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => buscarPagina(filters, pageParam),
    getNextPageParam: (last) =>
      last.meta?.has_more && last.meta.cursor ? last.meta.cursor : undefined,
    staleTime: 10_000,
  });
}
