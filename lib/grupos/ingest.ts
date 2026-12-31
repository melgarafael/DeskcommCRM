/**
 * Mensagem de um grupo LIGADO entra na inbox. Grupo desligado é descartado, como sempre foi.
 *
 * O que esta entrada NÃO faz, de propósito: `aplicarEfeitosPosEntrada` (opt-out, lead,
 * atribuição), `acelerarPipelineDeEventos` e o audit `message.received`. O banco emite
 * `message.group_received` para conversa de grupo (migration 0482), e nenhum
 * consumidor de `message.received` — IA, follow-up, campanhas, automações — a vê.
 *
 * #2729 abriu UMA exceção, e ela é estreita de propósito: quando o operador
 * liga a chave por grupo "Permitir que a IA responda neste grupo"
 * (`channel_session_groups.ia_responde`), esta entrada pede o turno do agente
 * para aquela mensagem — o mesmo evento `ai_agent.dispatch_requested` da
 * conversa individual. A porta continua fechada para todo o resto: sem a chave
 * (o default de todo mundo) nada muda, e `message.group_received` continua
 * sendo o evento que os outros consumidores veem.
 *
 * Quem chama é a entrada do canal (o ingest do transporte, em `lib/`): ela lê o payload do
 * provedor, monta a `EntradaDeGrupo` e não sabe mais nada de grupo daqui para baixo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit as auditReal } from "@/lib/audit";
import { marcarConversaComMensagem } from "@/lib/channels/marcar-conversa";
import { grupoLiberaIa } from "@/lib/grupos/ia-no-grupo";
import { lerLigarGruposNovos } from "@/lib/grupos/grupos-novos";
import { completarPeloQueOGrupoJaViu, rotularParticipantes } from "@/lib/grupos/rotulos-de-participantes";
import { logger } from "@/lib/logger";
import { CHAVE_DAS_MENCOES, textoComMencoesResolvidas } from "@/lib/messaging/mencoes-de-grupo";
import { remetenteDeGrupoSchema, type RemetenteDeGrupo } from "@/lib/messaging/remetente-de-grupo";
import { previaDaMensagem } from "@/lib/messaging/previa-da-mensagem";

export interface EntradaDeGrupo {
  organizationId: string;
  channelSessionId: string;
  groupChatId: string;
  direction: "inbound" | "outbound";
  externalId: string;
  type: string;
  body: string | null;
  mediaUrl: string | null;
  mediaMime: string | null;
  sentAt: string;
  remetente: RemetenteDeGrupo | null;
  /**
   * #3566 — quem foi MENCIONADO, lido do payload pelo MESMO leitor de JID do
   * remetente. Chega com `name: null` (o payload não traz nome por menção) e o
   * rótulo é preenchido aqui, pelo contato do CRM. Lista vazia/ausente é
   * mensagem sem menção — e aí `metadata` sai exatamente como saía antes.
   */
  mencoes?: RemetenteDeGrupo[];
  rawType: string | null;
  /**
   * O provedor anunciou mídia mas não mandou a URL. A conversa individual grava
   * essa mensagem mesmo assim (`!texto && !mediaUrl && !hasMedia` é o descarte
   * dela); o grupo segue a mesma régua para não perder a foto que chegou sem link.
   */
  temMidia?: boolean;
  /**
   * Nome ORIGINAL do arquivo, lido pelo mesmo leitor da conversa individual
   * (`mediaFilenameOf`). Sem ele, documento de grupo entrava sem
   * `metadata.media_filename`: o cartão mostrava só o rótulo da extensão e o
   * "Baixar" saía com o nome gerado. Ausente ou vazio, a chave não entra.
   */
  nomeDoArquivo?: string | null;
  /**
   * #5849 — mensagem vinda do ACERVO do canal, ao ligar o grupo, e não do
   * webhook. Ela entra pelo MESMO caminho (contato, conversa, remetente,
   * mídia), mas três coisas mudam, e as três são o passado ser passado:
   *
   *  - a linha leva `metadata.historico_importado = 'true'`, a chave que a
   *    0760 já lê para cortar evento, demanda e reabertura no banco;
   *  - a conversa NÃO é reaberta nem carimbada por mensagem (carimbar 36
   *    mensagens de ontem encheria o contador de não lidas e subiria a
   *    conversa por um passado que já aconteceu);
   *  - nenhum turno de agente é pedido, nem com a chave da IA ligada no grupo.
   */
  historicoImportado?: boolean;
}

