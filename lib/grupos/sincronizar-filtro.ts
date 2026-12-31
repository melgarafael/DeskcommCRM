import type { SupabaseClient } from "@supabase/supabase-js";

import { lerLeituraDeGruposLiberada } from "@/lib/grupos/leitura-de-grupos";
import { lerLigarGruposNovos } from "@/lib/grupos/grupos-novos";
import { logger } from "@/lib/logger";

/**
 * Ressincroniza o filtro de grupos de UMA sessão do canal com `channel_session_groups`
 * (pelo menos um grupo ligado = recebe grupos). Chamado onde o app (re)inicia a sessão:
 * conectar/reativar (`lib/channels/connect-*.ts`) e reconectar (rota `reconnect`). Sem isso, uma
 * sessão recriada nasce ignorando grupos e o banco segue dizendo "ligado".
 *
 * `aplicarFiltro` é a porta do transporte (lê antes e só escreve quando o valor difere —
 * sem reinício de sessão quando já está certo). Quem chama a monta; este módulo não nomeia
 * provedor.
 *
 * ─── A liberação da aba VENCE o "nenhum grupo ligado" (#5365) ───────────────
 *
 * Com ZERO grupos ligados o filtro volta para "ignorar grupos" — o que é certo
 * para quem nunca pediu nada, e ERRADO para quem liberou a leitura pela aba
 * (é justamente o estado em que a lista precisa ser lida para o primeiro grupo
 * aparecer). Sem consultar o registro, seguir o passo "reinicie a sessão" pelo
 * próprio CRM desfazia o conserto. A decisão mora em
 * `channel_sessions.metadata` (`lib/grupos/leitura-de-grupos.ts`, sem migration)
 * e é lida AQUI, que é a porta única de (re)conexão dos dois caminhos.
 *
 * O metadata só é consultado quando a contagem é zero: com grupo ligado o
 * resultado já é "recebe" e o caminho quente fica como era.
 *
 * NUNCA lança: a conexão do número vale mais que o filtro, e o próximo "ligar" também
 * reconfere. Leitura do banco falhando = não mexe em nada (não dá para decidir às cegas) —
 * inclusive na leitura do metadata, para não fechar por palpite uma liberação que existe.
 * `admin` é service role: as consultas filtram `organization_id` (vindo da sessão autenticada).
 */
export async function sincronizarRecebimentoDeGrupos(
  admin: SupabaseClient,
  aplicarFiltro: ((sessionRef: string, receber: boolean) => Promise<boolean>) | undefined,
  e: { organizationId: string; channelSessionId: string; sessionRef: string },
): Promise<"sincronizado" | "nao_confirmado" | "sem_transporte" | "sem_leitura"> {
  if (typeof aplicarFiltro !== "function") return "sem_transporte";
  let receber: boolean;
  try {
    const { count, error } = await admin
      .from("channel_session_groups")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", e.organizationId)
      .eq("channel_session_id", e.channelSessionId)
      .eq("enabled", true);
    if (error || typeof count !== "number") return "sem_leitura";
    receber = count > 0;
  } catch {
    return "sem_leitura";
  }
  if (!receber) {
    const liberada = await lerRecebimentoDeGruposRegistrado(admin, e);
    // "Não sei" não vira "fechado": fechar por palpite desfaria a liberação.
    if (liberada === null) return "sem_leitura";
    receber = liberada;
  }
  try {
    if (await aplicarFiltro(e.sessionRef, receber)) return "sincronizado";
  } catch (err) {
    logger.warn("grupos: falha ao ressincronizar o filtro de grupos na (re)conexão", {
      organizationId: e.organizationId,
      channelSessionId: e.channelSessionId,
      causa: err instanceof Error ? err.message : String(err),
    });
    return "nao_confirmado";
  }
  logger.warn("grupos: o canal não confirmou o filtro de grupos na (re)conexão", {
    organizationId: e.organizationId,
    channelSessionId: e.channelSessionId,
    receber,
  });
  return "nao_confirmado";
}

/**
 * O RECEBIMENTO REGISTRADO NO CRM (`channel_sessions.metadata`): a liberação da
 * aba (#5365) **ou** a chave "Ligar grupos novos automaticamente" (#5849).
 *
 * As duas querem a mesma coisa do transporte — o número recebendo mensagem de
 * grupo com ZERO grupos ligados — e por isso são lidas juntas: com a chave
 * ligada, fechar o filtro na (re)conexão mataria a promessa dela em silêncio
 * (nenhuma mensagem de grupo chegaria para a entrada abrir o primeiro grupo).
 *
 * `null` = não deu para ler (banco fora do ar, conexão fora da organização).
 * Quem chama trata como "não sei" e NÃO toca no filtro.
 */
async function lerRecebimentoDeGruposRegistrado(
  admin: SupabaseClient,
  e: { organizationId: string; channelSessionId: string },
): Promise<boolean | null> {
  try {
    const { data, error } = await admin
      .from("channel_sessions")
      .select("metadata")
      .eq("organization_id", e.organizationId)
      .eq("id", e.channelSessionId)
      .maybeSingle();
    if (error || !data) return null;
    const metadata = (data as { metadata?: unknown }).metadata;
    return lerLeituraDeGruposLiberada(metadata) || lerLigarGruposNovos(metadata);
  } catch {
    return null;
  }
}

