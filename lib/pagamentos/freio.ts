/**
 * O FREIO DO AGENTE (desenho §11.1): a equipe cancelou várias cobranças que a IA
 * fez sozinha → o agente passa a só sugerir, até um administrador religar. Mora
 * fora da versão publicada: vale na conversa seguinte, sem publicar nada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { avisarSobreConta } from "./avisos";
import { TABELA_DE_COBRANCAS, FalhaDaCobranca, type Cobranca } from "./cobranca";

export const CANCELAMENTOS_QUE_FREIAM = 3;
export const JANELA_DO_FREIO_MS = 7 * 86_400_000;

export async function agenteFreado(admin: SupabaseClient, organizationId: string, agentId: string): Promise<boolean> {
  const { data, error } = await admin.from("ai_agents").select("cobranca_freada_em").eq("organization_id", organizationId).eq("id", agentId).maybeSingle();
  // Falha fechada: na dúvida, a equipe confirma.
  if (error) throw new FalhaDaCobranca("freio do agente ilegível", error.code);
  return data === null || (data as { cobranca_freada_em: string | null }).cobranca_freada_em !== null;
}

/** Só conta o que a IA cobrou sozinha: a sugestão que uma pessoa aprovou é decisão da pessoa. */
export const contaParaOFreio = (c: Cobranca) => c.origem === "ia" && c.criado_por_user_id === null && c.criado_por_agente_id !== null && c.provedor_ref !== null;

/** Chamada depois que uma PESSOA cancelou. Nunca lança: a cobrança já foi cancelada. */
export async function pesarCancelamento(admin: SupabaseClient, c: Cobranca): Promise<void> {
  if (!contaParaOFreio(c)) return;
  const agentId = c.criado_por_agente_id!;
  try {
    const { data } = await admin.from("ai_agents").select("name, cobranca_freada_em, cobranca_religada_em").eq("organization_id", c.organization_id).eq("id", agentId).maybeSingle();
    const agente = data as { name: string; cobranca_freada_em: string | null; cobranca_religada_em: string | null } | null;
    if (!agente || agente.cobranca_freada_em !== null) return;
    const desde = new Date(Math.max(Date.now() - JANELA_DO_FREIO_MS, agente.cobranca_religada_em ? Date.parse(agente.cobranca_religada_em) : 0)).toISOString();
    const { count, error } = await admin
      .from(TABELA_DE_COBRANCAS)
      .select("id", { count: "exact", head: true })
      .eq("organization_id", c.organization_id)
      .eq("criado_por_agente_id", agentId)
      .is("criado_por_user_id", null)
      .not("provedor_ref", "is", null)
      .not("cancelada_por_user_id", "is", null)
      .eq("status", "cancelada")
      .gte("cancelada_em", desde);
    if (error) throw new FalhaDaCobranca("cancelamentos ilegíveis", error.code);
    if ((count ?? 0) < CANCELAMENTOS_QUE_FREIAM) return;
    const { data: freado, error: erroDoFreio } = await admin
      .from("ai_agents")
      .update({ cobranca_freada_em: new Date().toISOString() })
      .eq("organization_id", c.organization_id)
      .eq("id", agentId)
      .is("cobranca_freada_em", null)
      .select("id")
      .maybeSingle();
    if (erroDoFreio) throw new FalhaDaCobranca("freio não gravado", erroDoFreio.code);
    if (!freado) return;
    await avisarSobreConta(admin, c.organization_id, {
      titulo: "{agente} parou de cobrar sozinho",
      corpo: "A equipe cancelou {quantas} cobranças dele em 7 dias. Agora ele só sugere, e uma pessoa confirma. Quem administra pode deixar que ele volte a cobrar em Receber pagamentos.",
      valores: { agente: agente.name, quantas: CANCELAMENTOS_QUE_FREIAM },
    });
  } catch (e) {
    logger.error("pagamentos.freio_nao_avaliado", { organization_id: c.organization_id, agente_id: agentId, erro: e instanceof Error ? e.message : "desconhecido" });
  }
}
