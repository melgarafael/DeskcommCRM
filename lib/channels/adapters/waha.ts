/**
 * Adapter WAHA — o primeiro `ChannelAdapter`, e de propósito o mais burro
 * possível: cada método delega ao `lib/waha/*` que já existe e já é testado.
 * Reimplementar aqui é como se perde paridade de comportamento sem perceber.
 *
 * Nenhuma regra de negócio mora neste arquivo (ver `ChannelAdapter` em ../types).
 */
import { wahaContactPayload } from "@/lib/waha/contact-card";
import { fetchWahaMedia } from "@/lib/messaging/media/waha-source";
import { getWahaClient } from "@/lib/waha/client";
import { wahaSendPlanFor } from "@/lib/waha/media-send";
import {
  numeroTemContaNoWhatsapp,
  resolveCanonicalCusChatId,
  resolvePhoneJidDigitsForCall,
  resolveWhatsappIdForContactCard,
} from "@/lib/waha/resolve-contact-whatsapp-id";
import {
  bareWaMessageId,
  canonicalWahaExternalId,
  chatIdFromWaMessageId,
  parseWahaMessageId,
  partesDoIdDeMensagem,
  wahaEchoExternalIds,
} from "@/lib/waha/message-id";
import { consultarNomeDaAgenda } from "@/lib/contacts/nome-da-agenda";
import { marcarConversaComoLida, resolveWahaChatId } from "@/lib/waha/send";
import {
  CODIGO_DO_CAPPING,
  CODIGO_DO_TIMELOCK,
  lerRestricaoDoNumero,
} from "@/lib/waha/restricao-do-numero";
import type { FetchedMedia } from "@/lib/messaging/media/types";
import { DETALHE_CREDENCIAL_RECUSADA } from "../health";
import { PREFIXO_ENVIO_RESTRITO } from "../defeito-do-numero";
import { FalhaDeEnvioDoCanal } from "../falha-de-envio";
import { fraseDaFalhaDeCanal } from "../frases-de-falha";
import { RecusaDoEnvioDoWhatsapp } from "@/lib/waha/client";
import { idDoEnvioNoWhatsapp } from "@/lib/waha/id-do-envio";
import type { ChannelAdapter, ChannelHealth, OutboundEnvelope, PublishStatusInput, RecipientInput } from "../types";

/**
 * O HTTP que o WAHA devolveu, lido do PREFIXO da mensagem de erro.
 *
 * `lib/waha/client.ts` lança `waha_<status>` ou `waha_<operação>_<status>`, às
 * vezes seguido do corpo da resposta. Procurar `"404"` com `includes` — como
 * este arquivo fazia — varreria o CORPO junto: um `waha_stop_500: {"detail":
 * "upstream 404"}` viraria "sessão parada", dando um transporte quebrado por
 * explicado.
 *
 * Medido, e sem inflar: pelo caminho do `checkHealth` isso NÃO era alcançável
 * hoje — quem ele chama é `getSessionQr`, e essa lança `waha_<status>` seco,
 * sem corpo. A troca é robustez, não o conserto de um defeito observado; o que
 * conserta o defeito observado é o ramo 401/403 abaixo.
 */
export function statusHttpDoErroWaha(msg: string): number | null {
  const m = /^waha_(?:[a-z]+_)?(\d{3})\b/.exec(msg);
  return m ? Number(m[1]) : null;
}

