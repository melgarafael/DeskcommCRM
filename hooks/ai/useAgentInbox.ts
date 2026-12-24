"use client";
import { usePermission } from "@/hooks/auth/AuthProvider";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { apiClient } from "@/lib/api/client";
import type { AgentInboxSeverity } from "@/lib/ai/agent-inbox-copy";
import type { DestinoDoAviso } from "@/lib/ai/inbox-destino";

export interface AgentInboxItem {
  id: string;
  kind: string;
  severity: AgentInboxSeverity;
  title: string;
  body: string | null;
  ref_kind: string | null;
  ref_id: string | null;
  status: "open" | "ack" | "resolved";
  created_at: string;
  destination: DestinoDoAviso;
  /** Negócio do aviso (tarefa e conversa incluídas), resolvido pela rota — #5351. */
  negocio_id?: string | null;
  /** Só nos avisos da cobrança, e só para quem administra: o link que paga em um clique. */
  link_de_pagamento?: string | null;
}

export interface AgentInboxData {
  items: AgentInboxItem[];
  open_count: number;
  /** Há mais abertos do que os examinados: a contagem é um piso. */
  open_count_parcial?: boolean;
  /** Ainda há avisos mais antigos por examinar (peça com um `alcance` maior). */
  mais_antigos?: boolean;
}

/**
 * Central de avisos do runtime (F1). Polling 30s — avisos nascem no worker.
 *
 * `podeConsultar` sai JUNTO do resultado, e de propósito: é o MESMO booleano que
 * habilita a consulta (`enabled`) e é ele que a tela usa para decidir o que
 * escrever quando os dados não vêm. Devolvê-lo separado — a tela perguntando a
 * permissão por conta própria — permitiria os dois discordarem, e a contradição
 * é o defeito da #3147: consulta desabilitada, lista sem dado e a tela
 * imprimindo "Nenhum aviso em aberto" para quem não pode ver aviso nenhum.
 */
export function useAgentInbox(status: "open" | "resolved" = "open", alcance = 1) {
  const podeConsultar = usePermission("ai.inbox.view");
  // A casca busca os avisos antes de a página hidratar (ver `useConsultaDepoisDeMontar`).
  const consulta = useConsultaDepoisDeMontar(useQuery({
    enabled: podeConsultar,
    queryKey: alcance > 1 ? ["agent-inbox", status, alcance] : ["agent-inbox", status],
    // 30 s: é esta leitura que toca o som da etapa que avisa e do pedido de
    // pessoa (`useSonsDaCentral`) — um minuto de atraso num pedido de pessoa pesa.
    refetchInterval: 30_000,
    queryFn: () =>
      apiClient
        .get<{ data: AgentInboxData }>(`/api/v1/ai/inbox?status=${status}${alcance > 1 ? `&alcance=${alcance}` : ""}`)
        .then((r) => r.data),
  }), podeConsultar);
  return { ...consulta, podeConsultar };
}

export function useUpdateInboxItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: "open" | "resolved" }) =>
      apiClient.patch(`/api/v1/ai/inbox/${id}`, { status }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["agent-inbox"] }),
  });
}

/**
 * Doc 301 = B: dispara o que a automação segurou porque a IA mexeu no modo
 * assistido. O servidor fecha o aviso no mesmo ato (é a trava contra disparo em
 * dobro), e o reabre quando nada saiu.
 */
export function useDispararAcoesParadas() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => apiClient.post(`/api/v1/automation-rules/runs/${runId}/disparar`, {}),
    onSettled: () => qc.invalidateQueries({ queryKey: ["agent-inbox"] }),
  });
}

/**
 * Resolve TODOS os avisos abertos da organização de uma vez.
 *
 * Não recebe ids: quem decide o conjunto é o servidor, a partir da org do
 * cookie. Mandar a lista da tela seria pior — a tela carrega no máximo 50, e
 * "marcar todos" com 144 abertos precisa alcançar os 144.
 */
export function useResolveAllInboxItems() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.post<{ data: { resolved_count: number } }>(
      "/api/v1/ai/inbox/resolve-all",
      {},
    ),
    onSettled: () => qc.invalidateQueries({ queryKey: ["agent-inbox"] }),
  });
}
