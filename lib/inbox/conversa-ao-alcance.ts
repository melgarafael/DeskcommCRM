/**
 * QUEM PEDE ALCANÇA ESTA CONVERSA?
 *
 * O ponto único das rotas que recebem o id de uma conversa ou de uma mensagem. A
 * resposta soma duas réguas:
 *
 *  - a do BANCO, pelo cliente que a rota usa: na sessão, a RLS de `conversations`
 *    (modo de visibilidade, dono, participante, fila); no token, a organização;
 *  - a do CONTATO PESSOAL (`podeVerPessoal`): só quem o marcou o alcança.
 *
 * Fora do alcance e inexistente têm a mesma resposta, 404.
 *
 * A marca é lida pelos campos calculados de `conversations` (migration 9765), e não
 * pelo embed da ficha: eles respondem mesmo quando a ficha não está à vista de quem
 * pede.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { fail } from "@/lib/api/wrappers";
import { COLUNAS_DA_MARCA, marcaPermite } from "@/lib/inbox/pessoal";
import { logger } from "@/lib/logger";

export interface QuemPede {
  organizationId: string;
  actor: Actor;
}

interface Saida {
  requestId: string;
  t?: (texto: string) => string;
}

/** Id que não tem forma de uuid não aponta para linha nenhuma. */
const ID_SEM_FORMA = "22P02";

/**
 * `null` = pode seguir; `Response` = devolva-a. Chame ANTES de qualquer leitura ou
 * efeito, com o MESMO cliente que a rota usa.
 */
export async function conversaForaDoAlcance(
  db: SupabaseClient,
  quem: QuemPede,
  conversationId: string,
  { requestId, t = (texto) => texto }: Saida,
): Promise<Response | null> {
  const { data, error } = await db
    .from("conversations")
    .select(`id, ${COLUNAS_DA_MARCA}`)
    .eq("id", conversationId)
    .eq("organization_id", quem.organizationId)
    .maybeSingle();
  if (error && error.code !== ID_SEM_FORMA) {
    logger.error("[conversa-ao-alcance] leitura falhou", {
      requestId,
      organization_id: quem.organizationId,
      codigo: error.code ?? null,
    });
    return fail("internal_error", t("Não foi possível ler a conversa."), 500, { requestId });
  }
  if (!data || !marcaPermite(quem.actor, data)) {
    return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
  }
  return null;
}

/**
 * Quem está na sessão pode ABRIR esta conversa? Sim quando a enxerga, e quando ela é
 * nova: sem dono e sem mensagem do cliente, que é a que o claim entrega a quem a abre
 * (`fn_conversation_assign`, #3479). `admin` lê só esses dois fatos; quem responde pela
 * visibilidade é a sessão.
 */
export async function podeAbrirConversa(
  sessao: SupabaseClient,
  admin: SupabaseClient,
  quem: QuemPede,
  conversationId: string,
  requestId: string,
): Promise<boolean> {
  const fora = await conversaForaDoAlcance(sessao, quem, conversationId, { requestId });
  if (!fora) return true;
  if (fora.status !== 404) throw new Error("conversation_read_failed");
  const semDono = await admin
    .from("conversations")
    .select("id")
    .eq("organization_id", quem.organizationId)
    .eq("id", conversationId)
    .is("assigned_to_user_id", null)
    .maybeSingle();
  if (semDono.error) throw new Error(semDono.error.message);
  if (!semDono.data) return false;
  const recebida = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", quem.organizationId)
    .eq("conversation_id", conversationId)
    .eq("direction", "inbound")
    .limit(1)
    .maybeSingle();
  if (recebida.error) throw new Error(recebida.error.message);
  return !recebida.data;
}

/**
 * A mesma pergunta quando o que a rota recebe é o id de algo LIGADO a uma conversa.
 * Fora do alcance e inexistente têm a mesma frase, a de quem não achou a linha
 * (`naoEncontrado`, já no idioma de quem pede).
 */
async function ligadoForaDoAlcance(
  tabela: "messages" | "agent_cases",
  naoEncontrado: string,
  db: SupabaseClient,
  quem: QuemPede,
  id: string,
  { requestId, t = (texto) => texto }: Saida,
): Promise<Response | null> {
  const { data, error } = await db
    .from(tabela)
    .select("conversation_id")
    .eq("id", id)
    .eq("organization_id", quem.organizationId)
    .maybeSingle();
  if (error && error.code !== ID_SEM_FORMA) {
    logger.error("[conversa-ao-alcance] leitura falhou", {
      requestId,
      organization_id: quem.organizationId,
      tabela,
      codigo: error.code ?? null,
    });
    return fail("internal_error", t("Não foi possível ler a conversa."), 500, { requestId });
  }
  const conversationId = (data as { conversation_id?: string | null } | null)?.conversation_id;
  const fora = conversationId ? await conversaForaDoAlcance(db, quem, conversationId, { requestId, t }) : null;
  if (conversationId && fora?.status !== 404) return fora;
  return fail("not_found", naoEncontrado, 404, { requestId });
}

export function mensagemForaDoAlcance(db: SupabaseClient, quem: QuemPede, messageId: string, saida: Saida) {
  const { t = (texto: string) => texto } = saida;
  return ligadoForaDoAlcance("messages", t("Mensagem não encontrada."), db, quem, messageId, saida);
}

export function casoForaDoAlcance(db: SupabaseClient, quem: QuemPede, caseId: string, saida: Saida) {
  const { t = (texto: string) => texto } = saida;
  return ligadoForaDoAlcance("agent_cases", t("Caso não encontrado."), db, quem, caseId, saida);
}

/**
 * As linhas de uma LISTA cuja conversa quem pede alcança. `null` = a leitura falhou:
 * devolva erro, nunca a lista inteira. Uma página de lista cabe num `.in()` só.
 */
export async function linhasAoAlcance<L extends { conversation_id: string | null }>(
  db: SupabaseClient,
  quem: QuemPede,
  linhas: L[],
): Promise<L[] | null> {
  if (linhas.length === 0) return linhas;
  const ids = [...new Set(linhas.flatMap((l) => l.conversation_id ?? []))];
  const { data, error } = await db
    .from("conversations")
    .select(`id, ${COLUNAS_DA_MARCA}`)
    .eq("organization_id", quem.organizationId)
    .in("id", ids);
  if (error) return null;
  const alcancadas = new Set(
    ((data ?? []) as unknown as Array<{ id: string }>)
      .filter((c) => marcaPermite(quem.actor, c))
      .map((c) => c.id),
  );
  return linhas.filter((l) => l.conversation_id !== null && alcancadas.has(l.conversation_id));
}