/**
 * A recusa do envio que é RESTRIÇÃO DO NÚMERO — 463 (Reachout Timelock) e 475
 * (Message Capping) —, traduzida para o desfecho que o CRM já sabe propagar.
 *
 * ─── O defeito que isto conserta (#5891) ────────────────────────────────────
 *
 * O WAHA responde HTTP 500 com o código do WhatsApp no CORPO, e o cliente
 * lançava só `waha_500`. O handler classificava como `waha_error` e a bolha
 * dizia "Não conseguimos falar com o serviço de WhatsApp. Confira se ele está
 * no ar." — o motivo ERRADO, e o único que levaria alguém a reconectar a sessão,
 * que é justamente o que o WhatsApp pede para NÃO fazer durante o bloqueio.
 *
 * ─── Por que `permanente` ──────────────────────────────────────────────────
 *
 * A mensagem não tem nada de errado: repetir o MESMO envio a um contato novo
 * falha de novo e ainda conta contra o número. `permanente` é o desfecho que o
 * motor lê para NÃO re-tentar o turno (`../falha-de-envio.ts`) — "sem reenvio",
 * como a issue pede. Quem já está na conversa continua recebendo normalmente,
 * porque o bloqueio é só para contato novo: por isso o status segue `WORKING`.
 *
 * Qualquer outro erro do transporte passa intacto: classificar por adivinhação
 * trocaria "erro de serviço" por uma restrição que não existe.
 */
export function restricaoDaRecusaDoEnvio(erro: unknown): FalhaDeEnvioDoCanal | null {
  if (!(erro instanceof RecusaDoEnvioDoWhatsapp) || erro.codigo === null) return null;
  const codigo = String(erro.codigo);
  if (codigo !== CODIGO_DO_TIMELOCK && codigo !== CODIGO_DO_CAPPING) return null;
  const detalhe = `${PREFIXO_ENVIO_RESTRITO}${codigo}`;
  return new FalhaDeEnvioDoCanal(
    // O texto é o MESMO da bolha da conversa (`FRASES_DE_FALHA`): uma frase só,
    // traduzida na borda da tela.
    fraseDaFalhaDeCanal(detalhe) ?? `waha_${erro.httpStatus}`,
    "permanente",
    erro.httpStatus,
    detalhe,
  );
}

/** O envio, com a restrição a contatos novos classificada antes de propagar. */
async function envioComRestricaoClassificada<T>(fazer: () => Promise<T>): Promise<T> {
  try {
    return await fazer();
  } catch (erro) {
    throw restricaoDaRecusaDoEnvio(erro) ?? erro;
  }
}

/**
 * O envio NOWEB grava só a cauda do id; o webhook grava o id completo. Quando o
 * completo existe, ele também preserva o @lid original do chat — por isso ele
 * vence o endereço resolvido a partir do contato.
 */
function enderecoDaMensagem(input: { recipient: string | null; externalId: string }) {
  const client = getWahaClient();
  if (!client) throw new Error("waha_not_configured");
  // O id de GRUPO pode ter um 4º segmento, o participante
  // (`true_<grupo>@g.us_<msg>_<participante>`), e `chatIdFromWaMessageId` devolve
  // então `<grupo>@g.us_<msg>` colados. O chat é o primeiro trecho: nenhum chat
  // tem `_` (ver `bareWaMessageId`).
  const chatId = chatIdFromWaMessageId(input.externalId)?.split("_")[0] ?? input.recipient;
  if (!chatId) throw new Error("recipient_unavailable");
  return { client, chatId, messageId: idCompletoDaMensagem(input.externalId, chatId) };
}

/**
 * O id que a API do WAHA pede (editar, apagar, citar) é o COMPLETO. Só o que é
 * nosso fica gravado bare — o envio e, desde o #1855, o eco do que o dono digitou
 * no celular —, e o que é nosso é sempre `fromMe`, daí o `true_`. O inbound
 * chega composto e passa intacto.
 */
function idCompletoDaMensagem(externalId: string, chatId: string): string {
  return externalId.includes("_") ? externalId : `true_${chatId}_${bareWaMessageId(externalId)}`;
}

/**
 * Recorta os ids lidos ao chat DESTA resposta (#5015).
 *
 * O id serializado carrega o próprio chat (`false_<chat>_<id>`), e o WAHA lê
 * cada um no chat que ele traz — o `chatId` do pedido não o restringe. Uma ficha
 * com dois números junta numa conversa só mensagens de dois chats; responder a
 * um não pode marcar como lidas as do outro. Fica o que é do endereço do envio
 * ou do chat da mensagem mais nova, que é a que está sendo respondida (a resposta
 * volta pelo número que escreveu por último) — assim o `@lid` da mesma conta,
 * que não bate com o `@c.us` do envio, não se perde. Id sem chat não é
 * endereçável e sai. Sem nada que fique, `undefined`: o pedido de antes.
 */
