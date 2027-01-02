// `OutboundMedia` é reusado, não redefinido: um segundo tipo com os mesmos 4
// campos diverge em silêncio na primeira vez que um lado ganhar um campo. Só o
// TIPO atravessa (`import type` some na compilação) — o seam não carrega código
// do provider. Quando a Fase 3 absorver `lib/waha/`, este é o único ponteiro a
// mudar de casa.
import type { SendMessageInput } from "@/lib/schemas";
import type { FetchedMedia } from "@/lib/messaging/media/types";
import type { OutboundMedia } from "@/lib/waha/media-send";
import type { TemplateContract } from "@/lib/channels/meta/template-contract";
import type { ContatoDoAparelho } from "@/lib/waha/client";
import type { DefeitoDoNumero } from "./defeito-do-numero";

// O tipo do contato do aparelho ATRAVESSA o seam como tipo só (o import some na
// compilação), do mesmo jeito do `OutboundMedia` acima: quem fora daqui precisa
// tipar a lista que o canal devolve importa DESTE módulo, não de `lib/waha/` —
// e o lint de canal reprovaria o caminho.
export type { OutboundMedia, ContatoDoAparelho };

export type ChannelProvider =
  | "waha"
  | "meta_cloud"
  | "zernio"
  | "zernio_social"
  | "wacalls"
  | "datafy"
  /**
   * Bot do Telegram, o do @BotFather (#3440). Entra com o TIPO, e não como uma
   * variação de um dos canais de WhatsApp, porque o endereço dele não é
   * telefone: é o `chat_id` que o próprio bot recebe no update. Ver
   * `./adapters/telegram.ts` e a ausência dele em `PROVIDERS_DE_TELEFONE`.
   */
  | "telegram"
  /**
   * SMS (#4415). O provider é o FORNECEDOR (como `waha` e `datafy`), não o
   * canal: a conversa que ele abre é do canal sms (sem aspas aqui: o teste
   * de vocabulário lê as aspas deste bloco como provider), e um segundo
   * fornecedor de SMS entra depois como outra linha, sem renomear nada. O
   * endereço é o telefone, então ele está em `PROVIDERS_DE_TELEFONE` e o
   * contato é o mesmo do WhatsApp. Ver `./adapters/twilio.ts`.
   */
  | "twilio"
  /**
   * Chat no site (Spec 36): o widget que o visitante abre no próprio site da
   * empresa. Sem telefone e sem rede por trás — o endereço é o `visitante_id` da
   * conversa. Ver `./adapters/webchat.ts` e a ausência dele em `PROVIDERS_DE_TELEFONE`.
   */
  | "webchat"
  /**
   * WhatsApp por QR Code em provedor HOSPEDADO (#4917). Mesmo canal de conversa
   * do `waha` — a diferença é onde a instância roda e quem cuida do proxy.
   * O `sessionRef` é o id da instância no provedor (`uazapi_instance_id`).
   */
  | "uazapi";

/**
 * Os providers que transportam MENSAGEM — o subconjunto sobre o qual a matriz
 * de capabilities, os adapters e as fontes de template fazem sentido.
 *
 * `wacalls` (spec 18) mora em `channel_sessions` porque o que ele tem é
 * exatamente o que aquela tabela modela — pareamento por QR, `status`,
 * `archived_at`, jid, uma linha por organização — e porque `voice_calls` já
 * aponta para ela. O que ele NÃO é: um canal por onde texto entra ou sai.
 *
 * Distinguir os dois no TIPO, e não numa condicional espalhada, é o que faz o
 * compilador cobrar a decisão em cada lugar que perguntava "qual canal é este?"
 * presumindo que a resposta sempre sabe mandar recado. Antes disto o CHECK do
 * banco já aceitava `'wacalls'` enquanto este union não — e uma organização que
 * pareasse voz derrubava `getAdapter` com `unknown_channel_provider`.
 */
export type ProviderDeMensagem = Exclude<ChannelProvider, "wacalls">;

/** O que o canal faz com a nota de voz da IA — ver `ChannelCapabilities.voiceNote`. */
export type NotaDeVoz = "server-convert" | "opus-only" | "wav-only" | "none";

