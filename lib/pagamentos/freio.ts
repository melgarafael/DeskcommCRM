/**
 * O FREIO DO AGENTE (desenho §11.1): a equipe cancelou várias cobranças que a IA
 * fez sozinha → o agente passa a só sugerir, até um administrador religar. Mora
 * fora da versão publicada: vale na conversa seguinte, sem publicar nada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { avisarSobreConta, resolverAvisoDaConta } from "./avisos";
import { COLUNAS_DA_COBRANCA, TABELA_DE_COBRANCAS, FalhaDaCobranca, pelaChaveDaEmpresa, type Cobranca } from "./cobranca";
import { calendarioDaEmpresa } from "./dia";

export const CANCELAMENTOS_QUE_FREIAM = 3;
export const JANELA_DO_FREIO_MS = 7 * 86_400_000;
const TITULO_DO_FREIO = "{agente} parou de cobrar sozinho";

/** Religado: o aviso antigo sai, senão o próximo freio acharia um igual aberto e ficaria mudo. */
export const encerrarAvisoDoFreio = (admin: SupabaseClient, organizationId: string, agente: string) =>
  resolverAvisoDaConta(admin, organizationId, { titulo: TITULO_DO_FREIO, valores: { agente } });

export async function agenteFreado(admin: SupabaseClient, organizationId: string, agentId: string): Promise<boolean> {
  const { data, error } = await admin.from("ai_agents").select("cobranca_freada_em").eq("organization_id", organizationId).eq("id", agentId).maybeSingle();
  // Falha fechada: na dúvida, a equipe confirma.
  if (error) throw new FalhaDaCobranca("freio do agente ilegível", error.code);
  return data === null || (data as { cobranca_freada_em: string | null }).cobranca_freada_em !== null;
}

/** O Pix da empresa não vence sozinho: cancelar depois do prazo é arrumar a lista, não reprovar o agente. */
const pelaChaveNoPrazo = (c: Cobranca, diaDe: (instante: Date) => string) => pelaChaveDaEmpresa(c) && c.vence_em !== null && c.cancelada_em !== null && diaDe(new Date(c.cancelada_em)) <= c.vence_em;
/** Só conta o que a IA cobrou sozinha, em conta de verdade: sugestão aprovada é decisão da pessoa, e quem experimenta cancela. */
const contaParaOFreio = (c: Cobranca, diaDe: (instante: Date) => string) =>
  c.origem === "ia" && c.criado_por_user_id === null && c.criado_por_agente_id !== null && (c.provedor_ref !== null || pelaChaveNoPrazo(c, diaDe)) && c.conta?.mode !== "teste";

/** Chamada depois que uma PESSOA cancelou. Nunca lança: a cobrança já foi cancelada. */
export async function pesarCancelamento(admin: SupabaseClient, c: Cobranca): Promise<void> {
  const agentId = c.criado_por_agente_id;
  if (agentId === null) return;
  try {
    const diaDe = await calendarioDaEmpresa(admin, c.organization_id);
    if (!contaParaOFreio(c, diaDe)) return;
    const { data } = await admin.from("ai_agents").select("name, cobranca_freada_em, cobranca_religada_em").eq("organization_id", c.organization_id).eq("id", agentId).maybeSingle();
    const agente = data as { name: string; cobranca_freada_em: string | null; cobranca_religada_em: string | null } | null;
    if (!agente || agente.cobranca_freada_em !== null) return;
    const desde = new Date(Math.max(Date.now() - JANELA_DO_FREIO_MS, agente.cobranca_religada_em ? Date.parse(agente.cobranca_religada_em) : 0)).toISOString();
    const { data: cancelamentos, error } = await admin
      .from(TABELA_DE_COBRANCAS)
      .select(COLUNAS_DA_COBRANCA)
      .eq("organization_id", c.organization_id)
      .eq("criado_por_agente_id", agentId)
      .is("criado_por_user_id", null)
      .not("cancelada_por_user_id", "is", null)
      .eq("status", "cancelada")
      .gte("cancelada_em", desde);
    if (error) throw new FalhaDaCobranca("cancelamentos ilegíveis", error.code);
    if (((cancelamentos ?? []) as unknown as Cobranca[]).filter((x) => contaParaOFreio(x, diaDe)).length < CANCELAMENTOS_QUE_FREIAM) return;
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
      titulo: TITULO_DO_FREIO,
      corpo: "A equipe cancelou {quantas} cobranças dele em 7 dias. Agora ele só sugere, e uma pessoa confirma. Quem administra pode deixar que ele volte a cobrar em Receber pagamentos.",
      valores: { agente: agente.name, quantas: CANCELAMENTOS_QUE_FREIAM },
    });
  } catch (e) {
    logger.error("pagamentos.freio_nao_avaliado", { organization_id: c.organization_id, agente_id: agentId, erro: e instanceof Error ? e.message : "desconhecido" });
  }
}