function lidasNesteChat(ids: readonly string[] | undefined, to: string): string[] | undefined {
  if (!ids || ids.length === 0) return undefined;
  const chatDaMaisNova = chatIdFromWaMessageId(ids[ids.length - 1]!);
  const ficam = ids.filter((id) => {
    const chat = chatIdFromWaMessageId(id);
    return chat !== null && (chat === to || chat === chatDaMaisNova);
  });
  return ficam.length > 0 ? ficam : undefined;
}

export const wahaAdapter: ChannelAdapter = {
  provider: "waha",

  resolveRecipient(input: RecipientInput): string | null {
    return resolveWahaChatId(input);
  },

  /**
   * As formas que o eco do nosso envio pode ter gravado. A regra mora em
   * `wahaEchoExternalIds` (`lib/waha/message-id.ts`) porque o reenvio do watchdog
   * precisa da MESMA resposta e não passa por este adaptador — o comentário de lá
   * explica as duas pontas de cada engine.
   */
  echoExternalIds(input: { externalId: string; recipient: string }): string[] {
    return wahaEchoExternalIds(input.externalId, input.recipient);
  },

  /**
   * A forma canônica de `messages.external_id`: a CAUDA do id (`3EB0…`) em
   * conversa individual, o id INTACTO em grupo — a que o eco grava em cada um
   * (regra e porquê em `canonicalWahaExternalId`). O envio devolve a cauda no
   * NOWEB e o `_serialized` completo no WEBJS — gravar o que veio faria os DOIS
   * lados escreverem strings diferentes do mesmo id, o `unique (organization_id,
   * external_id)` nunca disparasse e o eco que chegasse perto do carimbo virasse
   * a segunda linha (#196). Reduzir aqui (não no handler) mantém a regra do id
   * dentro da fronteira de canal.
   */
  canonicalExternalId(externalId: string, recipient: string): string {
    return canonicalWahaExternalId(externalId, recipient);
  },

  async confirmarEnvio(input: {
    sessionRef: string;
    recipient: string;
    messageId: string;
  }): Promise<{ externalId: string; recusada?: boolean } | null> {
    const client = getWahaClient();
    if (!client) return null;
    const id = idDoEnvioNoWhatsapp(input.messageId);
    const chat = await resolveCanonicalCusChatId(client, input.sessionRef, input.recipient);
    const mensagem = await client.mensagemPorId(input.sessionRef, chat, id);
    const achada = parseWahaMessageId(mensagem);
    if (achada === null || partesDoIdDeMensagem(achada).mensagem !== id) return null;
    const { ack, ackName } = mensagem as { ack?: unknown; ackName?: unknown };
    return { externalId: achada, recusada: (typeof ack === "number" && ack < 0) || ackName === "ERROR" };
  },

  // Mesmo pre-check que o handler já fazia com `getWahaClient() !== null`,
  // movido para trás do seam. `getWahaClient` lê o env a cada chamada (não
  // memoiza), então o estado aqui é sempre o corrente.
  isConfigured(): boolean {
    return getWahaClient() !== null;
  },

  // `unknownError` é gravado em `messages.error_message` quando o throw não é
  // um `Error` — valor observável no banco, por isso ele ATRAVESSA o seam com o
  // literal intacto em vez de virar uma string neutra.
  codes: {
    notConfigured: "waha_not_configured",
    sendFailed: "waha_error",
    unknownError: "waha_unknown",
  },

  // A URL vem assinada pelo CDN do WhatsApp e EXPIRA (~9 dias, medido). Quem
  // chama baixa e persiste; guardar a URL faria a foto sumir sozinha depois.
  async fetchProfilePictureUrl(input: {
    sessionRef: string;
    recipient: string;
  }): Promise<string | null> {
    const client = getWahaClient();
    if (!client) return null;
    return client.getProfilePictureUrl(input.sessionRef, input.recipient);
  },

  /**
   * `lid:123…` → `+5959…`, quando a tabela de tradução do canal já souber.
   *
   * Só para identidade OPACA: `phone:` já traz o número, e perguntar seria
   * gastar uma chamada para receber de volta o que já se tem.
   */
  async resolvePhoneForIdentity(input: {
    sessionRef: string;
    identity: string;
  }): Promise<string | null> {
    if (!input.identity.startsWith("lid:")) return null;
    const client = getWahaClient();
    if (!client) return null;
    return client.resolvePhoneForLid(input.sessionRef, input.identity.slice("lid:".length));
  },

  /**
   * `check-exists` nas duas grafias do nono dígito; só JID de telefone serve
   * (ver `phoneJidDigitsFromCheckResult`). Transporte não configurado é `null`.
   */
  async resolveRegisteredPhone(input: { sessionRef: string; phone: string }): Promise<string | null> {
    const client = getWahaClient();
    if (!client) return null;
    return resolvePhoneJidDigitsForCall(client, input.sessionRef, input.phone);
  },

  /**
   * `check-exists` em todas as grafias; transporte não configurado é `null`
   * ("não deu para saber"), nunca `false`.
   */
  async numeroTemConta(input: { sessionRef: string; phone: string }): Promise<boolean | null> {
    const client = getWahaClient();
    if (!client) return null;
    return numeroTemContaNoWhatsapp(client, input.sessionRef, input.phone);
  },

  /**
   * A lista de participantes do grupo (#5879), lida ao vivo do transporte.
   * Sem transporte configurado, LANÇA — "não deu para ler" não é "grupo vazio".
   */
  async participantesDoGrupo(input: { sessionRef: string; groupChatId: string }) {
    const client = getWahaClient();
    if (!client) throw new Error("canal_nao_configurado");
    return client.participantesDoGrupo(input.sessionRef, input.groupChatId);
  },

  /** Controle de entrada em grupo (#6346) — delega ao cliente do WAHA. */
  async lerAprovacaoDeEntrada(input: { sessionRef: string; groupChatId: string }) {
    const client = getWahaClient();
    if (!client) throw new Error("canal_nao_configurado");
    return client.lerAprovacaoDeEntrada(input.sessionRef, input.groupChatId);
  },
  async definirAprovacaoDeEntrada(input: { sessionRef: string; groupChatId: string; exigir: boolean }) {
    const client = getWahaClient();
    if (!client) throw new Error("canal_nao_configurado");
    return client.definirAprovacaoDeEntrada(input.sessionRef, input.groupChatId, input.exigir);
  },
  async pedidosDeEntrada(input: { sessionRef: string; groupChatId: string }) {
    const client = getWahaClient();
    if (!client) throw new Error("canal_nao_configurado");
    return client.pedidosDeEntrada(input.sessionRef, input.groupChatId);
  },
  async aprovarPedidosDeEntrada(input: { sessionRef: string; groupChatId: string; requesterIds: string[] }) {
    const client = getWahaClient();
    if (!client) throw new Error("canal_nao_configurado");
    return client.aprovarPedidosDeEntrada(input.sessionRef, input.groupChatId, input.requesterIds);
  },
  async recusarPedidosDeEntrada(input: { sessionRef: string; groupChatId: string; requesterIds: string[] }) {
    const client = getWahaClient();
    if (!client) throw new Error("canal_nao_configurado");
    return client.recusarPedidosDeEntrada(input.sessionRef, input.groupChatId, input.requesterIds);
  },
  async removerParticipantesDoGrupo(input: { sessionRef: string; groupChatId: string; participantIds: string[] }) {
    const client = getWahaClient();
    if (!client) throw new Error("canal_nao_configurado");
    return client.removerParticipantesDoGrupo(input.sessionRef, input.groupChatId, input.participantIds);
  },

  /**
   * Agenda do aparelho primeiro (`name`), apelido do perfil se a agenda não
   * tiver. Transporte ausente é `null` — a varredura carimba sem tratar como
   * "não existe".
   */
  async resolveAddressBookName(input: {
    sessionRef: string;
    phone: string | null;
    lid: string | null;
  }): Promise<{ agenda: string | null; perfil: string | null } | null> {
    const client = getWahaClient();
    if (!client) return null;
    return consultarNomeDaAgenda(
      (contactId) => client.getContact(input.sessionRef, contactId),
      input.phone,
      input.lid,
    );
  },

  /**
   * "digitando…" no aparelho do cliente, antes da 1ª bolha do turno da IA.
   *
   * Transporte não configurado é NOOP, não erro — mesmo critério do `send`
   * logo abaixo: numa instalação sem o container de pé o produto não pode
   * parar por causa de um indicador decorativo.
   */
  async signalTyping(input: { sessionRef: string; recipient: string }): Promise<void> {
    const client = getWahaClient();
    if (!client) return;
    await client.setPresence(input.sessionRef, input.recipient, "typing");
  },

  async editMessage(input: {
    sessionRef: string;
    recipient: string | null;
    externalId: string;
    text: string;
  }): Promise<void> {
    const { client, chatId, messageId } = enderecoDaMensagem(input);
    await client.editMessage(input.sessionRef, chatId, messageId, input.text);
  },

  async sendReaction(input: { sessionRef: string; recipient: string | null; externalId: string; emoji: string }): Promise<{ externalId: null }> {
    const { client, messageId } = enderecoDaMensagem(input);
    await client.sendReaction(input.sessionRef, messageId, input.emoji);
    // O WAHA não retorna id próprio: o webhook é a fonte da linha persistida.
    return { externalId: null };
  },

  async revokeMessage(input: {
    sessionRef: string;
    recipient: string | null;
    externalId: string;
  }): Promise<void> {
    const { client, chatId, messageId } = enderecoDaMensagem(input);
    await client.deleteMessage(input.sessionRef, chatId, messageId);
  },

  /**
   * O restart que NÃO desloga (#5557): a credencial mora no volume do
   * transporte, então a sessão sobe de novo sem novo pareamento. É o gesto do
   * vigia para a sessão que diz `WORKING` e está muda; QUANDO fazê-lo é do
   * vigia, não daqui — este método só sabe COMO.
   */
  async restartSession(input: { sessionRef: string }): Promise<void> {
    const client = getWahaClient();
    if (!client) throw new Error("waha_not_configured");
    await client.restartSession(input.sessionRef);
  },

  /**
   * Pergunta ao transporte se a conexão está de pé.
   *
   * Três desfechos, e a diferença entre eles é o que o operador vai FAZER:
   *
   *   - respondeu com estado → é a verdade do momento;
   *   - 404 → a sessão não existe mais lá dentro. Não é erro de rede: é a
   *     resposta, e ela quer dizer parada. Sem este ramo o caso mais comum de
   *     desconexão (o transporte esqueceu a sessão) viraria "não deu para
   *     perguntar" e não alertaria ninguém;
   *   - qualquer outro erro → NÃO sabemos. Devolver um estado aqui seria
   *     inventar: uma oscilação de rede viraria "canal caído" e o operador
   *     aprenderia a ignorar o aviso.
   */
  async checkHealth(input: { sessionRef: string }): Promise<ChannelHealth> {
    const client = getWahaClient();
    if (!client) return { reachable: false, status: null, detail: "transporte_nao_configurado" };
    try {
      const r = await client.getSessionQr(input.sessionRef);
      // De pé, mas restrito a contatos NOVOS (#5891): o WhatsApp sombreou o
      // número (463, Reachout Timelock) ou a cota do ciclo acabou (475, Message
      // Capping). A sessão segue `WORKING` — responder quem já está na conversa
      // funciona —, então o fato vai no DETALHE, no mesmo vocabulário do número
      // oficial (`envio_restrito_<código>`), e quem o transforma em aviso é
      // `../health.ts`. Sem nenhum dos dois campos, `semMedida`: esta sonda não
      // pode fechar o aviso que o webhook ou o próprio envio abriram.
      const restricao = lerRestricaoDoNumero(r.me);
      return {
        reachable: true,
        status: r.status ?? null,
        detail: restricao.detalhe,
        ...(restricao.semMedida ? { defeitosSemMedida: ["envio_restrito" as const] } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "erro_desconhecido";
      const http = statusHttpDoErroWaha(msg);

      // Sessão não existe no transporte → parada. É o único desfecho em que
      // dá para AFIRMAR o estado da sessão a partir de um erro.
      if (http === 404) return { reachable: true, status: "STOPPED", detail: null };

      // A chave foi recusada. Não é o estado da sessão que está em jogo — é o
      // acesso ao transporte inteiro, e enquanto durar NENHUMA conexão
      // funciona. Continua `reachable: false` porque de fato não se sabe o
      // estado da sessão; o que muda é o `detail`, que a Central lê para dizer
      // ao operador que escanear o QR não vai resolver.
      //
      // Sem isto, um 401 caía no ramo genérico e virava "Não foi possível
      // verificar a conexão" — um aviso `warn` que descreve oscilação de rede.
      // Numa VPS real isso durou TRÊS DIAS: a chave do WAHA tinha sido trocada
      // por uma segunda cópia do repo, nada funcionava, e a única pista visível
      // sugeria um soluço passageiro.
      if (http === 401 || http === 403) {
        return { reachable: false, status: null, detail: DETALHE_CREDENCIAL_RECUSADA };
      }

      return { reachable: false, status: null, detail: msg.slice(0, 200) };
    }
  },

  /**
   * Uma PÁGINA da agenda do aparelho pareado (`GET /api/contacts/all`) — #2736.
   *
   * Só quem conversa com um aparelho de verdade tem esta lista do lado de lá,
   * então só este adapter implementa o método: quem chama testa a presença
   * dele em vez de perguntar QUAL provider é. A ordenação estável que faz o
   * offset andar sem pular nem repetir, e a tolerância de formato, moram no
   * método do cliente (`listarAgendaDoAparelho`), com o próprio contrato.
   */
  async listPhonebook(input: { sessionRef: string; limit: number; offset: number }) {
    const client = getWahaClient();
    if (!client) throw new Error("waha_not_configured");
    return client.listarAgendaDoAparelho(input.sessionRef, {
      limit: input.limit,
      offset: input.offset,
    });
  },

  async listGroups(input: { sessionRef: string }) {
    const client = getWahaClient();
    if (!client) throw new Error("waha_not_configured");
    return client.listarGrupos(input.sessionRef);
  },

  /**
   * As etiquetas do WhatsApp Business da sessão pareada (#5296, saída 3).
   *
   * O transporte devolve `{ id, nome, tipo, ativa }`; o filtro do que é
   * etiqueta de negócio (e não lista embutida) é da regra de importação, não
   * deste adapter — aqui só se responde o que o aparelho tem.
   */
  async listLabels(input: { sessionRef: string }) {
    const client = getWahaClient();
    if (!client) throw new Error("waha_not_configured");
    return client.listarEtiquetasDoWhatsapp(input.sessionRef);
  },

  async listLabelChats(input: { sessionRef: string; labelId: string }) {
    const client = getWahaClient();
    if (!client) throw new Error("waha_not_configured");
    return client.conversasDaEtiqueta(input.sessionRef, input.labelId);
  },

  async setGroupIntake(input: { sessionRef: string; receive: boolean }) {
    const client = getWahaClient();
    if (!client) return false;
    return client.definirRecebimentoDeGrupos(input.sessionRef, input.receive);
  },

  async lerFiltroDeGrupos(input: { sessionRef: string }) {
    const client = getWahaClient();
    if (!client) return null;
    return client.lerFiltroDeGrupos(input.sessionRef);
  },

  /**
   * Baixa o anexo que o cliente mandou.
   *
   * Delega em `fetchWahaMedia`, que o worker de persistência chamava FIXO — era
   * essa linha que fazia a mídia de qualquer outro canal virar linha sem bytes.
   * A sessão vai junto: o arquivo baixado é sempre o do próprio canal.
   */
  async fetchInboundMedia(input: {
    sessionRef: string;
    url: string;
    hintMime?: string | null;
  }): Promise<FetchedMedia> {
    // Devolve o objeto INTEIRO, sem remontar campo a campo: `FetchedMedia` é o
    // mesmo tipo dos dois lados, e reconstruí-lo faria a próxima adição de
    // campo sumir em silêncio aqui no meio.
    return fetchWahaMedia(input.url, input.sessionRef, input.hintMime ?? null);
  },

  /**
   * Status (#3397): o público vira JID aqui, não em quem publica.
   *
   * O provedor endereça Status por `@c.us` — o telefone em dígitos mais o
   * sufixo do WhatsApp —, e essa é a única parte da operação que é do CANAL:
   * a lista chega neutra (só dígitos) e sai no dialeto do transporte. Quem
   * está acima não precisa saber que o sufixo existe.
   *
   * `{ tipo: "todos" }` sai SEM lista: no provedor, "sem `contacts`" é o número
   * inteiro. É por isso que o público é uma escolha declarada, e não um array
   * possivelmente vazio (ver `PublicoDoStatus`).
   *
   * A recusa sai daqui em português, porque o `waha_status_N` só diz algo a quem
   * conhece o transporte. Com `todos`, 400 e 422 são o mesmo fato: não há lista
   * de contatos para o provedor usar, por acervo desligado (400) ou ainda vazio
   * (422, `No participants to send status`).
   *
   * Sem HTTP legível, ou com 5xx, ninguém sabe se saiu: o teto de mídia pode
   * vencer com o provedor ainda publicando, lote a lote. Daí `incerto`, e não
   * erro (ver o contrato em `../types`).
   */
  async publishStatus(
    input: PublishStatusInput,
  ): Promise<{ externalId: string | null; incerto?: true }> {
    const client = getWahaClient();
    if (!client) throw new Error("waha_not_configured");
    try {
      const res = await client.sendStatusImage(input.sessionRef, {
        mimetype: input.imagem.mime,
        data: input.imagem.base64,
        ...(input.legenda ? { caption: input.legenda } : {}),
        ...(input.publico.tipo === "contatos"
          ? { contacts: input.publico.numeros.map((numero) => `${numero}@c.us`) }
          : {}),
      });
      return { externalId: parseWahaMessageId(res) };
    } catch (erro) {
      const http = statusHttpDoErroWaha(erro instanceof Error ? erro.message : "");
      if (http === null || http >= 500) return { externalId: null, incerto: true };
      if (input.publico.tipo === "todos" && (http === 400 || http === 422)) {
        throw new Error(
          "publico_indisponivel: o WhatsApp não tem a lista de contatos deste número. Confira se \"Guardar histórico\" está ligado na Central de Conexões. Se o número foi pareado antes disso, a lista pode ainda não existir: informe os contatos um a um.",
        );
      }
      throw new Error(
        `publicacao_recusada: o WhatsApp recusou esta publicação (HTTP ${http}). Confira a imagem e a conexão do número.`,
      );
    }
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    const client = getWahaClient();
    // Sem env de WAHA o comportamento atual é NOOP, não erro: a UI mostra o
    // banner de "container não está no ar". Transformar em exceção mudaria o
    // comportamento visível — proibido nas Fases 0–2.
    if (!client) return { externalId: null };

    const to = await resolveCanonicalCusChatId(client, envelope.sessionRef, envelope.to);

    // A estrutura de três caminhos é do upstream (o cartão de contato entrou
    // depois da citação). O que se enxerta aqui é o `replyToExternalId` no
    // caminho de TEXTO — os outros dois não citam: o WAHA aceita `reply_to` só
    // no `sendText`, e mandá-lo nos outros seria pedir para a API ignorar em
    // silêncio, que é como se perde uma feature sem ninguém notar.
    // Texto e cartão saem com o id decidido por nós; os endpoints de mídia não
    // documentam o campo, e ali a resposta perdida fica sem prova.
    const idProprio = envelope.messageId ? idDoEnvioNoWhatsapp(envelope.messageId) : null;
    let res: unknown;
    if (envelope.kind === "contact" && envelope.contact) {
      const resolvedId = await resolveWhatsappIdForContactCard(
        client,
        envelope.sessionRef,
        envelope.contact.phoneNumber,
      );
      const contact = wahaContactPayload(
        envelope.contact.fullName,
        envelope.contact.phoneNumber,
        resolvedId ?? envelope.contact.whatsappId,
      );
      await envelope.beforeSend?.();
      res = await envioComRestricaoClassificada(() =>
        client.sendContactVcard(envelope.sessionRef, to, [contact], idProprio),
      );
    } else if (envelope.media) {
      // `midia` numa const antes do callback: o estreitamento de `envelope.media`
      // não atravessa a função passada adiante.
      const midia = envelope.media;
      await envelope.beforeSend?.();
      res = await envioComRestricaoClassificada(() =>
        client.sendMedia(envelope.sessionRef, to, wahaSendPlanFor(envelope.kind, midia)),
      );
    } else {
      await envelope.beforeSend?.();
      res = await envioComRestricaoClassificada(() =>
        client.sendMessage(
          envelope.sessionRef,
          to,
          envelope.body ?? "",
          // A citação é enfeite da conversa, nunca condição de envio: quando não
          // há, o envio segue igual. Ver `OutboundEnvelope.replyToExternalId`.
          envelope.replyToExternalId ? idCompletoDaMensagem(envelope.replyToExternalId, to) : null,
          // A menção em grupo (#5879): a mesma régua da citação — sem lista, o
          // pedido sai igual ao de antes. Ver `OutboundEnvelope.mentions`.
          envelope.mentions?.length ? envelope.mentions : null,
          idProprio,
        ),
      );
    }

    // O visto azul no aparelho do cliente (issue #2981): responder sem ter
    // "lido" é o que denuncia automação. Vem DEPOIS de o transporte aceitar a
    // mensagem, no MESMO endereço resolvido do envio — marcar outro deixaria a
    // conversa respondida sem visto —, e o helper falha macio: a resposta já
    // saiu, e um recibo de leitura que falha nunca custa a mensagem.
    //
    // `void`, e não `await`: o pedido do visto sai aqui mesmo, logo depois do
    // aceite, mas NÃO segura o retorno. Quem chama só grava o `external_id`
    // depois que este `send` volta, e o `message.ack` do webhook encontra a
    // linha SÓ por esse id (`handleAck` em `lib/waha/ingest.ts`): um ack de
    // "entregue" que chegasse durante o visto se perderia, e a mensagem ficaria
    // em "enviada" (o efeito descrito em `session-reconciler.ts`). O helper
    // nunca rejeita, então não há rejeição solta.
    //
    // Os ids das mensagens lidas vêm de quem montou o envelope (#5015): o NOWEB
    // sem "Guardar histórico" só aceita marcar por mensagem.
    const lidas = lidasNesteChat(envelope.readExternalIds, to);
    void marcarConversaComoLida({
      organizationId: envelope.organizationId,
      sessionName: envelope.sessionRef,
      chatId: to,
      ...(lidas ? { messageIds: lidas } : {}),
    });

    return { externalId: parseWahaMessageId(res) };
  },
};