export interface ChannelCapabilities {
  /** Pode enviar texto livre a qualquer momento? false = exige template fora da janela. */
  freeformOutsideWindow: boolean;
  /** A plataforma hospeda definições de mensagem que precisam de aprovação prévia. */
  requiresTemplates: boolean;
  /**
   * O canal permite CRIAR e EDITAR essas definições pela API — ou só lê as que
   * já existem?
   *
   * Distinta de `requiresTemplates`, e a diferença não é sutil: um canal pode
   * exigir template (e portanto travar o envio fora da janela) e ainda assim
   * não deixar ninguém criar um sem entrar no painel da plataforma. Quem só lê
   * precisa mandar o operador para fora do CRM; quem escreve não. É a pergunta
   * que a tela faz para decidir se mostra o botão "criar", e sem ela a tela
   * teria que perguntar QUAL canal é — que é o que o invariante 1 proíbe.
   */
  canManageTemplates: boolean;
  /** Há risco de banimento por volume/padrão → arma throttle, warm-up e cap. */
  banRisk: boolean;
  /** Intervalo mínimo imposto PELA PLATAFORMA entre msgs ao mesmo destinatário (ms). */
  minIntervalMs: number | null;
  /**
   * O que o canal faz com a NOTA DE VOZ que sai daqui:
   *   - 'server-convert' = o canal converte áudio (recebe mp3);
   *   - 'opus-only' = precisamos entregar ogg/opus mono;
   *   - 'wav-only' = precisamos entregar WAV (PCM) — o que a DM do Instagram
   *     aceita dos formatos que sabemos produzir sem ffmpeg;
   *   - 'none' = este canal não entrega nota de voz nossa — o agente responde
   *     em texto, e a tela do agente diz isso. Existe para não mentir com um
   *     dos de cima num canal onde todo envio de áudio é recusado.
   *
   * Num provedor que serve várias redes, o valor daqui é o da rede NÃO medida;
   * a rede medida sobrepõe por `notaDeVozDoCanal` (`./capabilities.ts`).
   */
  voiceNote: NotaDeVoz;
  groups: "full" | "limited" | "none";
  /** Mensagem entregue gera custo → decisões de envio precisam considerar orçamento. */
  costPerMessage: boolean;
  /** O atendente pode editar e apagar para todos uma mensagem já enviada. */
  alteraMensagemEnviada: boolean;
  /** O adapter deste canal aceita reagir a mensagens. */
  podeReagir: boolean;
  /**
   * O PROVEDOR faz a transmissão: recebe a lista inteira e um modelo, e manda a
   * todos de uma vez, com o relatório por destinatário (migration 0712). É o que
   * liga a terceira velocidade da campanha. Os valores do modelo são os mesmos
   * para todos — o provedor não recebe valor por destinatário.
   */
  transmissao: boolean;
  /**
   * O canal deixa LER, em bloco e paginado, a AGENDA DE CONTATOS do aparelho
   * pareado — o que o número da empresa salvou no celular?
   *
   * Nasce de uma diferença física entre os canais: só quem conversa com um
   * aparelho de verdade tem uma agenda do aparelho para devolver; um canal
   * expõe os contatos que já passaram por ele, não a lista salva no celular.
   *
   * É a pergunta que a tela faz para decidir se OFFERECE o gesto ("Sincronizar
   * agenda do celular", #2736) — declarativa porque a tela não tem adapter em
   * mãos, e perguntar QUAL provider é justamente o que o invariante 1 da
   * doutrina proíbe. Quem executa o gesto confirma do mesmo jeito, pela
   * presença do método `listPhonebook` no adapter.
   */
  phonebook: boolean;
  /**
   * O canal expõe as ETIQUETAS do WhatsApp Business (as do aplicativo) e as
   * conversas de cada uma?
   *
   * Nasce da mesma diferença física de `phonebook`: as etiquetas são do
   * aplicativo com aparelho pareado, e o transporte que conversa com ele as
   * devolve por REST (`GET /api/{sessão}/labels` e
   * `GET /api/{sessão}/labels/{id}/chats`). A API oficial não tem o conceito —
   * lá o marcador é `conversation` da WABA, que este produto não espelha.
   *
   * É a pergunta que a tela faz para decidir se OFERECE "Importar etiquetas do
   * WhatsApp" (#5296, saída 3); quem executa confirma de novo pela presença de
   * `listLabels`/`listLabelChats` no adapter.
   */
  whatsappLabels: boolean;
  /**
   * O canal publica STATUS (o recado de imagem que some em 24 horas)?
   *
   * Nasce de uma diferença de plataforma, não de gosto: o Status é do app do
   * WhatsApp, e só quem fala com um APARELHO pareado tem o endpoint que publica
   * nele. A API oficial (a Meta e os intermediários que a espelham) não tem o
   * gesto — não é restrição de janela nem de template, é ausência de rota.
   *
   * É a resposta declarativa que a tela e a ferramenta consultam ANTES de
   * oferecer a publicação; quem executa confirma de novo pela presença de
   * `publishStatus` no adapter. Canal que responde `false` não é erro: é o
   * canal dizendo que a operação não existe ali.
   */
  statusUpdates: boolean;
  /**
   * O canal devolve a VENDA à plataforma de anúncios (Meta) pela conversa?
   *
   * É a pergunta que a tela de Conversões faz antes de oferecer "Enviar vendas
   * pelo canal da conversa": a chave só tem efeito quando alguma conexão da
   * organização responde `true`. Quem conversa por QR Code ou pela API oficial
   * direta não tem a ponte — a venda sai pela conexão direta (conjunto de dados
   * e token), e ligar a chave ali seria uma promessa que nada cumpre.
   *
   * A resposta declarativa é a da tela; quem executa confirma de novo pela
   * presença de `reportConversion` no adapter, e o teste de matriz reprova
   * qualquer divergência entre as duas, nos dois sentidos.
   */
  reportaConversao: boolean;
  /**
   * O canal marca como lidas mensagens ESPECÍFICAS, pelos ids que o envelope
   * traz em `readExternalIds` (o visto azul, #2981/#5015)?
   *
   * É a pergunta que o envio faz antes de ler o histórico da conversa atrás
   * desses ids: canal que responde `false` ignora o campo, e a leitura seria
   * trabalho jogado fora no caminho da resposta.
   */
  marcaLidasPorMensagem: boolean;
  /**
   * O canal grava o `ack` de entrega POR MENSAGEM na linha de `messages`?
   *
   * É a coluna que `lib/channels/sinal-do-envio-sem-ack.ts` lê para saber se um
   * envio foi confirmado. Num canal que não a preenche (o `ack` fica nulo para
   * sempre), todo envio pareceria sem confirmação: o sinal daria falso alarme em
   * massa e o operador aprenderia a ignorá-lo. Por isso o detector pergunta
   * isto em vez de perguntar QUAL é o canal (invariante 1 da doutrina).
   *
   * Medido: só o transporte com aparelho pareado devolve `ack` por mensagem
   * (`lib/waha/ingest.ts`, `handleAck`). Os canais oficiais confirmam entrega
   * por outro caminho (`delivered_at`), que este sinal não usa.
   */
  confirmaAckPorMensagem: boolean;
  /**
   * O adapter deste canal entrega uma imagem como FIGURINHA (`type = 'sticker'`):
   * solta, sem balão e sem legenda, do jeito que o WhatsApp mostra.
   *
   * Medido no transporte com aparelho pareado: o WAHA tem `POST /api/sendSticker`
   * e o motor NOWEB o implementa (`session.noweb.core.js`, `sendSticker`). Canal
   * sem a capacidade recebe o mesmo arquivo como IMAGEM comum
   * (`tipoDoEnvioNoCanal`, `lib/messaging/media/enviar-como.ts`) — nunca uma
   * recusa: o operador pediu para o arquivo chegar, e ele chega.
   */
  figurinha: boolean;
  /**
   * O adapter deste canal entrega um vídeo como NOTA DE VÍDEO (o "vídeo
   * bolinha": recortado em círculo, sem legenda). No WAHA é a flag `asNote` do
   * `sendVideo` (vira `ptv` no NOWEB). Canal sem a capacidade recebe o vídeo
   * comum, com a mesma regra de `figurinha`.
   */
  notaDeVideo: boolean;
}

