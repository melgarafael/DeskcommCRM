import { beginServiceAtOrigin } from "@/lib/atendimento/origem";
/**
 * Conversa programática p/ automação: acha a conversa aberta do contato na
 * sessão, REABRE a fechada, ou cria uma nova. Distinto da ingestão WAHA (que
 * usa RPCs de identidade) — aqui contato e sessão já são conhecidos.
 *
 * Por que reabrir: o índice uniq_conversations_1to1_per_contact_session é
 * único por (org, contato, sessão) SEM filtro de status — um contato cuja
 * única conversa está closed/archived tornaria o INSERT impossível (23505) e
 * o envio automatizado falharia pra sempre. Reabrir é também o comportamento
 * certo de produto: a conversa É o thread com aquele contato naquele número.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import {
  PROVIDERS_DE_MENSAGEM,
  PROVIDERS_DE_TELEFONE,
  capabilitiesOf,
  type ProviderDeMensagem,
} from "@/lib/channels/capabilities";
import { canalDesativado } from "@/lib/channels/desativado";
import { abrirNegocioDaConversaNova } from "@/lib/leads/entrada-automatica-no-funil";
import { logger } from "@/lib/logger";

/** O que a consulta devolve de cada linha — o mínimo para escolher e para DIZER. */
type LinhaDeSessao = { id: string; provider?: string | null; metadata?: unknown };


/** O que o CHAMADOR sabe sobre o destino e esta porta não pode adivinhar. */
export interface PreferenciaDeSessao {
  /**
   * O destino é um TELEFONE — o número que a pessoa deixou ou o `phone_number`
   * do contato. Só quem resolveu o telefone sabe disso; a organização pode ter
   * Instagram e WhatsApp ao mesmo tempo.
   */
  preferirTelefone?: boolean;
  /**
   * O que sai por aqui é TEXTO LIVRE, e a conversa pode não existir ainda — o
   * caso de toda abertura de conversa e de todo aviso de sistema (#3358).
   *
   * Em canal com janela regulatória (a API oficial e os parceiros que a
   * espelham) texto livre fora das 24 h é recusado na ENTREGA com 131047, e a
   * primeira mensagem de uma conversa nasce sempre fora da janela: não houve
   * mensagem do cliente para abri-la. Com esta opção, os canais que aceitam
   * texto livre a qualquer hora vêm primeiro DENTRO de cada degrau — a
   * preferência reordena, nunca remove, e quem não a passa continua na ordem de
   * criação. É o que decide entre DOIS números de WhatsApp, e sem ela a escolha
   * entre eles era só a data de conexão.
   */
  preferirTextoLivre?: boolean;
}

/**
 * Sessão viva da org: WORKING primeiro; senão qualquer uma não arquivada.
 *
 * ─── A PREFERÊNCIA DO CHAMADOR (#3358) ───────────────────────────────────────
 * A regra sozinha escolhe a sessão de MENSAGEM `WORKING` mais ANTIGA da
 * organização. Isso está errado quando o destino é um TELEFONE: numa
 * organização que conectou o Instagram/Facebook antes do WhatsApp — a ordem em
 * que as conexões costumam ser feitas — a escolhida era a social, e a rede
 * social não tem telefone (o contato de lá é outro endereço, e o envio fora da
 * janela de 24h é recusado). O lembrete de tarefa saía pelo Instagram e não
 * chegava.
 *
 * Com `preferirTelefone`, os degraus passam a ser:
 *
 *   telefone WORKING → telefone qualquer → mensagem WORKING → mensagem qualquer
 *
 * A preferência vem ANTES do degrau de vivacidade de propósito: um canal social
 * `WORKING` continua sem alcançar telefone nenhum, então preferi-lo ali não é
 * escolher o melhor dos dois — é escolher o único que não pode funcionar, e
 * quem recebe a falha lê "confira a conexão" sem haver conexão a conferir.
 *
 * Sem sessão de WhatsApp na organização, a cadeia termina na regra de sempre (a
 * de mensagem mais antiga) — a preferência reordena, nunca inventa canal. E
 * quem não passa a opção continua escolhendo exatamente como antes. O `create`
 * de contato já passa (`lib/contacts/conversa-ao-criar.ts`). A conversa
 * compartilhada só cai neste fallback quando chega sem `channel_session_id`
 * (`POST /api/v1/conversations/open-with-contact`), e ali passa
 * `preferirTelefone` quando o pedido traz telefone (#3483). O MCP exige a
 * sessão de quem chama e nunca chega ao fallback.
 *
 * ─── O CANAL DESLIGADO NÃO ENTRA NA ESCOLHA (#4092) ──────────────────────────
 * `metadata.disabled` é a intenção declarada do dono do número (#2318): o canal
 * não entra na inbox, não acorda a IA, não envia. A regra acima não conhecia a
 * chave e pegava a `WORKING` mais antiga assim mesmo — numa organização em que
 * o número velho foi DESLIGADO e um novo foi conectado depois, toda abertura
 * sem canal escolhido caía no desligado e era recusada (409 `session_unavailable`)
 * mesmo havendo outro canal pronto. O pulo vale em TODOS os degraus: o que a
 * escada decide é a ORDEM (WORKING antes da degradação; telefone antes de
 * mensagem), não a elegibilidade. Quem diz "desligado" é `canalDesativado`
 * (`lib/channels/desativado.ts`) — a mesma régua do resto do produto, leitura
 * estrita de `=== true`, nunca um segundo critério escrito aqui.
 *
 * ─── O DESEMPATE É DECLARADO, E A DEGRADAÇÃO TEM NOME (#3358) ────────────────
 * Entre as sessões do MESMO degrau a escolha é a mais ANTIGA (`created_at asc`),
 * e é assim para todos os chamadores — é o critério estável que faz dois números
 * de WhatsApp responderem sempre o mesmo. O que `preferirTextoLivre` acrescenta
 * é um degrau a mais DENTRO da família: primeiro as que aceitam texto livre, e
 * só depois as que exigem modelo — a data continua decidindo entre iguais.
 *
 * E a degradação deixa de ser invisível: quando o chamador pediu TELEFONE e a
 * organização só tem canal social, a resposta diz isso (`atendeuOPedido`) em vez
 * de entregar um id e deixar quem chamou acreditar que o destino foi alcançado.
 * Quem chama decide o que fazer com a informação; a porta não recusa por conta
 * própria, porque a regra de hoje é reordenar e nunca inventar canal.
 */