export interface IngestDeGrupoDb {
  grupoLigado(
    org: string,
    session: string,
    chatId: string,
  ): Promise<
    {
      id: string;
      subject: string | null;
      contactId: string | null;
      conversationId: string | null;
      /**
       * #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo".
       * `false` (o default da coluna) mantém a IA calada no grupo, como sempre.
       */
      iaResponde: boolean;
    } | null
  >;
  criarContatoDoGrupo(org: string, chatId: string, subject: string | null): Promise<string>;
  /**
   * #5849 — a chave por número "Ligar grupos novos automaticamente".
   *
   * Chamada SÓ quando não há linha LIGADA para o grupo. Devolve a linha que a
   * chave abriu, ou `null` quando ela está desligada (o padrão), quando o
   * grupo já tem linha DESLIGADA (decisão do operador, e a chave fala de grupo
   * novo) ou quando a leitura/escrita falhou — nos três casos a mensagem é
   * descartada como sempre foi, e o rastro fica no log.
   *
   * A linha nasce `enabled = true` e `ia_responde = false`: entrar na inbox e
   * a IA responder são duas decisões (#2729), e a chave só pede a primeira.
   * A abertura é auditada como ação do SISTEMA (sem ator humano).
   */
  ligarGrupoNovo?(
    org: string,
    session: string,
    chatId: string,
  ): Promise<{
    id: string;
    subject: string | null;
    contactId: string | null;
    conversationId: string | null;
    iaResponde: boolean;
    /**
     * Esta chamada CRIOU a linha. Numa rajada de webhooks do mesmo grupo novo,
     * as entregas seguintes caem no `23505` e relêem a linha: só a que a criou
     * puxa o acervo.
     */
    criadaAgora: boolean;
  } | null>;
  /**
   * `service_started_at` vai junto (#2729): a conversa de grupo nasce ABERTA e,
   * sem ele, `getLeadContext` descarta toda mensagem enviada — a régua do
   * histórico é `messages.sent_at >= c.service_started_at`. O instante é o da
   * mensagem que criou a conversa, não o `now()` do ingest: um webhook atrasado
   * não pode fazer o histórico começar depois da mensagem que o gerou.
   */
  criarConversaDoGrupo(
    org: string,
    session: string,
    contactId: string,
    chatId: string,
    iniciadoEm: string,
  ): Promise<string>;
  vincular(org: string, grupoId: string, contactId: string, conversationId: string): Promise<void>;
  /**
   * O id volta porque é ele que o pedido de turno do agente aponta
   * (`entity_id` do evento). `duplicada` vem sem id: não há mensagem nova,
   * logo não há turno a pedir.
   */
  inserirMensagem(row: Record<string, unknown>): Promise<{ status: "ok" | "duplicada"; messageId: string | null }>;
  /**
   * #3566 — o RÓTULO de cada menção, pelo contato do CRM.
   *
   * Uma leitura por mensagem com menção, e nenhuma quando não há. A correlação é
   * a MESMA que o `group_sender` documenta em `lib/messaging/remetente-de-grupo.ts`:
   * `contacts.wa_lid` (o identificador opaco) ou `contacts.phone_number` nas duas
   * grafias do nono dígito — a régua do `uniq_contacts_org_wa_lid` e do
   * `CONTATO_DO_PEER` (`lib/wacalls/events-bridge.ts`).
   *
   * Não acha: devolve a menção como veio (sem nome). A exibição então mostra a
   * palavra do dicionário (`textoComMencoesResolvidas`) — o LID cru não vai à
   * tela. O `group_sender` DESTA mensagem é o AUTOR e não serve de nome para o
   * mencionado.
   *
   * #6944 — com `conversationId`, quem continuou sem nome recebe o nome de perfil
   * com que já escreveu NESTE grupo (`completarPeloQueOGrupoJaViu`). O contato do
   * CRM continua vencendo: só o que ficou sem nome é completado.
   */
  rotulosDasMencoes(org: string, mencoes: RemetenteDeGrupo[], conversationId?: string): Promise<RemetenteDeGrupo[]>;
  /**
   * Conversa de grupo FECHADA (closed/resolved/archived) volta a `open` quando chega
   * mensagem nova — o que a conversa individual faz em `fn_service_inbound`, que pula grupos.
   * Sem isto, um "resolver" num grupo esconde para sempre as mensagens seguintes em
   * "Fechadas". Não aciona roteamento: `fn_request_channel_routing` pula `is_group`.
   *
   * #2729 — `messageId`/`quando`: a reabertura começa um episódio NOVO, e a
   * mensagem que a causou foi inserida ANTES dela (o insert é o que dispara o
   * ingest). `fn_service_inbound` não carimba recebida de grupo em conversa
   * encerrada — carimbaria no episódio velho —, então o carimbo com a revisão
   * nova é feito aqui, junto com `service_started_at` no instante da mensagem
   * (a 1:1 faz as duas coisas dentro da própria função, sob o mesmo lock).
   * Sem isto, o primeiro turno depois de reabrir um grupo veria só a mensagem
   * atual, e não o que veio antes no episódio novo.
   */
  reabrirSeFechada(org: string, conversationId: string, messageId?: string, quando?: string): Promise<void>;
  /**
   * `direction` vai no fim porque o carimbo compartilhado
   * (`fn_mark_conversation_message`) move `last_inbound_at` OU `last_outbound_at`
   * e o contador de não lidas conforme o sentido — sem ele, o carimbo erraria.
   */
  marcarConversa(
    org: string,
    conversationId: string,
    preview: string,
    quando: string,
    direction: "inbound" | "outbound",
  ): Promise<void>;
  /**
   * #2729 — o turno do agente para o grupo que liberou a IA. É o MESMO evento
   * (`ai_agent.dispatch_requested`) e o MESMO payload da conversa individual,
   * para o MESMO consumidor (`lib/agent-engine/edge/crm/drain.ts`): o grupo
   * entra na fila comum pelo caminho que a conversa individual entra, sem
   * segunda esteira. Só que aqui ele nasce de uma mensagem de grupo — é o
   * ingest que decide, pela chave por grupo, e mais ninguém.
   */
  pedirDespachoDeIa(e: {
    organizationId: string;
    conversationId: string;
    contactId: string;
    channelSessionId: string;
    messageId: string;
  }): Promise<void>;
}