/**
 * O vocabulário de tipo de mensagem de saída tem UMA fonte: o schema de entrada
 * da API. A Task 3 escreveu aqui uma lista à mão de 5 valores, mas o handler
 * passa `input.type`, que tem 8 (`document`, `sticker`, `location`, `contact`
 * também chegam) — a lista curta não compilava contra o chamador real. Derivar
 * evita a divergência silenciosa na próxima vez que o schema crescer.
 */
export type OutboundKind = SendMessageInput["type"];

/** O que o CRM sabe sobre o destinatário. Quem traduz para o endereço do canal é o adapter. */
export interface RecipientInput {
  isGroup: boolean;
  groupChatId: string | null;
  phoneNumber: string | null | undefined;
  /** `contacts.wa_identity` (migration 0027): 'phone:+E164' | 'lid:<digits>' | null. */
  waIdentity: string | null | undefined;
  /**
   * `contacts.wa_lid` (0122). Separado de `waIdentity` porque esta é GERADA com
   * o telefone na frente: contato @lid que ganha número deixa de casar em
   * `waIdentity.startsWith("lid:")` — justo o caso que a regra protege.
   */
  waLid?: string | null | undefined;
  /**
   * Endereço (chat) da última mensagem RECEBIDA na conversa, só quando a ficha
   * tem telefone extra. Com dois números na mesma ficha, responder pelo principal
   * sairia por número que a pessoa não usou nesta conversa; a resposta vai, então,
   * pelo número que ela escreveu. Vem preenchido só nesse caso: ficha sem extra
   * segue pela regra de sempre (`waLid`, depois o principal).
   */
  ultimoRecebidoChatId?: string | null;
}

/** Contato compartilhado (vcard) — só `kind: "contact"`. */
export interface OutboundContact {
  fullName: string;
  phoneNumber: string;
  whatsappId: string;
  vcard: string;
}

/** Um grupo em que o número está. Só canais com capacidade `groups` diferente de "none". */
export interface ChannelGroup {
  chatId: string;
  subject: string | null;
}

/**
 * Uma etiqueta do WhatsApp Business, como o transporte a devolve (#5296).
 *
 * `tipo` é o `type` do WhatsApp — `5` personalizada, `4` modelo, ausente/`0`
 * antiga, `1` Não lidas, `2` Grupos, `3` Favoritos, `16` Leads —, e é o campo
 * que separa etiqueta de NEGÓCIO de lista embutida do aplicativo. `ativa`
 * `false` é lista que o usuário desligou; `null` = o provedor não informou.
 */
export interface ChannelLabel {
  id: string;
  nome: string;
  tipo: number | null;
  ativa: boolean | null;
}

/**
 * A organização em nome de quem a operação de canal acontece.
 *
 * Existe porque `sessionRef` sozinho NÃO identifica uma linha: ele é um
 * identificador do PROVIDER (número da Cloud API, conta do intermediado), e nada
 * impedia duas organizações de terem o mesmo. Quem resolvia credencial por ele
 * fazia `.eq("<ref>", ...)` num client de service role — que bypassa RLS — e o
 * `maybeSingle()` com duas linhas devolve `data: null` **com erro**
 * (`PGRST116`), não a linha errada. Como o erro era descartado, o desfecho era o
 * fallback do env: a mensagem saía pela conta do `.env`, não pela da organização
 * (issue #236).
 *
 * O campo é OBRIGATÓRIO de propósito. Opcional deixaria o chamador esquecê-lo em
 * silêncio, que é exatamente a classe de defeito que ele fecha — assim o
 * typecheck cobra em todo call site.
 *
 * O valor vem de FONTE CONFIÁVEL (sessão do cookie, linha já escopada, token do
 * webhook), **nunca do corpo** de um payload externo.
 */
export interface ChannelTenantScope {
  organizationId: string;
}

export interface OutboundEnvelope extends ChannelTenantScope {
  /** Callback interno: revalida a origem depois do preparo assíncrono e antes do transporte. */
  beforeSend?: () => Promise<void>;
  /**
   * `messages.id` da linha gravada antes do envio: a identidade durável desta
   * operação. O canal que aceita id pré-gerado deriva dele o id da mensagem.
   */
  messageId?: string;
  /** Identificador da sessão/número no provider (WAHA: nome da sessão). */
  sessionRef: string;
  /** Endereço já resolvido por `resolveRecipient`. */
  to: string;
  kind: OutboundKind;
  body?: string;
  media?: OutboundMedia;
  /** Cartão de contato — preenchido quando `kind === "contact"`. */
  contact?: OutboundContact;
  /**
   * Id que o PROVIDER dá a esta thread, quando ele endereça por thread própria
   * em vez de por telefone (`conversations.provider_conversation_id`).
   *
   * OPCIONAL porque a maioria dos canais não precisa: quem deriva o
   * destinatário do contato (chatId, E.164) ignora este campo, e os adapters
   * existentes não mudam uma linha por causa dele.
   *
   * Existe porque `resolveRecipient` recebe o CONTATO, e há provider cujo
   * endereço não sai do contato: é um id que ele mesmo inventa e entrega pelo
   * webhook. Sem carregá-lo aqui, o adapter teria que ir ao banco buscá-lo — e
   * adapter que consulta banco deixa de ser tradutor de formato, que é a única
   * coisa que `docs/doctrine/restricao-de-canal.md` permite que ele seja.
   *
   * `undefined` = não há id conhecido para esta thread. Não é erro: é o estado
   * normal antes do primeiro contato, e o adapter que precisa dele decide o que
   * fazer (tipicamente, abrir a conversa com template).
   */
  providerConversationId?: string | null;
  /**
   * A mensagem que ESTA responde, pelo id que o PROVIDER conhece.
   *
   * É o `external_id` da linha citada (para WhatsApp, o `wamid`) — não o `id`
   * da nossa tabela, que o provider nunca viu. Quem monta o envelope resolve
   * essa tradução; o adapter só repassa.
   *
   * OPCIONAL, e canal que não sabe citar simplesmente ignora: a citação é
   * enfeite da conversa, nunca condição de envio. Um canal recusar a mensagem
   * inteira porque não sabe citar seria trocar a mensagem pelo enfeite.
   *
   * `undefined` = envio solto, que é o caso comum.
   */
  replyToExternalId?: string | null;
  /**
   * Quem esta mensagem MENCIONA num grupo (#5879), como JID do participante
   * (`<dígitos>@lid` ou `<dígitos>@c.us`). O corpo já leva `@<dígitos>` de cada
   * um — ou `@todos`, quando a lista é o grupo inteiro.
   *
   * Mesma régua do `replyToExternalId`: OPCIONAL, e canal que não sabe
   * mencionar ignora. A menção é enfeite da conversa; recusar a mensagem por
   * não saber mencionar seria trocar a mensagem pelo enfeite. Só o caminho de
   * TEXTO a leva — quem monta o envelope não a põe em mídia nem em cartão.
   *
   * `undefined` (ou lista vazia) = ninguém mencionado, o caso comum.
   */
  mentions?: string[];
  /**
   * As mensagens do cliente que ESTA resposta lê, pelo id que o PROVIDER conhece
   * (`messages.external_id` das linhas de entrada) — para o canal marcá-las como
   * lidas depois do envio (o visto azul, #2981).
   *
   * Existe porque há transporte que só sabe marcar por mensagem: o NOWEB sem
   * "Guardar histórico" recusa o "li a conversa inteira" (#5015). Quem monta o
   * envelope lê o banco e resolve a lista; o adapter só repassa — mesma divisão
   * do `replyToExternalId`, e pelo mesmo motivo (adapter não lê banco,
   * `docs/doctrine/restricao-de-canal.md`).
   *
   * OPCIONAL: `undefined` (ou lista vazia) = não há ids conhecidos, e o canal
   * faz o que fazia antes — "li a conversa inteira", que vale para quem tem o
   * store ligado. Canal que não marca leitura ignora o campo.
   */
  readExternalIds?: string[];
}