export interface EscolhaDeSessao {
  /** A sessão escolhida, ou `null` quando nenhuma pode enviar. */
  id: string | null;
  /**
   * Havia canal de MENSAGEM na organização e todos estavam DESLIGADOS pelo
   * operador. `id` e `todosDesligados` são perguntas diferentes: "não há canal
   * nenhum" e "desligaram todos" entregam `id: null`, mas só o segundo mantém a
   * recusa de antes — `session_unavailable` (409), que manda reativar ou
   * escolher outro canal. Virar 404 ("sessão não encontrada") esconderia a
   * causa que o operador precisa ver.
   */
  todosDesligados: boolean;
  /** O provider da sessão escolhida — `null` quando não há sessão. */
  provider: string | null;
  /**
   * A sessão escolhida é do TIPO que o chamador pediu?
   *
   * `true` quando ele não pediu nada (não há pedido a atender) e quando a
   * escolhida alcança o pedido. `false` é o degrau declarado: pediram telefone,
   * a organização não tem nenhum que possa enviar, e a resposta é o canal de
   * mensagem de sempre. Quem chama usa isto para registrar/decidir — o lembrete
   * de tarefa pula com `canal_social` em vez de gravar a mensagem numa conversa
   * que não alcança o número.
   */
  atendeuOPedido: boolean;
}

/**
 * O canal desta linha aceita texto livre a qualquer hora?
 *
 * Provider fora da matriz desta imagem responde `false` — a mesma direção de
 * `lib/channels/selectable.ts`: barrar por uma capability que este build não
 * conhece puniria um canal que talvez envie. Aqui o `false` só o manda para o
 * fim da MESMA lista, nunca o remove.
 */
function aceitaTextoLivre(provider: string | null | undefined): boolean {
  if (!provider) return false;
  try {
    return capabilitiesOf(provider as ProviderDeMensagem).freeformOutsideWindow;
  } catch {
    return false;
  }
}