/**
 * #2103 — A CONVERSA DO GRUPO LIGADO existe ANTES da primeira mensagem.
 *
 * ─── O defeito que isto fecha ──────────────────────────────────────────────
 *
 * Ligar um grupo gravava só a linha de `channel_session_groups`: contato e
 * conversa nasciam em `gravarMensagemDeGrupo`, na primeira mensagem. A aba
 * Grupos do inbox lista CONVERSAS (`conversations.is_group = true`), então num
 * grupo silencioso — ou cujo acervo o canal não devolveu — a aba ficava vazia
 * com o grupo LIGADO, que é o relato da issue ("cliquei em Grupos e não
 * aparece nada"). O vazio não era do filtro: era do dado que nunca existiu.
 *
 * A régua é a MESMA da primeira mensagem (contato `whatsapp_group` + conversa
 * `is_group = true` com `group_chat_id` e `service_started_at`), porque quem
 * liga o grupo já escolheu que ele entra na inbox: esperar a mensagem era o
 * único motivo de ele não estar lá. O `quando` é o instante do gesto — o
 * episódio de serviço começa quando o grupo entrou na fila.
 *
 * ─── Idempotência ─────────────────────────────────────────────────────────
 *
 * Chamar duas vezes (ligar de novo, ou a chave de grupos novos entregando o
 * mesmo grupo em dois webhooks) NÃO cria segunda linha: `uq_contacts_grupo` e
 * o unique de `conversations` recusam o segundo INSERT com `23505`, e as duas
 * implementações releem a linha do vencedor (`criarContatoDoGrupo`,
 * `criarConversaDoGrupo`). Grupo já vinculado nem passa por INSERT.
 *
 * Devolve os ids para quem chama usá-los; grupo desligado devolve `null` e
 * nada é escrito (a régua de "só os escolhidos entram" continua valendo).
 */
export async function garantirConversaDoGrupo(
  db: Pick<IngestDeGrupoDb, "grupoLigado" | "criarContatoDoGrupo" | "criarConversaDoGrupo" | "vincular">,
  e: {
    organizationId: string;
    channelSessionId: string;
    groupChatId: string;
    quando: string;
    /**
     * A linha que o chamador JÁ leu (o ingest lê para decidir se grava a
     * mensagem). Ausente = esta função lê, e só segue com grupo LIGADO.
     */
    grupo?: { id: string; subject: string | null; contactId: string | null; conversationId: string | null } | null;
  },
): Promise<{ contactId: string; conversationId: string } | null> {
  const grupo = e.grupo === undefined
    ? await db.grupoLigado(e.organizationId, e.channelSessionId, e.groupChatId)
    : e.grupo;
  if (!grupo) return null;

  let contactId = grupo.contactId;
  let conversationId = grupo.conversationId;
  if (!contactId || !conversationId) {
    contactId ??= await db.criarContatoDoGrupo(e.organizationId, e.groupChatId, grupo.subject);
    conversationId ??= await db.criarConversaDoGrupo(
      e.organizationId,
      e.channelSessionId,
      contactId,
      e.groupChatId,
      e.quando,
    );
    await db.vincular(e.organizationId, grupo.id, contactId, conversationId);
  }
  return { contactId, conversationId };
}

