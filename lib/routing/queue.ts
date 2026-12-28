/**
 * Snapshot da fila de atendimento por org (G6-01, crm_get_queue_status).
 *
 * "Fila" canônica = conversas SEM dono e status='open' (mesma definição do badge
 * `unassigned` em /conversations/counts e da aba fila do InboxLayout — o número
 * que o manager vê é o mesmo). Read-only; org-scoping explícita em toda query.
 *
 * ─── A espera é `awaiting_since`, a mesma da lista (issue #990) ──────────────
 *
 * A régua era `last_inbound_at`, que é reescrita a cada mensagem do cliente
 * (`fn_mark_conversation_message`, migration 0267) — o cliente que insiste
 * reiniciava a própria espera. Aqui isso tinha uma consequência própria: o
 * `avg_wait_seconds` que o gerente lê no painel caía quando alguém voltava a
 * escrever, ou seja, o painel dizia que a fila estava MELHORANDO exatamente no
 * momento em que o cliente mais estava esperando.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { orgTemAutomatico } from "@/lib/ai/agents/org-tem-automatico";
import { ORDEM_DA_ESPERA, comandosDaFila } from "@/lib/inbox/comando-da-conversa";

import { loadEligibleAttendants } from "./eligibles";

/**
 * Payload do crm_get_queue_status:
 * - queue_size: nº de conversas na fila (unassigned ∧ status='open').
 * - avg_wait_seconds: média de (now − awaiting_since) das conversas na fila, em
 *   segundos, arredondada. 0 quando a fila está vazia; conversa sem
 *   awaiting_since conta como espera 0.
 * - online_eligible_count: atendentes elegíveis AGORA (disponível ∧ horário ∧
 *   com folga de capacidade) — quem pode puxar da fila neste instante.
 */
export interface QueueStatus {
  queue_size: number;
  avg_wait_seconds: number;
  online_eligible_count: number;
}

export async function getQueueStatus(
  supabase: SupabaseClient,
  organizationId: string,
  now: Date,
  somenteComerciais = false,
): Promise<QueueStatus> {
  const naFila = comandosDaFila(await orgTemAutomatico(supabase, organizationId));
  const tabela = supabase.from("conversations");
  const consulta = (somenteComerciais
    ? tabela.select("awaiting_since,contacts:contacts!contact_id!inner(is_personal)")
    : tabela.select("awaiting_since"))
    .eq("organization_id", organizationId)
    .in("comando_da_conversa", naFila);
  if (somenteComerciais) consulta.eq("contacts.organization_id", organizationId)
    .eq("contacts.is_personal", false).eq("contacts.is_anonymized", false)
    .is("contacts.is_merged_into", null).eq("is_group", false);
  const { data: queueRows, error } = await consulta;
  // Leitura que não respondeu sobe para quem chamou: fila vazia é a leitura que voltou sem linha.
  if (error) throw error;

  const rows = (queueRows ?? []) as Array<{ awaiting_since: string | null }>;
  const queueSize = rows.length;

  let totalWaitMs = 0;
  for (const r of rows) {
    if (r.awaiting_since) {
      const waited = now.getTime() - new Date(r.awaiting_since).getTime();
      if (waited > 0) totalWaitMs += waited;
    }
  }
  const avgWaitSeconds = queueSize === 0 ? 0 : Math.round(totalWaitMs / queueSize / 1000);

  const eligibles = await loadEligibleAttendants(supabase, organizationId, now, { kind: "organization_summary" });

  return {
    queue_size: queueSize,
    avg_wait_seconds: avgWaitSeconds,
    online_eligible_count: eligibles.length,
  };
}

/**
 * Mapa id→posição (1-based) da fila de atendimento, na MESMA fonte e ordenação
 * que o inbox vê (G5-03 / gov-5d): sem dono ∧ status='open', ordenado por
 * `ORDEM_DA_ESPERA` — `awaiting_since` ASC (nulls last), tiebreak id ASC. O
 * número que a tool MCP devolve é EXATAMENTE o índice desta lista — bate com a
 * posição da fila do atendente. Uma query só (a fila é limitada) — evita N+1 numa
 * listagem.
 */
export async function getQueuePositions(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<Map<string, number>> {
  const naFila = comandosDaFila(await orgTemAutomatico(supabase, organizationId));
  const { data, error } = await supabase
    .from("conversations")
    .select("id")
    .eq("organization_id", organizationId)
    .in("comando_da_conversa", naFila)
    .order(ORDEM_DA_ESPERA.coluna, ORDEM_DA_ESPERA.opcoes)
    .order("id", { ascending: true });
  // Leitura que não respondeu sobe para quem chamou: mapa vazio é a fila sem conversa.
  if (error) throw error;

  const rows = (data ?? []) as Array<{ id: string }>;
  const map = new Map<string, number>();
  rows.forEach((r, i) => map.set(r.id, i + 1));
  return map;
}

/**
 * Posição de uma conversa na fila de espera humana (handoff v2 fallback).
 * Conta as conversas sem dono aguardando (status open|pending) cujo
 * `awaiting_since` é ≤ ao da conversa alvo — 1-based, incluindo ela mesma
 * (o mais antigo aguardando = posição 1). `awaiting_since` ausente ⇒ usa `now`
 * (recém-chegada, vai ao fim).
 *
 * O referencial tem de ser o MESMO que ordena a lista (`ORDEM_DA_ESPERA`): com
 * `last_inbound_at` aqui, o cliente que insistia ouvia uma posição contada por
 * outro relógio que o da fila que o atendente vê (#990).
 */
export async function getQueuePosition(
  supabase: SupabaseClient,
  organizationId: string,
  awaitingSince: string | null,
  now: Date,
): Promise<number> {
  const naFila = comandosDaFila(await orgTemAutomatico(supabase, organizationId));
  const ref = awaitingSince ?? now.toISOString();
  const { count, error } = await supabase
    .from("conversations")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .in("comando_da_conversa", naFila)
    .lte("awaiting_since", ref);
  // Leitura que não respondeu sobe para quem chamou: posição 1 é a da conversa que espera há mais tempo.
  if (error) throw error;
  return count ?? 1;
}