/**
 * O que a conexão por QR devolve: a imagem do código (data URL/base64) ou o
 * código de pareamento, quando o provedor oferece os dois. `status` é o estado
 * bruto relatado pelo provedor; quem interpreta é o chamador.
 */
export interface ChannelQrConnectResult {
  qr: string | null;
  pairCode: string | null;
  status: string | null;
  detail: string | null;
}

/**
 * Quem vê a publicação de Status — e a omissão é o desenho.
 *
 * `todos` precisa ser dito (`{ tipo: "todos" }`), nunca deduzido de uma lista
 * vazia: no transporte, lista vazia e "sem lista" são a MESMA coisa, e o
 * acidente que isso cria é a peça de marketing aparecendo para o número
 * inteiro sem ninguém ter pedido. Forçar a escolha explícita deixa o default
 * do produto fora do alcance de um array que veio vazio por engano.
 */
export type PublicoDoStatus =
  | { tipo: "contatos"; /** Só dígitos, E.164 sem `+` (oito a quinze). */ numeros: string[] }
  | { tipo: "todos" };

/** O que a publicação de Status leva — ver `ChannelAdapter.publishStatus`. */
export interface PublishStatusInput extends ChannelTenantScope {
  /** Identificador da sessão/número no provider (WAHA: nome da sessão). */
  sessionRef: string;
  imagem: {
    mime: "image/jpeg" | "image/png";
    /** Base64 sem o prefixo `data:`. */
    base64: string;
  };
  /** Legenda curta que acompanha a imagem. */
  legenda?: string;
  publico: PublicoDoStatus;
}

/**
 * Uma conversão no vocabulário neutro que o canal traduz — ver
 * `ChannelAdapter.reportConversion`. A venda (`Purchase`) e os eventos de ETAPA
 * da Meta que o canal sabe repassar (`InitiateCheckout`, `LeadSubmitted`,
 * `AddToCart`, `QualifiedLead`, `ViewContent`), que saem sem valor.
 */
export interface ChannelConversionInput extends ChannelTenantScope {
  sessionRef: string;
  /** Id da conversa NO provedor — o vínculo mais forte com o clique do anúncio. */
  providerConversationId: string | null;
  /** Só dígitos (E.164 sem `+`). Reforço de casamento, nunca o único. */
  phone: string | null;
  event: "Purchase" | "InitiateCheckout" | "LeadSubmitted" | "AddToCart" | "QualifiedLead" | "ViewContent";
  /** Chave de deduplicação na plataforma: o mesmo id nunca conta duas vezes. */
  eventId: string;
  occurredAt: Date;
  /** `null` no evento de etapa, que sai sem valor. */
  valueCents: number | null;
  currency: string;
}

/** O desfecho já classificado pelo canal, que é quem lê a resposta crua. */
export type ChannelConversionResult =
  | { outcome: "ok"; detail?: string }
  | { outcome: "retry"; detail: string; retryInMs?: number }
  | { outcome: "rejected"; detail: string };

/**
 * O tradutor de formato de UM canal — e nada mais.
 *
 * Adapter NÃO decide se pode enviar: janela de 24h, cap diário, horário
 * comercial, retry e throttle são da cadeia `before_send`. Um `if` de negócio
 * aqui dentro é o defeito que `docs/doctrine/restricao-de-canal.md` existe para
 * evitar — quem quiser saber o que o canal permite pergunta a `capabilitiesOf`.
 */
