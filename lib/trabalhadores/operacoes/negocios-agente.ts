import { createSupabaseFollowupGateDb } from "@/lib/followup/agent-followup-gate";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

import type { CtxOperacao } from "./tipos";

/** Agente no ar que escreve por esta sequência, com os números e os funis que atende. */
export interface AgenteDaSequencia {
  id: string;
  canais: readonly string[];
  /** Lista vazia: atende todos os funis. */
  funis: readonly string[];
}

/** Quem pode escrever por esta sequência agora. Pausado ou arquivado não escreve. O menor id vem primeiro. */
export async function lerAgentesDaSequencia(ctx: Pick<CtxOperacao, "admin" | "orgId">, fluxoId: string): Promise<AgenteDaSequencia[]> {
  const usam = (await createSupabaseFollowupGateDb(ctx.admin).loadEnabledPublishedFollowupAgents(ctx.orgId)).filter((a) =>
    a.pointerIds.includes(fluxoId),
  );
  const ids = usam.map((a) => a.agentId);
  const [vivos, versoes] = await Promise.all([
    buscaEmLotes<{ id: string }>(ids, (lote) =>
      ctx.admin.from("ai_agents").select("id").eq("organization_id", ctx.orgId).is("archived_at", null).is("paused_at", null).in("id", lote),
    ),
    buscaEmLotes<{ agent_id: string; pipeline_ids: string[] | null }>(ids, (lote) =>
      ctx.admin.from("ai_agent_versions").select("agent_id, pipeline_ids").eq("organization_id", ctx.orgId).eq("status", "published").in("agent_id", lote),
    ),
  ]);
  const erro = vivos.error ?? versoes.error;
  if (erro) throw new Error(`agentes da sequência: ${erro.message}`);
  const funis = new Map(versoes.data.map((v) => [v.agent_id, v.pipeline_ids ?? []]));
  const noAr = new Set(vivos.data.map((a) => a.id));
  return usam
    .filter((a) => noAr.has(a.agentId))
    .map((a) => ({ id: a.agentId, canais: a.channelSessionIds ?? [], funis: funis.get(a.agentId) ?? [] }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

export const atende = (a: AgenteDaSequencia, canal: string | null, funil: string): boolean =>
  (canal === null || a.canais.includes(canal)) && (a.funis.length === 0 || a.funis.includes(funil));

/** O número por onde se escreve a quem ainda não tem conversa: o mesmo que `fn_service_begin` escolhe. */
export async function numeroParaConversaNova(ctx: Pick<CtxOperacao, "admin" | "orgId">): Promise<string | null> {
  const { data, error } = await ctx.admin
    .from("channel_sessions")
    .select("id, status")
    .eq("organization_id", ctx.orgId)
    .is("archived_at", null)
    .order("created_at", { ascending: true });
  if (error) throw new Error(`channel_sessions: ${error.message}`);
  const linhas = (data ?? []) as Array<{ id: string; status: string }>;
  return (linhas.find((c) => c.status === "WORKING") ?? linhas[0])?.id ?? null;
}
