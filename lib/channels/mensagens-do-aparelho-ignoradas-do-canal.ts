/**
 * O LADO DO SERVIDOR da lista "Mensagens do aparelho a ignorar": o que lê e grava
 * `channel_sessions.metadata` e o que a ingestão chama. A forma, o schema e o casamento
 * moram em `./mensagens-do-aparelho-ignoradas` (puro, seguro para o navegador); aqui
 * há banco e log, e portanto nada disto pode ser importado por componente de tela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import {
  lerMensagensDoAparelhoIgnoradas,
  mensagemDoAparelhoIgnorada,
  type EntradaIgnorada,
} from "./mensagens-do-aparelho-ignoradas";

/**
 * O canal manda ignorar ESTA mensagem do aparelho? Lê a lista do canal e compara.
 * NUNCA lança e, em qualquer dúvida (canal sumido, leitura falhou), devolve `false`:
 * a ingestão segue como sempre seguiu. `organization_id` entra na leitura — o admin
 * client não passa pela RLS.
 */
export async function aparelhoIgnoraEstaMensagem(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  corpo: string | null | undefined,
): Promise<boolean> {
  // Sem texto não há o que casar: nem a leitura do canal é paga.
  if (!corpo || corpo.trim() === "") return false;
  try {
    const { data, error } = await admin
      .from("channel_sessions")
      .select("metadata")
      .eq("organization_id", organizationId)
      .eq("id", channelSessionId)
      .maybeSingle();
    if (error) {
      logger.warn("[aparelho-ignorado] leitura do canal falhou — a mensagem vale como fala humana", {
        organization_id: organizationId,
        channel_session_id: channelSessionId,
        detail: error.message.slice(0, 160),
      });
      return false;
    }
    const lista = lerMensagensDoAparelhoIgnoradas((data as { metadata?: unknown } | null)?.metadata);
    return mensagemDoAparelhoIgnorada(lista, corpo);
  } catch (err) {
    logger.warn("[aparelho-ignorado] checagem lançou — a mensagem vale como fala humana", {
      organization_id: organizationId,
      channel_session_id: channelSessionId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "erro",
    });
    return false;
  }
}

/**
 * Lê a lista gravada num canal ATIVO da organização. `null` = canal inexistente
 * (ou arquivado, ou de outra organização) e `"erro"` = a leitura falhou. A rota e a
 * ferramenta MCP leem por aqui; a ingestão tem a sua, que não distingue os dois.
 */
export async function lerListaDoCanal(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<EntradaIgnorada[] | null | "erro"> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", organizationId)
    .eq("id", channelSessionId)
    .is("archived_at", null)
    .maybeSingle();
  if (error) {
    logger.error("[aparelho-ignorado] a leitura da lista do canal falhou", {
      organization_id: organizationId,
      channel_session_id: channelSessionId,
      error: error.message.slice(0, 500),
    });
    return "erro";
  }
  if (!data) return null;
  return lerMensagensDoAparelhoIgnoradas((data as { metadata?: unknown }).metadata);
}

/**
 * Grava a lista INTEIRA (substitui; lista vazia desliga). Atômica, pela RPC — não pisa
 * nas outras chaves do metadata. `"inexistente"` = nenhuma linha casou (canal de outra
 * organização, arquivado ou sem id); `"erro"` = a RPC falhou (banco desatualizado).
 */
export async function gravarListaDoCanal(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  lista: readonly EntradaIgnorada[],
): Promise<"ok" | "inexistente" | "erro"> {
  const { data, error } = await admin.rpc("fn_configurar_mensagens_do_aparelho_ignoradas" as never, {
    p_org: organizationId,
    p_canal: channelSessionId,
    p_lista: lista,
  } as never);
  if (error) {
    logger.error("[aparelho-ignorado] a gravação da lista do canal falhou", {
      organization_id: organizationId,
      channel_session_id: channelSessionId,
      error: error.message.slice(0, 500),
    });
    return "erro";
  }
  return (data as unknown) === 1 ? "ok" : "inexistente";
}
