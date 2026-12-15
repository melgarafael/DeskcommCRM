/**
 * A MARCA DOS EFEITOS de uma mensagem recebida pelo canal oficial (#6301).
 *
 * Gravar a mensagem e rodar o que vem depois dela (carimbo da conversa, opt-out,
 * negócio, despacho do agente) são passos separados. Se o processo morre entre
 * eles, a reentrega da Meta bate no `23505` da mensagem e nada mais roda. A
 * tabela `efeitos_da_entrada` (migration 9725) guarda, por mensagem, se alguém
 * COMEÇOU os efeitos e se TERMINOU:
 *
 *   sem linha          → ninguém começou: rodar tudo é seguro;
 *   linha sem fim      → alguém começou e não se sabe até onde foi. Repetir não
 *                        é seguro (a nota de satisfação viraria negócio, por
 *                        exemplo: a segunda leitura não acha mais o pedido em
 *                        `aguardando`). Só o que aguenta repetir roda, e a
 *                        equipe é avisada;
 *   linha com fim      → terminou.
 *
 * O INSERT é a reivindicação: duas entregas (ou a entrega e o reprocessamento)
 * não rodam os efeitos da mesma mensagem, porque só uma passa sem `23505`.
 *
 * Por que não `ai_agent.dispatch_requested` como marca, como a retomada do outro
 * canal: várias mensagens nunca pedem o despacho de propósito (a nota da
 * pesquisa, contato pessoal, desvio de módulo), e para elas essa régua sempre
 * mandaria rodar de novo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

export type MarcaDosEfeitos = "nenhuma" | "iniciada" | "concluida";

/** `true` = esta chamada reivindicou; `false` = outro processo já tinha começado. Lança se o banco falhar. */
export async function reivindicarEfeitos(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
): Promise<boolean> {
  const { error } = await admin
    .from("efeitos_da_entrada")
    .insert({ message_id: messageId, organization_id: organizationId });
  if (!error) return true;
  if (error.code === "23505") return false;
  throw new Error(`efeitos_da_entrada: ${error.code ?? "sem_codigo"} ${error.message}`, { cause: error });
}

/**
 * Os efeitos terminaram. Falha aqui não desfaz nada: a linha fica sem fim, e o
 * reprocessamento a trata como "começou e não terminou" (aviso a mais, nenhum
 * efeito repetido), que é o lado certo do erro.
 */
export async function concluirEfeitos(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
): Promise<boolean> {
  try {
    const { error } = await admin
      .from("efeitos_da_entrada")
      .update({ concluido_em: new Date().toISOString() })
      .eq("organization_id", organizationId)
      .eq("message_id", messageId);
    if (!error) return true;
    logger.warn("[meta.ingest] fim dos efeitos não gravado", {
      organization_id: organizationId,
      message_id: messageId,
      detail: error.message.slice(0, 160),
    });
  } catch (err) {
    logger.warn("[meta.ingest] fim dos efeitos não gravado", {
      organization_id: organizationId,
      message_id: messageId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
  return false;
}

/** Lança se a leitura falhar: sem saber, o reprocessamento não decide. */
export async function marcaDosEfeitos(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
): Promise<MarcaDosEfeitos> {
  const { data, error } = await admin
    .from("efeitos_da_entrada")
    .select("concluido_em")
    .eq("organization_id", organizationId)
    .eq("message_id", messageId)
    .maybeSingle();
  if (error) throw new Error(`efeitos_da_entrada: ${error.message}`, { cause: error });
  if (!data) return "nenhuma";
  return (data as { concluido_em: string | null }).concluido_em ? "concluida" : "iniciada";
}

/** Apaga as marcas mais velhas que `antes`: passada a janela do reprocessamento, ninguém mais as lê. */
export async function podarMarcasDosEfeitos(admin: SupabaseClient, antes: string): Promise<void> {
  // A poda nunca derruba a rodada: a marca velha que sobrar só ocupa espaço.
  try {
    const { error } = await admin.from("efeitos_da_entrada").delete().lt("iniciado_em", antes);
    if (error) {
      logger.warn("[meta.replay] poda das marcas dos efeitos falhou", { detail: error.message.slice(0, 160) });
    }
  } catch (err) {
    logger.warn("[meta.replay] poda das marcas dos efeitos falhou", {
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}