export async function gravarMensagemDeGrupo(
  db: IngestDeGrupoDb,
  e: EntradaDeGrupo,
  opcoes: {
    /**
     * #5849 — chamado UMA vez, depois de a mensagem entrar, quando a chave do
     * número abriu ESTE grupo agora. É o gancho do acervo: quem chama (a
     * entrada do canal) traz o que o canal já guardou, e a função daqui
     * continua sem saber o que é um cliente de canal. Falha do gancho não sobe:
     * a mensagem já está gravada, e perder o acervo é menos ruim que devolver
     * erro ao provedor.
     */
    aoAbrirGrupoNovo?: (grupoId: string) => Promise<void>;
  } = {},
): Promise<"gravada" | "grupo_desligado" | "duplicada" | "vazia"> {
  if (!e.body && !e.mediaUrl && !e.temMidia) return "vazia";
  let grupo = await db.grupoLigado(e.organizationId, e.channelSessionId, e.groupChatId);
  // #5849 — a chave por número. Só depois de o grupo não ter linha LIGADA: é
  // a entrada que cria a linha de um grupo NOVO, e um grupo que o operador
  // desligou à mão (linha desligada) continua desligado — a chave não desfaz
  // decisão dele.
  let abertoAgora = false;
  if (!grupo) {
    const novo = (await db.ligarGrupoNovo?.(e.organizationId, e.channelSessionId, e.groupChatId)) ?? null;
    grupo = novo;
    abertoAgora = novo?.criadaAgora === true;
  }
  if (!grupo) return "grupo_desligado";

  const ids = await garantirConversaDoGrupo(db, {
    organizationId: e.organizationId,
    channelSessionId: e.channelSessionId,
    groupChatId: e.groupChatId,
    // O instante da mensagem que abriu a conversa, e não o `now()` do ingest:
    // um webhook atrasado não pode fazer o histórico começar depois dela.
    quando: e.sentAt,
    grupo,
  });
  // A linha lida acima é a fonte; `null` aqui só aconteceria se ela sumisse
  // entre as duas leituras — e aí não há conversa para gravar a mensagem.
  if (!ids) return "grupo_desligado";
  const { contactId, conversationId } = ids;

  // Remetente fora do formato NÃO derruba a mensagem: ela entra sem `group_sender`
  // e a tela mostra "Participante". Perder a mensagem por causa do rótulo seria pior.
  const remetente = e.direction === "inbound" && e.remetente ? remetenteDeGrupoSchema.safeParse(e.remetente) : null;
  // #3566 — o rótulo das menções, pelo contato do CRM. Consulta só quando a
  // mensagem menciona alguém: mensagem sem menção não paga leitura nenhuma e
  // grava `metadata` sem a chave, byte a byte como antes.
  const mencoes = e.mencoes?.length ? await db.rotulosDasMencoes(e.organizationId, e.mencoes, conversationId) : [];
  const agora = new Date().toISOString();
  const resultado = await db.inserirMensagem({
    organization_id: e.organizationId,
    conversation_id: conversationId,
    channel_session_id: e.channelSessionId,
    contact_id: contactId,
    external_id: e.externalId,
    type: e.type,
    direction: e.direction,
    status: e.direction === "inbound" ? "delivered" : "sent",
    body: e.body,
    media_url: e.mediaUrl,
    media_mime: e.mediaMime,
    sent_via: "external_device",
    sent_at: e.sentAt,
    delivered_at: e.direction === "inbound" ? agora : null,
    metadata: {
      // `body` NÃO é reescrito (#3566): o texto cru do provedor fica com o
      // `@<lid>` e quem resolve é a exibição (`textoComMencoesResolvidas`). O
      // metadata só acrescenta a lista que faltava.
      raw_type: e.rawType,
      ...(e.nomeDoArquivo ? { media_filename: e.nomeDoArquivo } : {}),
      ...(remetente?.success ? { group_sender: remetente.data } : {}),
      ...(mencoes.length > 0 ? { [CHAVE_DAS_MENCOES]: mencoes } : {}),
      // #5849 — acervo trazido ao ligar: passado, não atendimento. É a chave
      // que a 0760 corta no banco (evento, demanda, reabertura).
      ...(e.historicoImportado ? { historico_importado: "true" } : {}),
    },
  });
  if (resultado.status === "duplicada") return "duplicada";
  if (e.direction === "inbound" && !e.historicoImportado)
    await db.reabrirSeFechada(e.organizationId, conversationId, resultado.messageId ?? undefined, e.sentAt);

  // Mesma prévia da conversa individual (`previewFromMessage`): a RÉGUA mora em
  // `lib/messaging/previa-da-mensagem.ts` — texto até 280, `[tipo]` sem texto, e
  // o vCard vira `Contato: <nome>` em vez do literal ou do cartão cru (#2742).
  //
  // #3566 — e a MENÇÃO sai com o nome também aqui: a lista da Inbox mostra esta
  // coluna, e ela era montada do corpo cru (`@<lid>`), então a resolução da
  // bolha não chegava à lista nem à busca por conteúdo (`ilike` nesta coluna).
  // A régua é a MESMA da bolha (`textoComMencoesResolvidas`), com a MESMA ordem:
  // contato do CRM → palavra de reserva. A prévia é desnormalizada e não conhece
  // idioma de tela, então a palavra sai em pt.
  const preview = previaDaMensagem(textoComMencoesResolvidas(e.body, mencoes), e.type);
  // #5849 — mensagem do acervo NÃO carimba: subir a conversa e somar 36 não
  // lidas por um dia que já passou é mentira na caixa. A prévia da conversa é
  // da mensagem ao vivo; o acervo preenche o histórico, não o topo da lista.
  if (!e.historicoImportado) {
    await db.marcarConversa(e.organizationId, conversationId, preview, e.sentAt, e.direction);
  }
  // ── #2729 — a chave POR GRUPO, por último ────────────────────────────────
  //
  // Só para mensagem RECEBIDA (eco do celular é a própria operação humana) e
  // SÓ quando o operador ligou a chave naquele grupo. Depois do carimbo, de
  // propósito: o turno lê a conversa já com `last_inbound_at` novo, e uma
  // corrida de dois eventos do mesmo grupo (o provedor manda `message` e
  // `message.any`) não muda o resultado — os dois pedidos apontam para a mesma
  // mensagem e a fila deduplica pelo event_log.
  //
  // Daqui para baixo nada mais acontece: este pedido é o ÚNICO efeito novo do
  // grupo liberado, e ele não substitui o `message.group_received` — nenhum
  // outro consumidor passa a enxergar mensagem de grupo.
  if (e.direction === "inbound" && !e.historicoImportado && grupoLiberaIa(grupo.iaResponde) && resultado.messageId) {
    await db.pedirDespachoDeIa({
      organizationId: e.organizationId,
      conversationId,
      contactId,
      channelSessionId: e.channelSessionId,
      messageId: resultado.messageId,
    });
  }
  // ── #5849 — o acervo do grupo que a chave do número abriu agora ───────────
  //
  // Por ÚLTIMO e depois da mensagem gravada: a conversa do grupo já existe, a
  // mensagem que abriu o grupo é o topo dela, e o acervo entra por baixo
  // (mensagem repetida volta como `duplicada` pelo `external_id`). Falha aqui
  // NÃO sobe: a mensagem já entrou, e um erro devolveria 500 ao provedor.
  if (abertoAgora && opcoes.aoAbrirGrupoNovo) {
    try {
      await opcoes.aoAbrirGrupoNovo(grupo.id);
    } catch (err) {
      logger.warn("[grupos.ingest] acervo do grupo novo não veio", {
        organization_id: e.organizationId,
        channel_session_id: e.channelSessionId,
        group_chat_id: e.groupChatId,
        causa: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return "gravada";
}

/** Implementação real. `admin` é service role: toda consulta filtra `organization_id`. */
export function criarIngestDeGrupoDb(
  admin: SupabaseClient,
  /**
   * #5849 — a trilha da abertura automática. Injetável para o teste provar que
   * ela é de SISTEMA (sem ator humano) sem tocar no banco de auditoria; ausente
   * = o `audit` de verdade.
   */
  deps: { audit?: typeof auditReal } = {},
): IngestDeGrupoDb {
  const auditar = deps.audit ?? auditReal;
  return {
    async grupoLigado(org, session, chatId) {
      const { data, error } = await admin
        .from("channel_session_groups")
        .select("id, subject, contact_id, conversation_id, ia_responde")
        .eq("organization_id", org)
        .eq("channel_session_id", session)
        .eq("group_chat_id", chatId)
        .eq("enabled", true)
        .maybeSingle();
      // Leitura que falhou é "não sei se está ligado": descarta, como antes da
      // feature. Fica o rastro, para "o grupo ligado não entra" ter resposta.
      if (error) {
        logger.warn("[grupos.ingest] chave do grupo não lida; mensagem descartada", {
          organization_id: org,
          causa: error.message,
        });
        return null;
      }
      const r =
        data as
          | {
              id: string;
              subject: string | null;
              contact_id: string | null;
              conversation_id: string | null;
              ia_responde: boolean | null;
            }
          | null;
      return r
        ? {
            id: r.id,
            subject: r.subject,
            contactId: r.contact_id,
            conversationId: r.conversation_id,
            // Coluna nula (linha anterior à 0653) é a mesma coisa que
            // desligada: não sei se liberaram, e não sei não responde.
            iaResponde: r.ia_responde === true,
          }
        : null;
    },

    /**
     * #5849 — a chave do número abrindo um grupo NOVO.
     *
     * A ordem é a da régua: primeiro a CHAVE (o metadata da sessão, a mesma
     * casa da liberação da leitura), depois a linha. Ler a chave antes de
     * escrever é o que faz "desligada" não custar escrita nenhuma — o caminho
     * quente de quem nunca ligou a chave continua sendo UM select, como antes.
     *
     * A linha nasce por INSERT, e não por upsert: um grupo que já tem linha
     * (desligada pelo operador) NÃO é religado pela chave. O `23505` do unique
     * é a resposta de "já existe linha" e cai na releitura, que só devolve
     * grupo LIGADO.
     */
    async ligarGrupoNovo(org, session, chatId) {
      const { data: sessao, error: erroSessao } = await admin
        .from("channel_sessions")
        .select("metadata")
        .eq("organization_id", org)
        .eq("id", session)
        .maybeSingle();
      if (erroSessao) {
        logger.warn("[grupos.ingest] chave de grupos novos não lida; mensagem descartada", {
          organization_id: org,
          causa: erroSessao.message,
        });
        return null;
      }
      if (!lerLigarGruposNovos((sessao as { metadata?: unknown } | null)?.metadata)) return null;

      const { error: erroGravacao } = await admin
        .from("channel_session_groups")
        .insert({
          organization_id: org,
          channel_session_id: session,
          group_chat_id: chatId,
          // O nome do grupo não vem no payload de mensagem: a tela de Grupos
          // preenche pelo `listGroups`, e a ficha do contato nasce como
          // "Grupo de WhatsApp" até alguém renomear.
          subject: null,
          enabled: true,
          enabled_at: new Date().toISOString(),
          // Ação do SISTEMA: não há humano para carimbar.
          enabled_by_user_id: null,
        })
        .select("id")
        .maybeSingle();
      const codigo = (erroGravacao as { code?: string } | null)?.code;
      if (erroGravacao && codigo !== "23505") {
        logger.warn("[grupos.ingest] grupo novo não ligado pela chave; mensagem descartada", {
          organization_id: org,
          causa: erroGravacao.message,
        });
        return null;
      }

      const { data, error: erroLeitura } = await admin
        .from("channel_session_groups")
        .select("id, subject, contact_id, conversation_id, ia_responde")
        .eq("organization_id", org)
        .eq("channel_session_id", session)
        .eq("group_chat_id", chatId)
        .eq("enabled", true)
        .maybeSingle();
      if (erroLeitura || !data) {
        if (erroLeitura) {
          logger.warn("[grupos.ingest] grupo novo ligado, mas não relido", {
            organization_id: org,
            causa: erroLeitura.message,
          });
        }
        return null;
      }
      const linha = data as {
        id: string;
        subject: string | null;
        contact_id: string | null;
        conversation_id: string | null;
        ia_responde: boolean | null;
      };
      // Só a linha que ESTE caminho criou é auditada: a que já existia
      // desligada não foi aberta por ninguém, e a que já estava ligada não é
      // evento novo (`grupoLigado` teria devolvido antes).
      if (!erroGravacao) {
        await auditar({
          action: "channel.group_enabled",
          // Ator SISTEMA: sem usuário, sem token. É a pergunta "quem ligou
          // este grupo?" respondida com "a chave do número", não com um nome.
          actorUserId: null,
          organizationId: org,
          resourceType: "channel_session_group",
          resourceId: linha.id,
          metadata: {
            channel_session_id: session,
            group_chat_id: chatId,
            origem: "ligar_grupos_novos",
            // A chave só age com o número recebendo grupos (ela abre o filtro
            // ao ser ligada, e a (re)conexão o mantém aberto): a mensagem ter
            // chegado é a prova de que o filtro estava aberto.
            filtro_confirmado: true,
          },
        });
      }
      return {
        id: linha.id,
        subject: linha.subject,
        contactId: linha.contact_id,
        conversationId: linha.conversation_id,
        iaResponde: linha.ia_responde === true,
        criadaAgora: !erroGravacao,
      };
    },

    async criarContatoDoGrupo(org, chatId, subject) {
      const nome = subject?.trim() || "Grupo de WhatsApp";
      const { data, error } = await admin
        .from("contacts")
        .insert({
          organization_id: org,
          name: nome,
          display_name: nome,
          kind: "whatsapp_group",
          source: "whatsapp_group",
          source_metadata: { group_chat_id: chatId },
        })
        .select("id")
        .single();
      if (!error) return (data as { id: string }).id;
      if ((error as { code?: string }).code !== "23505") throw error;
      // Dois webhooks do MESMO grupo novo (o provedor manda `message` e
      // `message.any`) correram, e o outro criou primeiro: `uq_contacts_grupo`
      // recusou este. Relê o contato dele — um grupo, um contato.
      const { data: existente, error: erroLeitura } = await admin
        .from("contacts")
        .select("id")
        .eq("organization_id", org)
        .eq("kind", "whatsapp_group")
        .eq("source_metadata->>group_chat_id", chatId)
        .maybeSingle();
      if (erroLeitura) throw erroLeitura;
      if (!existente) throw error;
      return (existente as { id: string }).id;
    },

    async criarConversaDoGrupo(org, session, contactId, chatId, iniciadoEm) {
      const { data, error } = await admin
        .from("conversations")
        .insert({
          organization_id: org,
          contact_id: contactId,
          channel_session_id: session,
          channel: "whatsapp",
          status: "open",
          is_group: true,
          group_chat_id: chatId,
          // #2729 — o episódio de serviço começa com a mensagem que abriu a
          // conversa. Sem isto o grupo nascia com `service_started_at` nulo e a
          // régua do histórico (`messages.sent_at >= c.service_started_at`)
          // descartava TODA mensagem enviada, porque compara com NULL.
          service_started_at: iniciadoEm,
        })
        .select("id")
        .single();
      if (!error) return (data as { id: string }).id;
      if ((error as { code?: string }).code !== "23505") throw error;
      // Mesma corrida do contato. O unique é
      // `conversations_unique_per_contact_session (organization_id, contact_id,
      // channel_session_id, group_chat_id)`: relê pelos quatro.
      const { data: existente, error: erroLeitura } = await admin
        .from("conversations")
        .select("id")
        .eq("organization_id", org)
        .eq("contact_id", contactId)
        .eq("channel_session_id", session)
        .eq("group_chat_id", chatId)
        .maybeSingle();
      if (erroLeitura) throw erroLeitura;
      if (!existente) throw error;
      return (existente as { id: string }).id;
    },

    async vincular(org, grupoId, contactId, conversationId) {
      const { error } = await admin
        .from("channel_session_groups")
        .update({ contact_id: contactId, conversation_id: conversationId })
        .eq("organization_id", org)
        .eq("id", grupoId);
      if (error) {
        logger.warn("[grupos.ingest] vínculo do grupo não gravado", {
          organization_id: org,
          grupo_id: grupoId,
          causa: error.message,
        });
      }
    },

    async inserirMensagem(row) {
      const { data, error } = await admin.from("messages").insert(row).select("id").maybeSingle();
      if (error) {
        // `duplicada` vem SEM id: não há mensagem nova, logo não há turno a
        // pedir (#2729) — e o pedido apontaria para uma mensagem que não é deste
        // webhook.
        if ((error as { code?: string }).code === "23505") return { status: "duplicada", messageId: null };
        throw error;
      }
      // "Mídia pelo mesmo caminho das conversas individuais" (spec): a URL do
      // provedor é temporária, e quem a copia para o Storage é o worker de
      // `media.persist_requested`. Sem isto a foto do grupo some em horas.
      const id = (data as { id: string } | null)?.id ?? null;
      if (id && row.media_url) {
        const org = row.organization_id as string;
        const { error: erroEvento } = await admin.rpc("emit_event" as never, {
          p_event_type: "media.persist_requested",
          p_entity_kind: "message",
          p_entity_id: id,
          p_payload: { message_id: id, conversation_id: row.conversation_id },
          p_metadata: { source: "grupo_ingest" },
          p_organization_id: org,
        } as never);
        if (erroEvento) {
          logger.warn("[grupos.ingest] persistência de mídia não pedida", {
            organization_id: org,
            message_id: id,
            causa: erroEvento.message,
          });
        }
      }
      return { status: "ok", messageId: id };
    },

    async rotulosDasMencoes(org, mencoes, conversationId) {
      // A régua mora em `rotularParticipantes` desde o envio de menção (#5879):
      // a lista de quem mencionar e a linha enviada leem o MESMO nome.
      const pelosContatos = await rotularParticipantes(admin, org, mencoes);
      // #6944 — e só então o nome com que a pessoa já escreveu neste grupo.
      return conversationId
        ? completarPeloQueOGrupoJaViu(admin, org, conversationId, pelosContatos)
        : pelosContatos;
    },

    async reabrirSeFechada(org, conversationId, messageId, quando) {
      // `trg_service_stamp_status` carimba a revisão de serviço e limpa o dono,
      // como na reabertura da conversa individual. O filtro `is_group` garante
      // que este caminho nunca reabre uma conversa 1:1.
      const { data, error } = await admin
        .from("conversations")
        .update({
          status: "open",
          status_changed_at: new Date().toISOString(),
          // #2729 — o episódio novo começa na mensagem que o reabriu, como na
          // 1:1 (que usa `m.sent_at`). O gatilho respeita o valor: só troca por
          // `clock_timestamp()` quando o campo não mudou.
          ...(quando !== undefined ? { service_started_at: quando } : {}),
        })
        .eq("organization_id", org)
        .eq("id", conversationId)
        .eq("is_group", true)
        .in("status", ["closed", "resolved", "archived"])
        .select("service_revision")
        .maybeSingle();
      if (error) {
        logger.warn("[grupos.ingest] conversa de grupo fechada não reaberta", {
          organization_id: org,
          conversation_id: conversationId,
          causa: error.message,
        });
        return;
      }
      // Não reabriu (a conversa já estava aberta, ou outra corrida reabriu
      // antes): não há episódio novo para carimbar.
      const revisao = (data as { service_revision: number } | null)?.service_revision;
      if (revisao === undefined || revisao === null || messageId === undefined) return;
      const { error: erroCarimbo } = await admin
        .from("messages")
        .update({ service_revision: revisao })
        .eq("organization_id", org)
        .eq("conversation_id", conversationId)
        .eq("id", messageId)
        .eq("direction", "inbound")
        .is("service_revision", null);
      if (erroCarimbo) {
        logger.warn("[grupos.ingest] recebida que reabriu o grupo ficou sem revisão", {
          organization_id: org,
          conversation_id: conversationId,
          message_id: messageId,
          causa: erroCarimbo.message,
        });
      }
    },

    async marcarConversa(org, conversationId, preview, quando, direction) {
      await marcarConversaComMensagem(admin, {
        organizationId: org,
        conversationId,
        direction,
        preview,
        at: quando,
        canal: "grupo",
      });
    },

    async pedirDespachoDeIa(e) {
      // MESMO evento, MESMO payload e MESMO consumidor do turno da conversa
      // individual (`pedirDespachoDoAgente`, em `lib/channels/pos-entrada.ts`):
      // o grupo que liberou a IA entra na fila comum do engine, sem segunda
      // esteira — o drain é quem abre (ou não) o turno, e lá a régua
      // `grupoLiberaIa` é reaplicada por conta própria (defesa em profundidade).
      //
      // Falha para dentro, como lá: a mensagem JÁ está gravada (o pedido vem
      // depois do insert, e não o contrário), e um throw aqui viraria 500 para
      // o provedor do canal, que reenviaria o webhook inteiro — mensagem
      // duplicada em troca de um turno que a fila deduplicaria de qualquer
      // forma. Log estruturado é o rastro de "o grupo liberado não virou turno".
      const { error } = await admin.rpc("emit_event" as never, {
        p_event_type: "ai_agent.dispatch_requested",
        p_entity_kind: "message",
        p_entity_id: e.messageId,
        p_payload: {
          organization_id: e.organizationId,
          conversation_id: e.conversationId,
          contact_id: e.contactId,
          channel_session_id: e.channelSessionId,
          inbound_message_id: e.messageId,
        },
        p_metadata: { source: "grupo_ingest" },
        p_organization_id: e.organizationId,
      } as never);
      if (error) {
        logger.warn("[grupos.ingest] pedido de turno da IA não emitido", {
          organization_id: e.organizationId,
          conversation_id: e.conversationId,
          message_id: e.messageId,
          causa: error.message,
        });
      }
    },
  };
}