export async function escolherSessaoParaEnvio(
  supabase: SupabaseClient,
  organizationId: string,
  preferencia: PreferenciaDeSessao = {},
): Promise<EscolhaDeSessao> {
  /** Alguma linha da escada foi pulada por estar desligada? */
  let viuDesligado = false;

  const listar = (
    providers: readonly ProviderDeMensagem[],
    soWorking: boolean,
    ignorarArquivadas: boolean,
  ) => {
    let q = supabase
      .from("channel_sessions")
      // `metadata` vem porque é nele que mora o `disabled`, e o `limit(1)`
      // saiu: o desligado pode ser justamente o PRIMEIRO da ordem, e cortar a
      // lista no banco antes de olhar o metadata é o defeito que esta issue
      // fecha. `provider` vem para a escolha poder DIZER por onde sai e se o
      // canal alcança o destino pedido. A escolha continua sendo a mais antiga
      // — só que entre as que podem enviar.
      .select("id, provider, metadata")
      .eq("organization_id", organizationId);
    // Voz não manda texto: escolher a linha de chamada aqui faria a automação
    // "enviar" por um canal sem transporte de mensagem (spec 18).
    q = q.in("provider", [...providers]);
    if (soWorking) q = q.eq("status", "WORKING");
    if (ignorarArquivadas) q = q.is(ARCHIVED_AT, null);
    return q.order("created_at", { ascending: true });
  };
  const tentar = async (
    providers: readonly ProviderDeMensagem[],
    soWorking: boolean,
  ): Promise<LinhaDeSessao | null> => {
    const { data } = await queryTolerantToMissingArchived(
      () => listar(providers, soWorking, true),
      () => listar(providers, soWorking, false),
    );
    const linhas = (data as LinhaDeSessao[] | null) ?? [];
    // A ordem do banco é `created_at asc`; o `sort` é estável, então dentro de
    // cada grupo (aceita texto livre × exige modelo) a data continua mandando.
    const ordenadas = preferencia.preferirTextoLivre
      ? [...linhas].sort((a, b) => Number(aceitaTextoLivre(b.provider)) - Number(aceitaTextoLivre(a.provider)))
      : linhas;
    const habilitada = ordenadas.find((linha) => !canalDesativado(linha.metadata));
    if (!habilitada && linhas.length > 0) viuDesligado = true;
    return habilitada ?? null;
  };

  // Sem a preferência a lista tem UMA entrada e os degraus são os mesmos de
  // antes desta issue: WORKING, senão qualquer uma não arquivada.
  const filtros: ReadonlyArray<readonly ProviderDeMensagem[]> = preferencia.preferirTelefone
    ? [PROVIDERS_DE_TELEFONE, PROVIDERS_DE_MENSAGEM]
    : [PROVIDERS_DE_MENSAGEM];

  for (const providers of filtros) {
    for (const soWorking of [true, false]) {
      const escolhida = await tentar(providers, soWorking);
      if (!escolhida) continue;
      const alcancaTelefone = (PROVIDERS_DE_TELEFONE as readonly string[]).includes(
        escolhida.provider ?? "",
      );
      return {
        id: escolhida.id,
        todosDesligados: false,
        provider: escolhida.provider ?? null,
        atendeuOPedido: !preferencia.preferirTelefone || alcancaTelefone,
      };
    }
  }
  return {
    id: null,
    todosDesligados: viuDesligado,
    provider: null,
    atendeuOPedido: !preferencia.preferirTelefone,
  };
}

/**
 * A sessão por onde a automação envia — o id, ou `null` quando nenhuma pode.
 *
 * Continua devolvendo só o id porque é o que os chamadores precisam; quem tem
 * de DISTINGUIR "não há canal" de "todos desligados", ou de saber se a sessão
 * escolhida é do tipo pedido (`provider`, `atendeuOPedido`), usa
 * `escolherSessaoParaEnvio`, que responde as três coisas.
 */
export async function sessaoProntaParaEnvio(
  supabase: SupabaseClient,
  organizationId: string,
  preferencia: PreferenciaDeSessao = {},
): Promise<string | null> {
  return (await escolherSessaoParaEnvio(supabase, organizationId, preferencia)).id;
}

export async function ensureConversation(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
  channelSessionId: string,
): Promise<string> {
  const boundary = await beginServiceAtOrigin(admin, organizationId, contactId, channelSessionId);
  const conversationId = boundary.conversation_id;

  /**
   * A CONVERSA QUE NASCE AQUI ENTRA NO FUNIL — SE A ORGANIZAÇÃO LIGOU (#3603).
   *
   * Esta é a porta ÚNICA das conversas que o CRM abre por conta própria: o
   * "Iniciar conversa" do Inbox (`openSharedContactConversation`), a ficha do
   * contato, o lembrete de agenda e de tarefa e a ferramenta de início de
   * conversa do agente de IA passam todos por aqui. Ligar a entrada automática
   * em cada chamador seria N cópias da mesma regra; aqui é uma. A conversa que
   * CHEGA não passa por aqui e já ganha negócio sempre; a chave
   * `settings.entrada_automatica_no_funil.ativa` vale só para esta porta, e o
   * destino é o mesmo da entrada (funil padrão + etapa de entrada do Inbox).
   *
   * ⚠️ NUNCA derruba a abertura. Quem chama está no meio de um atendimento (ou
   * de um cron), e a conversa é o pedido — o card é consequência. Abaixo há um
   * `try` porque a promessa é essa: preferir um card a menos a uma conversa que
   * não abre. Sem configuração na organização, nada é escrito e nada muda.
   *
   * ⚠️ A conversa pode ser REABERTA (não criada) por esta RPC — `fn_service_begin`
   * reaproveita a aberta e reabre a fechada. O card não distingue os dois casos:
   * a pergunta que ele responde é "o contato desta conversa tem negócio
   * aberto?", e ela é idempotente por desenho (RPC serializada). Uma conversa
   * reaberta de quem não tem card é uma demanda nova, e é assim que o
   * nascimento pela ingestão já trata a segunda mensagem. Com
   * `reabrir_perdido_dias` ligado no funil, um lembrete de agenda ou de tarefa
   * pode, por isso, reabrir um negócio PERDIDO recente em vez de criar outro.
   */
  try {
    await abrirNegocioDaConversaNova(admin, { organizationId, contactId, conversationId });
  } catch (erro) {
    logger.error("[start-conversation] entrada no funil não pôde ser aplicada", {
      organizationId,
      contactId,
      conversationId,
      motivo: erro instanceof Error ? erro.message.slice(0, 120) : String(erro).slice(0, 120),
    });
  }

  return conversationId;
}
