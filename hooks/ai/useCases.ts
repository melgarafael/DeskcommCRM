"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { ChamadoDaLista } from "@/lib/escalacao/chamados";

/** Espelha o CHECK de agent_cases.status (migration 0066, spec 15 §7). */
export type CaseStatus = "awaiting_human" | "awaiting_lead" | "resolved" | "escalated" | "cancelled";

/** 'guardrail_autofallback' = o caso foi aberto pelo sistema (spec 14) sem a IA pedir explicitamente. */
export type CaseSource = "agent" | "guardrail_autofallback";

/** Espelha o CHECK de agent_case_events.kind. */
export type CaseEventKind =
  | "opened"
  | "human_replied"
  | "lead_asked"
  | "lead_provided"
  | "lead_unresponsive"
  | "resolved"
  | "escalated"
  | "cancelled"
  // ⚠️ ESTE ESPELHO FICOU UM VALOR ATRÁS DO BANCO POR 192 MIGRATIONS:
  // `agent_noted` existe no CHECK desde a 0100 e em `CaseEventKind`
  // (`lib/agent-engine/agent/human-cases.ts`) desde então, e aqui não estava.
  // O sintoma é mudo: a linha do tempo mostra o rótulo genérico para o evento
  // que o agente escreveu, e `EVENT_LABEL` (que é tipado a partir DESTE union)
  // compilava sem ele. Entra junto de `alert_sent` (migration 0292), que é o
  // valor novo — corrigir os dois na mesma mudança é o que impede a terceira
  // divergência.
  | "agent_noted"
  | "alert_sent";

export type CaseActorKind = "agent" | "human" | "system" | "lead";

/** A ação que o humano toma ao responder um caso — POST .../reply. */
export type CaseHumanAction = "resolved" | "need_lead_info" | "escalate";

/**
 * O item da lista — DERIVADO do que a rota devolve, não redigitado ao lado dela.
 *
 * ⚠️ ESTA HERANÇA É A LIGAÇÃO DE COMPILAÇÃO QUE FALTAVA. `GET /api/v1/ai/cases`
 * devolve `listarChamados(...)`, cujo tipo é `ChamadoDaLista`; o cliente
 * declarava a mesma forma à mão, e as duas cópias divergiram em silêncio — um
 * campo novo entrou na consulta PostgREST e na interface daqui, e não entrou na
 * projeção `achatarContato`, que é quem monta o objeto de fato. Resultado: a
 * tela lia `undefined` e mostrava o rótulo genérico para todo caso, com
 * typecheck, lint e suíte verdes.
 *
 * Herdando, um campo que a rota não promete não existe aqui, e quem o ler para
 * de compilar em vez de ler `undefined` em produção.
 *
 * `status` é reapertado para a união: o servidor tipa `string` (ele espelha a
 * coluna), a tela precisa da união para indexar `STATUS_LABEL`. Estreitar é
 * permitido; alargar não seria.
 */
export interface CaseListItem extends ChamadoDaLista {
  status: CaseStatus;
}

export interface CaseListData {
  cases: CaseListItem[];
  open_count: number;
}

export interface CaseEvent {
  id: string;
  kind: CaseEventKind;
  actor_kind: CaseActorKind;
  actor_user_id: string | null;
  human_action: CaseHumanAction | null;
  body: string | null;
  /** `metadata.source` do evento: "whatsapp" quando a equipe respondeu pelo número de avisos. */
  source: string | null;
  /** `metadata.fora_da_fronteira`: "true" quando a resposta do cliente chegou fora do atendimento atual. */
  fora_da_fronteira?: string | null;
  created_at: string;
}

export interface CaseDetailData {
  id: string;
  title: string;
  summary: string;
  blocker: string;
  status: CaseStatus;
  source: CaseSource;
  opened_at: string;
  closed_at: string | null;
  conversation_id: string;
  contact_name: string | null;
  contact_phone: string | null;
  events: CaseEvent[];
}

/**
 * Lista de casos humanos (spec 15 §9). Polling 60s — casos nascem no worker.
 * O contador do menu busca a mesma chave antes de a página hidratar (ver `useConsultaDepoisDeMontar`).
 */
export function useCases(status: "open" | "resolved" = "open") {
  return useConsultaDepoisDeMontar(useQuery({
    queryKey: ["ai-cases", status],
    refetchInterval: 60_000,
    queryFn: () =>
      apiClient.get<{ data: CaseListData }>(`/api/v1/ai/cases?status=${status}`).then((r) => r.data),
  }), true);
}

export function useCase(id: string | null) {
  return useQuery({
    queryKey: ["ai-case", id],
    enabled: id !== null,
    refetchInterval: (query) =>
      query.state.error instanceof ApiError && query.state.error.status === 404 ? false : 60_000,
    queryFn: () =>
      apiClient
        .get<{ data: CaseDetailData }>(`/api/v1/ai/cases/${encodeURIComponent(id!)}`)
        .then((r) => r.data),
  });
}

export function useReplyCase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: CaseHumanAction; body: string }) =>
      apiClient
        .post<{ data: { status: CaseStatus; delivery?: "service_stale" } }>(`/api/v1/ai/cases/${id}/reply`, { action, body })
        .then((r) => r.data),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: ["ai-case", vars.id] });
      qc.invalidateQueries({ queryKey: ["ai-cases"] });
    },
  });
}

/**
 * Encerrar o caso SEM avisar o cliente (#3810) — rota própria, com a nota
 * obrigatória e nenhum envio. Separada de `useReplyCase` porque o corpo é
 * `{note}` e a ação não existe na matriz do `.../reply`: juntar as duas num
 * mutation só faria o cliente da API inventar um `action` que o servidor não
 * conhece.
 */
export function useCloseCaseWithoutReply() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) =>
      apiClient
        .post<{ data: { status: CaseStatus } }>(`/api/v1/ai/cases/${id}/close`, { note })
        .then((r) => r.data),
    onSettled: (_data, _err, vars) => {
      qc.invalidateQueries({ queryKey: ["ai-case", vars.id] });
      qc.invalidateQueries({ queryKey: ["ai-cases"] });
    },
  });
}