export interface ChannelAdapter {
  provider: ChannelProvider;
  /** null = não há endereço possível para este contato neste canal. */
  resolveRecipient(input: RecipientInput): string | null;
  /**
   * O canal tem credencial para enviar? Perguntado ANTES de `send` porque
   * `{externalId: null}` colapsa "não tentei" com "tentei e a resposta não
   * trouxe id" — desfechos que o chamador grava de forma diferente.
   */
  isConfigured(): boolean;
  /** externalId null = canal não configurado (noop) ou resposta sem id reconhecível. */
  send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }>;
  /**
   * Códigos que o chamador grava em `metadata`/`error_code`. Vivem NO ADAPTER
   * porque carregam nome de provider, e o lint da Task 7 proíbe esse nome fora
   * de `lib/channels/`. Quem chama escreve o que o adapter disser.
   */
  readonly codes: {
    notConfigured: string;
    sendFailed: string;
    unknownError: string;
    /**
     * O canal pediu para DESACELERAR — não é falha da mensagem: muitas para a
     * mesma pessoa (~10 por minuto, 131056 da plataforma) ou a conta limitada
     * (429 com `Retry-After`). O handler de envio trata como `queued` e pede a
     * nova tentativa (`lib/messaging/reenvio-desacelerado.ts`) para a mensagem
     * sem outro dono; falhar uma mensagem que sairia daqui a um minuto é perder
     * venda por pressa. Opcional: canal que não distingue segue `failed`.
     */
    throttled?: string;
  };

  /**
   * URL da foto de perfil do contato, ou null quando não há (sem foto,
   * privacidade fechada, canal fora do ar).
   *
   * OPCIONAL de propósito: nem todo canal expõe isso. Quem chama testa a
   * presença do método antes de usar, em vez de perguntar QUAL provider é —
   * que é justamente o que o lint de canal proíbe fora daqui.
   *
   * A URL devolvida costuma ser ASSINADA E TEMPORÁRIA (no WhatsApp, ~9 dias
   * medidos). Quem chama deve BAIXAR e persistir, nunca guardar a URL.
   */
  fetchProfilePictureUrl?(input: ChannelTenantScope & {
    sessionRef: string;
    recipient: string;
  }): Promise<string | null>;

  /**
   * Todas as formas sob as quais ESTE canal pode ter registrado a MESMA mensagem
   * que acabou de ser enviada — para reconhecer o eco do próprio envio quando ele
   * volta pelo webhook.
   *
   * Existe porque alguns canais são assimétricos: a resposta do envio e o
   * webhook do eco trazem pontas diferentes do mesmo identificador, e comparar
   * as duas strings direto nunca casa. Que formas são essas é conhecimento do
   * canal, não de quem envia — por isso mora aqui e não no handler, que é
   * justamente o que o lint de canal impede.
   *
   * OPCIONAL: um canal simétrico (mesmo id nos dois lados) não implementa, e
   * quem chama cai no próprio `externalId`.
   */
  echoExternalIds?(input: { externalId: string; recipient: string }): string[];

  /**
   * O canal TEM a mensagem deste envio? Perguntado quando a resposta do envio se
   * perdeu. Só devolve o id com prova exata (o id derivado de `messageId`);
   * `null` = sem prova, e o envio fica incerto. "Não achei" também é `null`: o
   * canal pode ainda estar processando o pedido. `recusada` = o canal tem a
   * mensagem e a marcou com ERRO: ela não foi entregue, e não é prova de envio.
   *
   * OPCIONAL: canal que não sabe consultar por uma identidade nossa não implementa.
   */
  confirmarEnvio?(input: {
    sessionRef: string;
    recipient: string;
    messageId: string;
  }): Promise<{ externalId: string; recusada?: boolean } | null>;

  /**
   * A forma CANÔNICA de gravar `messages.external_id` de uma mensagem que este
   * canal acabou de aceitar — a mesma que o `unique (organization_id,
   * external_id)` usa para recusar a segunda linha.
   *
   * Existe porque a resposta de envio e o webhook do eco podem devolver PONTAS
   * DIFERENTES do mesmo id (a cauda × o id completo, no WhatsApp). Gravar um
   * lado numa forma e o outro noutra é o defeito da issue #196: os dois lados
   * escrevem strings diferentes do mesmo identificador, o unique fica mudo e a
   * janela entre o `SELECT` do dedup e o `INSERT` nasce a segunda linha com a
   * mesma frase. Normalizar no PONTO DE ESCRITA fecha a janela sem migration e
   * sem backfill — quem lê (`handleAck`, `echoExternalIds`) já procura as duas
   * formas.
   *
   * É conhecimento do CANAL, não de quem envia — por isso mora aqui e não no
   * handler, que é justamente o que o lint de canal impede.
   *
   * OPCIONAL: um canal cujo id já é único e simétrico não implementa, e quem
   * chama grava o `externalId` exatamente como veio.
   */
  canonicalExternalId?(externalId: string, recipient: string): string;

  /**
   * O telefone por trás de um identificador opaco, quando o canal souber.
   *
   * OPCIONAL: nem todo canal tem identidade opaca, e nem todo que tem sabe
   * traduzir. `null` significa "ainda não sei" — não "não existe" —, então quem
   * chama pode tentar de novo depois sem tratar como erro.
   *
   * Existe porque um contato identificado só por id opaco fica sem número na
   * tela, e o atendente não sabe para quem está falando. Quem pergunta não
   * precisa saber QUAL canal traduz: testa a presença do método.
   */
  resolvePhoneForIdentity?(
    input: ChannelTenantScope & { sessionRef: string; identity: string },
  ): Promise<string | null>;

  /**
   * O nome salvo na agenda do aparelho ligado a este canal, e o apelido do perfil.
   *
   * OPCIONAL: nem todo canal tem agenda. `null` significa que a pergunta nem
   * saiu (transporte fora, canal sem o método). Um objeto com os dois campos
   * nulos significa que o canal respondeu e não tinha nome — quem chama
   * carimba e tenta de novo depois, em vez de perguntar a mesma pessoa para
   * sempre.
   *
   * `agenda` é o nome que o dono do número GRAVOU no celular. `perfil` é o
   * apelido que a própria pessoa pôs no WhatsApp. Quem chama não precisa saber
   * QUAL canal guarda a agenda: testa a presença do método.
   */
  resolveAddressBookName?(
    input: ChannelTenantScope & {
      sessionRef: string;
      phone: string | null;
      lid: string | null;
    },
  ): Promise<{ agenda: string | null; perfil: string | null } | null>;

  /**
   * O número, em dígitos, pelo qual este canal REGISTRA um telefone — `null`
   * quando não souber, quando o número não existir ou quando só houver
   * identidade opaca.
   *
   * Existe porque o cadastro guarda o celular brasileiro COM o nono dígito e o
   * WhatsApp registra muito deles SEM. Quem precisa do endereço exato fora do
   * envio de mensagem — a chamada de voz, que disca por dígitos e não pergunta
   * nada a ninguém — pede aqui, testando a presença do método em vez de
   * perguntar QUAL provider é.
   *
   * OPCIONAL: só implementa quem consegue perguntar à plataforma.
   */
  resolveRegisteredPhone?(
    input: ChannelTenantScope & { sessionRef: string; phone: string },
  ): Promise<string | null>;

  /**
   * O telefone TEM conta nesta plataforma? Pergunta sem enviar nada — a
   * prospecção a faz antes de abordar uma empresa (`lib/prospecting/whatsapp.ts`).
   *
   * TRÊS respostas, e a terceira é a que importa: `true`/`false` é o que a
   * plataforma disse; `null` é "não deu para saber" (transporte fora, sessão
   * caindo). Quem chama NUNCA lê `null` como "não tem" — descartaria uma empresa
   * porque o servidor piscou. É por isso que não reaproveita
   * `resolveRegisteredPhone`, que devolve `null` também para "não existe" e para
   * quem só tem identidade opaca (que TEM conta).
   *
   * OPCIONAL: só implementa quem consegue perguntar à plataforma; quem chama
   * testa a presença (ou usa `provedoresQueConferemNumero`), nunca o nome.
   */
  numeroTemConta?(
    input: ChannelTenantScope & { sessionRef: string; phone: string },
  ): Promise<boolean | null>;

  /**
   * Quem está num GRUPO — a lista de quem a equipe pode mencionar (#5879).
   *
   * `jid` é o endereço que o envio passa em `OutboundEnvelope.mentions`; `lid`
   * e `phone` (E.164) são o que o CRM usa para achar o contato e o nome.
   * LANÇA quando a plataforma não respondeu — quem chama decide falhar macio.
   *
   * OPCIONAL: só implementa quem sabe mencionar. A resposta declarativa da
   * mesma pergunta, para quem decide sem um adapter em mãos (a tela), é
   * `canalMencionaEmGrupo` (`lib/channels/mencao-em-grupo.ts`), e um teste
   * confere que as duas não divergem.
   */
  participantesDoGrupo?(input: {
    sessionRef: string;
    groupChatId: string;
  }): Promise<Array<{ jid: string; lid: string | null; phone: string | null }>>;

  /**
   * Gestão das definições aprovadas — criar, editar, apagar.
   *
   * OPCIONAL pelo mesmo motivo dos dois métodos acima: nem todo canal expõe
   * isso, e quem chama testa a presença em vez de perguntar QUAL provider é.
   * A capability `canManageTemplates` é a resposta declarativa da mesma
   * pergunta, para quem precisa decidir ANTES de ter um adapter em mãos (uma
   * tela, por exemplo).
   *
   * O adapter continua burro: traduz formato e devolve o que a plataforma
   * disse. Ele NÃO decide se um template é válido, não espelha no banco e não
   * conhece `contract_hash` — isso é de quem sincroniza.
   */
  templates?: ChannelTemplateOps;

  /**
   * Reporta uma venda à plataforma de anúncios PELO CANAL, quando o canal
   * intermediado já tem a ponte configurada do lado dele (o conjunto de dados
   * da plataforma ligado ao número, na tela do provedor).
   *
   * Existe porque, nesse arranjo, quem guarda o vínculo com o anúncio é o
   * canal: o CRM não precisa de token nem de dataset próprios para a venda
   * chegar. Quem chama (`lib/conversoes/`, via `conversao-pelo-canal.ts`) testa
   * a presença do método em vez de perguntar QUAL provider é — o lint de canal
   * proíbe o nome fora daqui.
   *
   * NUNCA lança: devolve o desfecho classificado. A diferença entre "tente de
   * novo" e "precisa de gente" é do canal, que é quem lê a resposta crua.
   */
  reportConversion?(input: ChannelConversionInput): Promise<ChannelConversionResult>;

  /**
   * Acende o "digitando…" na conversa do cliente.
   *
   * Existe porque o agente de IA responde no instante em que o modelo termina,
   * e isso é inconfundivelmente robótico do lado de quem recebe. O conserto tem
   * duas metades — esperar um tempo proporcional ao texto (que é de quem envia,
   * e vale em qualquer canal) e MOSTRAR que está digitando (que é do canal, e é
   * esta). Ver `lib/agent-engine/agent/atraso-humano.ts`.
   *
   * OPCIONAL como os demais: canal que não sabe sinalizar presença não
   * implementa, e quem chama testa a presença do método em vez de perguntar
   * QUAL provider é. Sem ele o cliente ainda ganha a espera — que é a parte do
   * conserto que carrega o valor.
   *
   * LANÇA quando o transporte recusa, e é de propósito: a decisão de engolir é
   * de quem chama (o indicador é decoração; a mensagem é o produto), e engolir
   * aqui esconderia de todo chamador futuro que a chamada nem chega.
   *
   * `inboundExternalId` é o `messages.external_id` da última mensagem que o
   * cliente mandou nesta conversa, ou `null` quando não há. Há canal que não
   * acende presença por conversa, e sim "respondendo a esta mensagem" — o
   * oficial é assim, e sem o id ele não tem o que sinalizar. Quem não precisa
   * ignora o campo.
   */
  signalTyping?(input: ChannelTenantScope & {
    sessionRef: string;
    recipient: string;
    inboundExternalId: string | null;
  }): Promise<void>;

  /**
   * Troca o texto de uma mensagem que o próprio atendente já enviou.
   *
   * `externalId` é o que o CRM gravou (`messages.external_id`); `recipient` é o
   * endereço de `resolveRecipient`, ou `null` quando não há. Como o canal monta
   * o id completo a partir dos dois é conhecimento dele, não da rota. Lança
   * `recipient_unavailable` quando não dá para endereçar a mensagem.
   *
   * OPCIONAL como os demais: a tela pergunta `alteraMensagemEnviada` e a rota
   * testa a presença do método em vez de perguntar QUAL provider é.
   */
  editMessage?(input: ChannelTenantScope & {
    sessionRef: string;
    recipient: string | null;
    externalId: string;
    text: string;
  }): Promise<void>;

  /** Reage à mensagem existente; sem id retornado o transporte depende do eco. */
  sendReaction?(input: ChannelTenantScope & {
    sessionRef: string;
    recipient: string | null;
    externalId: string;
    emoji: string;
  }): Promise<{ externalId: string | null }>;

  /** Apaga para todos uma mensagem enviada. Mesmo contrato de `editMessage`. */
  revokeMessage?(input: ChannelTenantScope & {
    sessionRef: string;
    recipient: string | null;
    externalId: string;
  }): Promise<void>;

  /**
   * Publica uma IMAGEM no Status do número (#3397) — o recado que some em 24h,
   * visível só para o público escolhido.
   *
   * Existe porque Status NÃO é mensagem: não tem destinatário, não abre
   * conversa, não entra no histórico de ninguém e não aceita texto solto. Quem
   * publica escolhe um PÚBLICO — a lista de telefones ou o número inteiro —, e
   * quem sabe montar esse endereço é o canal, não a feature. Antes disto a
   * publicação existia como chamada direta ao provedor, fora do seam, e por
   * isso (a) só funcionava no transporte que ela nomeava e (b) não passava
   * pelas mesmas travas dos outros envios.
   *
   * OPCIONAL como os demais: o Status é do WhatsApp, não do produto. Quem não
   * publica Status não implementa e a capability `statusUpdates` responde
   * `false` — quem chama pergunta a ela (ou testa a presença deste método) em
   * vez de perguntar QUAL provider é, que é o que o lint de canal proíbe.
   *
   * LANÇA quando o transporte recusa: aqui não há mensagem de cliente para
   * salvar, então falha silenciosa seria pior — o operador acharia que a peça
   * foi ao ar.
   *
   * `incerto: true` é o terceiro desfecho, e não cabe em "saiu" nem em "recusou":
   * o transporte não deu resposta legível, e a publicação pode estar em curso do
   * outro lado. Lançar aqui liberaria a chave de idempotência, e o retry
   * publicaria em dobro.
   */
  publishStatus?(input: PublishStatusInput): Promise<{ externalId: string | null; incerto?: true }>;

  /**
   * A conexão está de pé AGORA? Pergunta feita ao transporte, não ao banco.
   *
   * Existe porque o banco guarda o último estado que alguém CONTOU, e a falha
   * que mais dói é justamente a que ninguém conta: o transporte cai, para de
   * mandar evento, e a coluna segue dizendo `WORKING` para sempre. Silêncio e
   * saúde ficam idênticos — foi assim que uma desconexão real passou horas
   * despercebida, descoberta só quando o dono foi olhar por conta própria.
   *
   * `reachable: false` NÃO é o mesmo que o canal estar desconectado: significa
   * que não deu para perguntar (transporte fora do ar, rede caída). A diferença
   * importa porque a ação é outra — reiniciar o serviço, não escanear um QR — e
   * porque sobrescrever o status com um erro de rede transitório trocaria uma
   * informação boa por ruído.
   *
   * OPCIONAL como os demais: canal sem sessão para consultar não implementa, e
   * quem chama testa a presença em vez de perguntar QUAL provider é.
   */
  checkHealth?(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelHealth>;

  /**
   * Pede à plataforma um QR Code novo (ou o código de pareamento, quando o
   * aparelho já tem telefone) para esta sessão. OPCIONAL como os demais: quem
   * chama testa a presença do método, nunca o nome do provider.
   */
  connectQr?(
    input: ChannelTenantScope & { sessionRef: string; phoneNumber?: string | null },
  ): Promise<ChannelQrConnectResult>;

  /** Desconecta a instância no provedor (logout do aparelho, sem apagar a sessão). */
  disconnectSession?(input: ChannelTenantScope & { sessionRef: string }): Promise<void>;

  /**
   * Reinicia a sessão do transporte SEM deslogar e SEM pedir novo pareamento —
   * o gesto que destrava a sessão que diz `WORKING` e está muda (#5557).
   *
   * Existe no seam pela mesma razão que `checkHealth`: QUANDO reiniciar é
   * decisão do vigia, mas COMO reiniciar é conhecimento do transporte, e
   * nomeá-lo fora de `lib/channels/` é o que o lint de canal proíbe. Só quem
   * tem sessão viva para reiniciar implementa; quem chama testa a presença do
   * método em vez de perguntar QUAL provider é.
   *
   * LANÇA quando o transporte recusa — quem chamou acabou de decidir que a
   * sessão está muda, e devolver "nada aconteceu" faria o teto contar um
   * restart que nunca chegou.
   */
  restartSession?(input: ChannelTenantScope & { sessionRef: string }): Promise<void>;

  /**
   * Uma PÁGINA da agenda de contatos do APARELHO pareado — o que o número da
   * empresa salvou no celular (`limit`/`offset`, com ordenação fixa lá dentro
   * para o offset não pular nem repetir linha).
   *
   * Existe porque a agenda mora no APARELHO, não no CRM: ler pede um endpoint
   * do transporte, e quem não conversa com um aparelho de verdade não tem o
   * que ler. A tela pergunta a capability `phonebook` antes de oferecer o
   * gesto; quem executa testa a presença do método em vez de perguntar QUAL
   * provider é — o que o lint de canal proíbe fora daqui.
   *
   * OPCIONAL como os demais: canal sem agenda não implementa.
   */
  listPhonebook?(input: ChannelTenantScope & {
    sessionRef: string;
    limit: number;
    offset: number;
  }): Promise<ContatoDoAparelho[]>;

  /**
   * As etiquetas do aplicativo WhatsApp Business que a sessão pareada tem
   * (#5296, saída 3). Ausente = o canal não expõe etiquetas.
   *
   * OPCIONAL como os demais: a tela pergunta a capability `whatsappLabels`
   * antes de oferecer o gesto, e quem executa testa a presença do método em
   * vez de perguntar QUAL provider é.
   */
  listLabels?(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelLabel[]>;

  /**
   * Os JIDs das conversas marcadas com uma etiqueta (`@c.us`, `@g.us`, `@lid`).
   * O filtro do que casa com contato é de `lib/contacts/etiquetas-do-whatsapp`,
   * não do adapter: grupo e `@lid` CHEGAM aqui e são contados lá.
   */
  listLabelChats?(input: ChannelTenantScope & { sessionRef: string; labelId: string }): Promise<string[]>;

  /** Grupos do número. Ausente = o canal não lista grupos. */
  listGroups?(input: { sessionRef: string }): Promise<ChannelGroup[]>;

  /** Liga/desliga o recebimento de grupos na sessão; `true` só com a troca confirmada. */
  setGroupIntake?(input: { sessionRef: string; receive: boolean }): Promise<boolean>;

  /**
   * O filtro de grupos da sessão, só para LEITURA. `ignoreGroups: true`
   * explica uma lista vazia sem que o número esteja fora de grupo nenhum
   * (#5365). `null` = não deu para ler — e aí não se declara causa.
   *
   * Opcional como os demais: canal que não expõe config não implementa.
   */
  lerFiltroDeGrupos?(input: {
    sessionRef: string;
  }): Promise<{ ignoreGroups: boolean; storeEnabled: boolean } | null>;

  /**
   * Envia uma DEFINIÇÃO APROVADA — o único caminho de volta quando a janela de
   * 24h fechou.
   *
   * Existe porque o envio de template não passava pelo seam: `_handler.ts`
   * desviava `type:'template'` para uma função que lê `META_PHONE_NUMBER_ID` e
   * `META_SYSTEM_USER_TOKEN` do ambiente e fala com a Graph API. Medido: com os
   * três canais configurados, template de QUALQUER um saía pelo número da Meta,
   * com o token da Meta. Para o canal intermediado isso não é "falha de envio":
   * é a mensagem saindo pelo número ERRADO, para o cliente certo.
   *
   * `providerConversationId` vem junto porque alguns canais abrem a conversa e
   * mandam o template no MESMO pedido quando ainda não há thread — e reaproveitam
   * a thread quando já há.
   *
   * OPCIONAL como os demais: quem não implementa continua pelo caminho antigo,
   * e quem chama testa a presença em vez de perguntar QUAL provider é.
   */
  /**
   * Baixa a mídia que o cliente MANDOU, para persistir os bytes.
   *
   * Existe porque `workers/media-persist-worker.ts` chamava `fetchWahaMedia`
   * fixo: a mídia recebida por qualquer outro canal era gravada como linha SEM
   * bytes, e o atendente via "imagem" sem imagem. Medido em produção: 423
   * persistências no canal por QR, ZERO no intermediado.
   *
   * O worker não pode perguntar QUAL canal é — o invariante 1 proíbe, e o
   * `lint:channels` reprova. Ele pede o adapter e chama isto.
   *
   * A URL é ponteiro para algo que EXPIRA e quase nunca é pública: um canal
   * assina com Bearer, outro resolve host próprio. O que cada um faz é
   * conhecimento do canal, não de quem persiste.
   *
   * OPCIONAL: canal sem mídia de entrada não implementa, e quem chama testa a
   * presença em vez de perguntar quem é.
   */
  fetchInboundMedia?(input: ChannelTenantScope & {
    sessionRef: string;
    /** A URL como o provider a anunciou. Cada canal sabe o que fazer com ela. */
    url: string;
    /** Mime declarado no webhook, quando houve. Dica, não verdade. */
    hintMime?: string | null;
  }): Promise<FetchedMedia>;

  sendTemplate?(input: ChannelTenantScope & {
    beforeSend?: () => Promise<void>;
    sessionRef: string;
    to: string;
    providerConversationId?: string | null;
    name: string;
    language: string;
    /** Valores dos `{{n}}`, na ordem em que a definição os declara. */
    values: Record<string, string>;
    /**
     * O contrato que o pré-voo conferiu (`conferirDefinicao`), quando o espelho
     * tem a definição. O transporte que precisa ORDENAR os valores — modelo
     * nomeado, texto do cabeçalho, sufixo de link de botão — lê a ordem daqui.
     * `null`/ausente: modelo fora do espelho, e vale a ordem numérica das chaves.
     */
    contrato?: TemplateContract | null;
  }): Promise<{ externalId: string | null }>;
}

/** O que o transporte respondeu quando perguntamos se está de pé. */
export interface ChannelHealth {
  /** Deu para perguntar? `false` = transporte inalcançável, não canal caído. */
  reachable: boolean;
  /** Estado relatado pelo transporte; `null` quando não deu para perguntar. */
  status: string | null;
  /** Detalhe do erro, para o corpo do aviso. Nunca credencial. */
  detail: string | null;
  /**
   * Defeitos do número de pé que esta sonda não mediu (campo ausente ou `null`):
   * não abrem aviso, e também não fecham o que está aberto.
   */
  defeitosSemMedida?: DefeitoDoNumero["tipo"][];
}

/** Definição aprovada, na forma NEUTRA — sem o vocabulário de nenhum provider. */
export interface ChannelTemplate {
  name: string;
  language: string;
  /** Vocabulário ABERTO: a plataforma cria estado novo sem avisar. */
  status: string;
  category: string | null;
  /** Payload cru como a plataforma o devolveu — a entrada de quem deriva contrato. */
  components: unknown[];
  rejectedReason?: string | null;
  parameterFormat?: string | null;
}

export interface ChannelTemplateDraft {
  name: string;
  language: string;
  category: "AUTHENTICATION" | "MARKETING" | "UTILITY";
  components: unknown[];
  parameterFormat?: "POSITIONAL" | "NAMED";
}

export interface ChannelTemplateOps {
  list(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelTemplate[]>;
  create(
    input: ChannelTenantScope & { sessionRef: string; draft: ChannelTemplateDraft },
  ): Promise<ChannelTemplate>;
  /**
   * Edição é PARCIAL e limitada pela plataforma: nome, idioma e categoria de um
   * template já aprovado normalmente não mudam — o que se edita é o corpo, e a
   * edição joga o template de volta para revisão. Quem chama não precisa saber
   * disso; a plataforma recusa e o erro sobe com o código dela.
   */
  update(input: ChannelTenantScope & {
    sessionRef: string;
    name: string;
    /**
     * OBRIGATÓRIO: com variantes de idioma, o PATCH por nome do provedor
     * intermediado exige `language` no corpo (changelog de 28/08/2026) — sem ele
     * a chamada falha, ou pior, edita a variante errada. Um modelo sem variantes
     * aceita o idioma que ele tem, então mandar sempre é o caminho sem armadilha.
     */
    language: string;
    patch: Partial<Pick<ChannelTemplateDraft, "components" | "category">>;
  }): Promise<ChannelTemplate>;
  /**
   * ⚠️ `language` é OBRIGATÓRIO aqui por segurança, não por exigência da API:
   * no provedor intermediado, DELETE por nome SEM idioma apaga TODAS as
   * variantes (changelog de 28/08/2026). A assinatura obriga quem chama (a
   * gestão de modelos da tela, `lib/channels/gestao-de-modelos.ts`) a dizer
   * QUAL variante morre — apagar todas de uma vez é decisão que merece um
   * método próprio, não um parâmetro esquecido.
   */
  remove(
    input: ChannelTenantScope & { sessionRef: string; name: string; language: string },
  ): Promise<void>;
}
