import { PROVIDERS_DE_TELEFONE } from "./capabilities";

type Sessao = { provider: string | null };

/**
 * A conversa serve como "a conversa do cliente" num link ou num "Assumir"? (#7066)
 *
 * Por telefone dá para escrever primeiro, então a conversa de WhatsApp vale
 * mesmo vazia. Fora do telefone (rede social, Telegram, chat do site), só há a
 * quem responder depois que a pessoa escreveu:
 *
 *  - `provider_conversation_id` é o endereço de quem escreveu. Sem ele, o canal
 *    recusa o envio;
 *  - `last_inbound_at` cobre a conversa transferida para outra conta do mesmo
 *    canal, que zera o endereço e continua com o histórico.
 *
 * `last_message_at` não entra: um envio que falha já grava essa data, e a
 * conversa vazia passaria por conversa com mensagem.
 *
 * Sem sessão lida (`provider` nulo), a conversa fica como hoje: vale.
 *
 * A consulta traz `provider_conversation_id, last_inbound_at,
 * channel_sessions:channel_session_id(provider)`.
 */
export function serveComoConversaDoCliente(c: {
  provider_conversation_id: string | null;
  last_inbound_at: string | null;
  channel_sessions: Sessao | Sessao[] | null;
}): boolean {
  const provider = (Array.isArray(c.channel_sessions) ? c.channel_sessions[0] : c.channel_sessions)?.provider;
  if (!provider || (PROVIDERS_DE_TELEFONE as readonly string[]).includes(provider)) return true;
  return c.provider_conversation_id !== null || c.last_inbound_at !== null;
}
