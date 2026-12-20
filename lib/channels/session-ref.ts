/**
 * De onde sai o identificador da sessão/número no provider.
 *
 * Esta é a pergunta que NÃO pode viver numa feature: com dois providers o
 * `sessionRef` vem de `waha_session_name` **ou** de `meta_phone_number_id`, e
 * quem escolher isso fora daqui vira o `if (provider === ...)` que o invariante
 * 1 da doutrina existe para proibir. O chamador pede o ref; a coluna é detalhe.
 *
 * O tipo é a tagged union que a migration 0087 já enforça no banco
 * (`channel_sessions_provider_ref_check`): a coluna do provider da vez é NOT
 * NULL, a do outro é NULL. Por isso o retorno é `string`, não `string | null` —
 * a garantia é do CHECK, não de otimismo.
 */
export type ChannelSessionRef =
  | { provider: "waha"; waha_session_name: string }
  | { provider: "meta_cloud"; meta_phone_number_id: string }
  | { provider: "zernio" | "zernio_social"; zernio_account_id: string }
  | { provider: "datafy"; datafy_phone_number_id: string }
  /**
   * Bot do Telegram (#3440): o id do robô é o que identifica o canal no
   * provider — o token (que também o identificaria) é segredo cifrado e não
   * pode virar `sessionRef`, que atravessa log, URL de webhook e métrica.
   */
  | { provider: "telegram"; telegram_bot_id: string }
  /**
   * Chat da OLX (#2927): a OLX endereça por thread/conta de vendedor, não por
   * telefone — `olx_seller_id` é a coluna própria da sessão.
   */
  | { provider: "olx"; olx_seller_id: string }
  /**
   * SMS (#4415): o id do NÚMERO no fornecedor (`PN…`). A chave da conta é
   * segredo cifrado e não pode virar `sessionRef`, que atravessa log e métrica.
   */
  | { provider: "twilio"; twilio_phone_number_sid: string }
  /**
   * Chat no site (Spec 36): a chave pública da conexão (`wck_…`) identifica o
   * canal para o widget. Ela é pública por desenho — o que autentica o visitante
   * é o token de sessão, não esta chave.
   */
  | { provider: "webchat"; webchat_public_key: string };

/**
 * Colunas que um `select` do PostgREST precisa trazer para `resolveSessionRef`
 * funcionar. Fica aqui pelo mesmo motivo da função: a string do `select` também
 * nomeia coluna de provider, e ela some da feature junto com a decisão.
 */
export const CHANNEL_SESSION_REF_COLUMNS =
  "provider, waha_session_name, meta_phone_number_id, zernio_account_id, datafy_phone_number_id, telegram_bot_id, olx_seller_id, webchat_public_key, twilio_phone_number_sid";

export function resolveSessionRef(session: ChannelSessionRef): string {
  switch (session.provider) {
    case "meta_cloud":
      return session.meta_phone_number_id;
    // O `phone_number_id` da WABA, como no canal oficial — mas pela coluna do
    // parceiro, porque os dois podem conviver e endereçam servidores diferentes.
    case "datafy":
      return session.datafy_phone_number_id;
    // O id da conta de vendedor da OLX (issue #2927). É ele que identifica a
    // sessão do chat: a OLX não endereça por telefone, e sim pela conta/thread
    // que o webhook entrega.
    case "olx":
      return session.olx_seller_id;
    // SMS (#4415): endereça pelo id do número no fornecedor (migration 9732).
    case "twilio":
      return session.twilio_phone_number_sid;
    case "waha":
      return session.waha_session_name;
    // O bot do Telegram não endereça por telefone: o id do robô é a chave que a
    // Bot API conhece e que a sessão guarda (migration 9342).
    case "telegram":
      return session.telegram_bot_id;
    // O chat no site endereça pela chave pública da conexão (`wck_…`), que o
    // widget carrega e a rota pública confere contra a linha.
    case "webchat":
      return session.webchat_public_key;
    // O `accountId` que o provider devolve ao conectar a WABA. NÃO é o
    // phone_number_id da Meta: quem intermedeia guarda o número por dentro e
    // endereça pelo id dele. Mandar o id da Meta aqui responde 404.
    case "zernio_social":
    case "zernio":
      return session.zernio_account_id;
  }
}
