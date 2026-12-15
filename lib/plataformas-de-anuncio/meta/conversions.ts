/**
 * O transporte de conversões da plataforma de anúncios da Meta.
 *
 * ESTE é o único arquivo do repo, fora de `lib/channels/`, que pode escrever o
 * nome do endpoint — e é por isso que ele existe separado: tudo que sabe o
 * formato do fio mora aqui, e some daqui para dentro se a plataforma mudar.
 *
 * ─── O que a plataforma exige, e o que ela perdoa ───────────────────────────
 *
 * Três regras que não são opinião e que quebram em produção quando ignoradas:
 *
 * 1. `Purchase` exige `value` E `currency`. Não é opcional. Mandar sem valor é
 *    rejeição; mandar `0` para "resolver" é pior, porque é ACEITO e ensina ao
 *    otimizador que a venda não vale nada. Por isso o chamador nem chega aqui
 *    sem valor — ele registra `sem_valor` e deixa visível na tela.
 *
 * 2. Evento com mais de 7 dias é recusado. O `event_time` é o `closed_at` do
 *    lead, então um backlog de drain maior que isso não vira "atrasado", vira
 *    PERDIDO. O teto está aqui e não no chamador porque o número é da
 *    plataforma, não da nossa feature.
 *
 * 3. Identidade. Para conversão vinda de anúncio clique-para-WhatsApp, o
 *    `ctwa_clid` é o que liga a venda ao clique — é ele que carrega a atribuição,
 *    e o telefone hasheado só reforça. A exceção é quem veio de anúncio para
 *    uma PÁGINA: aí o `ctwa_clid` não existe, e a identidade é o `fbc`/`fbp` do
 *    navegador (lead de FORMULÁRIO, #2317) ou, sem eles, só o telefone — a
 *    origem declarada muda (ver abaixo). Sem nenhum desses, é recusa.
 *    Mandar o clique da PÁGINA (`fbclid`, ou o `fbc` inteiro) no lugar do
 *    `ctwa_clid` foi o defeito que o #2317 corrigiu: o campo aceita a string,
 *    descreve outra coisa, e a venda não fica atribuída.
 *
 * 4. Página ou WABA (#2098). No mesmo evento `business_messaging` do canal
 *    `whatsapp`, a Meta exige `user_data.page_id` OU
 *    `user_data.whatsapp_business_account_id` — sem eles ela recusa com
 *    error_subcode 2804116 ("Falta a identificação da Página ou da conta do
 *    WhatsApp Business") e NENHUMA venda clique-para-WhatsApp passava. Os ids
 *    vêm da credencial (`meta/identidade.ts`, gravados pela tela de
 *    Conversões); o transporte manda o que existir e NUNCA inventa — id
 *    errado não é recusa melhor, é evento atribuído à conta de outra pessoa.
 *    Quando não há id, o envio segue e a recusa é da Meta; a frase dela vai
 *    para o `detail` do livro-razão, e não o "Invalid parameter" genérico.
 *
 * ─── Por que `business_messaging` e não `website` ───────────────────────────
 *
 * `action_source` descreve ONDE a conversão aconteceu, e a plataforma valida a
 * combinação: `business_messaging` é o que aceita `ctwa_clid` como identidade e
 * exige o `messaging_channel` junto. Declarar `website` passaria no envio e a
 * conversão não seria atribuída ao anúncio — o pior desfecho possível, porque
 * devolve 200 e não produz efeito nenhum.
 *
 * ─── Por que `system_generated` mesmo com `fbc`/`fbp` (#2317) ───────────────
 *
 * O lead de formulário TEM identidade de navegador, e mesmo assim o evento sai
 * `system_generated`: a venda não aconteceu no navegador, foi registrada no CRM
 * horas ou dias depois do preenchimento — `website` afirmaria um evento no site
 * que não existiu. O que viaja de página é só a identidade (`fbc`/`fbp`), e é
 * ela que liga a venda ao clique do anúncio. `business_messaging` continua fora
 * deste caso por um motivo mais duro: ele exige `ctwa_clid`, e o formulário não
 * tem um — passar o `fbclid` ali seria entregar ao campo a string errada.
 */
import {
  IDENTIFICADORES_DA_META,
  montarUserDataDaMeta,
  normalizarEscolhidos,
} from "@/lib/conversoes/identificadores-do-envio";
import { ehEventoDaPagina } from "@/lib/conversoes/regras-meta";
import { VERSAO_PADRAO_DA_GRAPH } from "@/lib/graph-version";
import { logger } from "@/lib/logger";

import { baseDaGraphDeAnuncio } from "./graph-base";
import { sha256Hex } from "../identificadores";
import type {
  ConversaoOffline,
  CredencialDeConversao,
  ResultadoDeEnvio,
  TransporteDeConversao,
} from "../types";

/**
 * Fixada no código, e não em env nova (item 9 do DoD pede env em dois lugares e
 * este eixo não deve herdar a variável do canal de mensagem — são credenciais e
 * ciclos de vida diferentes). Referencia o número do módulo único
 * (`lib/graph-version.ts`) em vez de copiá-lo: o eixo de anúncio usa a MESMA
 * versão do transporte de mensagens, mas não a variável dele.
 */
const VERSAO_DA_API = VERSAO_PADRAO_DA_GRAPH;

/** O teto da plataforma. Evento mais velho que isto é recusado. */
const IDADE_MAXIMA_MS = 7 * 24 * 60 * 60 * 1000;

const TEMPO_LIMITE_MS = 10_000;

/**
 * SHA-256 hex do valor aparado e em minúsculas, como a plataforma exige para
 * dado pessoal.
 *
 * O cálculo mora em `../identificadores` (#5391, fatia 1). Este `hash` fica
 * como o preparo histórico do telefone, exposto em `INTERNOS` para os testes do
 * fio; o seletor de identificadores da etapa NÃO passa por aqui — ele usa
 * `identificadorEmHash`, que aplica a régua de cada campo (#5495).
 */
function hash(valor: string): string {
  return sha256Hex(valor.trim().toLowerCase());
}
/**
 * Um 4xx pode ser das duas naturezas, e a diferença decide retry vs. avisar o
 * humano. O código 190 (e a família 102/463) é token — humano. O 613 é
 * throttle: 4xx que se resolve sozinho, e tratá-lo como permanente faria o
 * sistema desistir de uma venda por causa de um pico de tráfego.
 */
function classifica4xx(codigo: number | null, mensagem: string): ResultadoDeEnvio {
  if (codigo === 613 || codigo === 80004) {
    return { tipo: "transitorio", detalhe: `limite de chamadas (${codigo}): ${mensagem}` };
  }
  return { tipo: "permanente", detalhe: mensagem };
}

/**
 * Valores sensíveis enviados no `user_data` que não podem vazar para o
 * diagnóstico persistido em `ad_conversion_dispatches.detail` (#5391, K9-bis):
 * `detail` fica fora do expurgo de 90 dias do clique.
 *
 * A troca é sempre LITERAL (`replaceAll` de string, nunca `RegExp`): o
 * navegador carrega `( ) + . /` e outros metacaracteres, e valores ausentes ou
 * vazios são ignorados antes de entrar na lista para nunca casar `""`.
 */
function alvosDeRedacaoDoEnvio(userData: Record<string, unknown>): string[] {
  const entradas: Array<[unknown, boolean]> = [
    [userData.client_ip_address, true],
    [userData.client_user_agent, false],
    [userData.fbc, false],
    [userData.fbp, false],
  ];
  const vistos = new Set<string>();
  for (const [bruto, incluirCaixaDoIp] of entradas) {
    if (typeof bruto !== "string") continue;
    const limpo = bruto.trim();
    if (!limpo) continue;
    const base = incluirCaixaDoIp ? [limpo, limpo.toLowerCase(), limpo.toUpperCase()] : [limpo];
    for (const item of base) {
      if (!item) continue;
      vistos.add(item);
      // Em erro não-JSON de gateway/WAF, o valor pode voltar URL-encoded
      // (encodeURIComponent) ou com escape JSON (`\"` / `\\`).
      try {
        const codificadoUrl = encodeURIComponent(item);
        if (codificadoUrl && codificadoUrl !== item) vistos.add(codificadoUrl);
      } catch {
        // Um surrogate isolado impede só a variante de URL.
      }
      const escapadoJson = JSON.stringify(item).slice(1, -1);
      if (escapadoJson && escapadoJson !== item) vistos.add(escapadoJson);
    }
  }
  // Maiores primeiro para evitar substituição parcial quando um valor contém outro.
  return [...vistos].sort((a, b) => b.length - a.length);
}

/** Troca literalmente toda ocorrência dos identificadores enviados por `[redigido]`. */
function redigirDiagnostico(texto: string, alvos: readonly string[]): string {
  let saida = texto;
  for (const valor of alvos) {
    if (!valor) continue;
    saida = saida.replaceAll(valor, "[redigido]");
  }
  return saida;
}

/** Redige e limita o trecho remoto, preservando pares UTF-16 válidos. */
function prepararDetalheRemoto(texto: string, alvos: readonly string[]): string {
  const limite = 400;
  const redigido = redigirDiagnostico(texto, alvos);
  // Com a flag u, pares válidos são lidos como um ponto de código.
  const bemFormado = redigido.replace(/[\uD800-\uDFFF]/gu, "\uFFFD");
  const ultimaUnidade = bemFormado.charCodeAt(limite - 1);
  const comecaPar = ultimaUnidade >= 0xd800 && ultimaUnidade <= 0xdbff;
  return bemFormado.slice(0, comecaPar ? limite - 1 : limite);
}

/**
 * O `user_data` do evento — a ÚNICA fonte do que ele leva (#5391).
 *
 * Quem confere o MÍNIMO da etapa pergunta a esta mesma função
 * (`identificadoresNoEvento`, logo abaixo), e não a uma lista paralela: a
 * lição do CR da #5391 é que a lista paralela envelhece calada. O dia em que o
 * transporte passar a mandar e-mail e nome é AQUI que os campos entram, e a
 * conferência passa a vê-los sem ninguém lembrar de outra lista.
 */
export function montarUserData(
  credencial: CredencialDeConversao,
  conversao: ConversaoOffline,
): Record<string, unknown> {
  const comClique = conversao.cliqueDeOrigem.trim() !== "";
  const identidadeDoNavegador = conversao.identidadeDoNavegador ?? null;
  const userData: Record<string, unknown> = comClique ? { ctwa_clid: conversao.cliqueDeOrigem } : {};
  // ─── O ID do FORMULÁRIO EM CLARO (Meta Conversion Leads CRM) ──────────────
  //
  // A documentação da Meta (Conversion Leads CRM integration) manda o
  // `leadgen_id` da entrega em `user_data.lead_id`, SEM hash, e é o campo de
  // correspondência de prioridade mais alta do fluxo de formulário — acima do
  // telefone em hash. Só o caminho SEM clique o carrega (`metaLeadId` nasce do
  // carimbo `meta_lead_ads`; CTWA e Google não têm): quem veio de conversa
  // casou pelo `ctwa_clid` e o campo de página seria ruído. Em claro de
  // propósito — não é PII derivada (é um id de 15-17 dígitos da Meta).
  const metaLeadId = conversao.metaLeadId?.trim();
  if (!comClique && metaLeadId !== undefined && metaLeadId !== "") {
    userData.lead_id = metaLeadId;
  }
  // ─── A identidade da PÁGINA (#2317) ───────────────────────────────────────
  //
  // O lead que chegou por FORMULÁRIO trouxe o clique da landing page, e a
  // identidade dele não é `ctwa_clid`: é o `fbc`/`fbp` que o pixel escreveu no
  // navegador (o telefone em hash, logo abaixo, reforça). Só no ramo SEM
  // clique — quem tem `ctwa_clid` veio de uma conversa e não tem cookie de
  // página nosso. Sem estes dois campos o evento sai com o telefone e mais
  // nada, e o lead sem telefone saía recusado (a régua acima).
  // `fbc`/`fbp` — a identidade da PÁGINA (#2317) — entram pelo seletor da
  // etapa, logo abaixo, e só no ramo SEM clique.
  // ─── Página ou WABA, só no clique-para-WhatsApp (#2098) ────────────────────
  //
  // A Meta cobra UM dos dois apenas quando a origem é `business_messaging` +
  // canal `whatsapp`. No caminho da página (`system_generated`) os ids não são
  // exigidos, e mandá-los lá acrescentaria dado que ninguém pediu.
  //
  // UM por envio, não os dois: a plataforma pede "o que estiver vinculado ao
  // conjunto de dados", então mandar o par inteiro exibiria um id que talvez
  // não seja deste dataset — e a página é a identidade do clique. A WABA entra
  // só quando não há página. Sem nenhum dos dois: nada é acrescentado, o
  // evento sai como antes e a recusa (com a frase da Meta) fica no livro-razão.
  if (comClique) {
    const pageId = credencial.meta?.pageId ?? null;
    const wabaId = credencial.meta?.whatsappBusinessAccountId ?? null;
    if (pageId) userData.page_id = pageId;
    else if (wabaId) userData.whatsapp_business_account_id = wabaId;
    else
      logger.warn("[conversoes.meta] sem page_id nem whatsapp_business_account_id", {
        leadId: conversao.leadId,
        organizationId: conversao.organizationId,
        motivo: "identidade_ausente_em_settings_conversions",
      });
  }

  // ─── O que o CRM sabe, e só o que a ETAPA pediu (#5391) ───────────────────
  //
  // A escolha vem em `conversao.identificadores`. Sem ela, o padrão é o
  // payload de hoje (`ph` + a identidade de página): ligar a lista não pode
  // ser pré-requisito para o evento continuar saindo. Com ela, sai exatamente
  // o que foi escolhido — fora da lista não vira campo, e dado ausente não
  // vira hash de string vazia (`identificadores-do-envio.ts`).
  //
  // `fbc`/`fbp` passam pelo MESMO seletor: só no ramo SEM clique (quem tem
  // `ctwa_clid` veio de uma conversa e não tem cookie nosso) e só quando a
  // etapa os pede. O ramo com clique os zera explícito porque `dadosDoContato`
  // também carrega os cookies do metadado — nenhum pode reaparecer num evento
  // de WhatsApp por engano.
  const escolhidos = normalizarEscolhidos(
    conversao.identificadores,
    IDENTIFICADORES_DA_META,
    ["ph", "fbc", "fbp"],
  );
  Object.assign(
    userData,
    montarUserDataDaMeta(escolhidos, {
      ...conversao.dadosDoContato,
      telefone: conversao.telefone,
      fbc: comClique ? null : (identidadeDoNavegador?.fbc ?? null),
      fbp: comClique ? null : (identidadeDoNavegador?.fbp ?? null),
    }),
  );
  return userData;
}

/**
 * Quais identificadores do vocabulário este evento leva de fato: as CHAVES do
 * `user_data` que sai no fio. Não há segunda lista para envelhecer — o campo
 * que o transporte deixar de preencher desaparece daqui no mesmo commit.
 */
export function identificadoresNoEventoMeta(
  credencial: CredencialDeConversao,
  conversao: ConversaoOffline,
): string[] {
  return Object.keys(montarUserData(credencial, conversao));
}

async function enviar(
  credencial: CredencialDeConversao,
  conversao: ConversaoOffline,
): Promise<ResultadoDeEnvio> {
  // Dois formatos e só dois: a compra, que exige valor (regra 1), e o evento de
  // ETAPA, que sai com o nome padrão escolhido na regra e sem valor — o negócio
  // ainda não foi vendido, e um valor ali ensinaria receita que não existiu.
  const ehCompra = conversao.evento === "Purchase";
  const nomeNoFio = ehCompra ? "Purchase" : conversao.eventoNaPlataforma?.trim();
  if (ehCompra ? conversao.valorCentavos === null : !nomeNoFio)
    return {
      tipo: "permanente",
      detalhe: "Este transporte aceita compras com valor ou eventos de etapa com o nome da Meta.",
    };
  const idadeMs = Date.now() - conversao.ocorridoEm.getTime();
  if (idadeMs > IDADE_MAXIMA_MS) {
    const dias = Math.floor(idadeMs / (24 * 60 * 60 * 1000));
    return {
      tipo: "permanente",
      detalhe:
        `evento com ${dias} dias — a plataforma recusa acima de 7. ` +
        `A venda fechou em ${conversao.ocorridoEm.toISOString()} e não pode mais ser reportada.`,
    };
  }

  // Com clique: anúncio clique-para-WhatsApp, `business_messaging` + `ctwa_clid`.
  // Sem clique: a pessoa veio de anúncio para a PÁGINA e a venda fechou no CRM.
  // `business_messaging` sem `ctwa_clid` é recusado, e `website` exige dados do
  // navegador que o CRM não tem — `system_generated` é a origem declarada para
  // venda registrada em sistema, casada pelo `fbc`/`fbp` e/ou pelo telefone em
  // hash.
  const comClique = conversao.cliqueDeOrigem.trim() !== "";
  // Trava de defesa (#5190): eventos exclusivos da página (`Lead`) nunca saem
  // para quem veio pelo clique-para-WhatsApp (`business_messaging`).
  //
  // O detalhe NÃO manda "escolher outro evento" como se isso destravasse o
  // registro: ele guarda o evento com que nasceu (o retrato) e a nova tentativa
  // o respeita; trocar a escolha da etapa só vale para os PRÓXIMOS movimentos.
  // E ele não diz "nunca": a recusa é DESTA tentativa, pela origem lida agora —
  // um registro recusado ainda aceita nova tentativa, e com outra origem lida a
  // mesma linha passaria. Daí "com a origem atual". O texto diz as duas coisas.
  if (comClique && ehEventoDaPagina(nomeNoFio)) {
    return {
      tipo: "permanente",
      detalhe: `O evento "${nomeNoFio}" só vale para quem veio pela página do anúncio, e este contato veio pelo clique-para-WhatsApp. Este registro não pode ser enviado com a origem atual. A escolha de evento da etapa vale para os próximos movimentos.`,
    };
  }
  // ─── A RÉGUA DA IDENTIDADE MUDOU (issue #3149) ────────────────────────────
  //
  // Até aqui valia o que o cabeçalho deste arquivo ainda registrava: no ramo SEM
  // clique, o TELEFONE era a identidade, e o envio sem ele era recusado aqui
  // mesmo, sem falar com a rede. O que mudou foi o que EXISTE para casar a
  // venda: o lead de FORMULÁRIO (#2317) chega com `fbc`/`fbp` — a identidade que
  // o navegador dele carrega — e `user_data.fbc` é identidade SUFICIENTE para a
  // plataforma atribuir o evento. Recusar um envio que TEM identificador da Meta
  // era perder a venda com a resposta na mão, e é exatamente o defeito que esta
  // issue fecha. A troca é declarada, não silenciosa: o telefone continua
  // reforçando quando existe.
  //
  // A RECUSA CONTINUA quando não há nenhuma das três identidades — sem clique,
  // sem `fbc`/`fbp` e sem telefone, a Meta não tem como reconhecer o cliente, e
  // um evento sem identificador nenhum não atribui venda: só ensina ao
  // otimizador que aquela conversão não tem origem. A frase é a MESMA de antes
  // (#3149 a preserva de propósito): é o texto que quem opera lê no livro-razão,
  // e ele descreve exatamente este caso.
  const identidadeDoNavegador = conversao.identidadeDoNavegador ?? null;
  const temIdentidadeDaMeta = Boolean(identidadeDoNavegador?.fbc || identidadeDoNavegador?.fbp);
  if (!comClique && !temIdentidadeDaMeta && !conversao.telefone) {
    return {
      tipo: "permanente",
      detalhe:
        "Sem o clique do anúncio e sem telefone no contato, a Meta não tem como reconhecer o cliente.",
    };
  }

  // A montagem do `user_data` mora numa função só (`montarUserData`), porque a
  // conferência do mínimo da etapa (#5391) pergunta a ELA o que o evento leva.
  const userData = montarUserData(credencial, conversao);
  const alvosDeRedacao = alvosDeRedacaoDoEnvio(userData);

  const customData: Record<string, unknown> = {};
  // O fluxo de CRM declara a origem do sistema na `custom_data` (docs da Meta,
  // Conversion Leads CRM integration: `event_source` entre os exemplos
  // documentados). Só no caminho do formulário (`system_generated`): o
  // business-messaging (clique-para-WhatsApp) tem a própria origem declarada
  // (`action_source` + `messaging_channel` acima) e não é CRM de formulário.
  if (!comClique) customData.event_source = "crm";
  if (ehCompra && conversao.valorCentavos !== null) {
    customData.value = conversao.valorCentavos / 100;
    customData.currency = conversao.moeda.toUpperCase();
  }

  const corpo: Record<string, unknown> = {
    data: [
      {
        event_name: nomeNoFio,
        // Segundos, não milissegundos. Em ms o evento cai a ~55 mil anos no
        // futuro, e a resposta é 200 — some sem erro.
        event_time: Math.floor(conversao.ocorridoEm.getTime() / 1000),
        event_id: conversao.eventoId,
        ...(comClique
          ? { action_source: "business_messaging", messaging_channel: "whatsapp" }
          : { action_source: "system_generated" }),
        user_data: userData,
        ...(Object.keys(customData).length > 0 ? { custom_data: customData } : {}),
      },
    ],
  };
  if (credencial.testEventCode) corpo.test_event_code = credencial.testEventCode;

  const url =
    `${baseDaGraphDeAnuncio()}/${encodeURIComponent(credencial.datasetId)}/events`;

  let resposta: Response;
  try {
    resposta = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // No header, nunca na query string: token em URL vaz(a) para log de
        // proxy e para o Sentry junto do breadcrumb da request.
        authorization: `Bearer ${credencial.accessToken}`,
      },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch (erro) {
    const detalheRede = erro instanceof Error ? erro.message : "falha de rede";
    return {
      tipo: "transitorio",
      detalhe: redigirDiagnostico(detalheRede, alvosDeRedacao),
    };
  }

  if (resposta.ok) {
    const corpo: unknown = await resposta.json().catch(() => null);
    if (
      corpo &&
      typeof corpo === "object" &&
      "events_received" in corpo &&
      corpo.events_received === 1
    ) {
      return { tipo: "ok" };
    }
    return { tipo: "transitorio", detalhe: "A plataforma não confirmou o recebimento do evento." };
  }

  const texto = await resposta.text().catch(() => "");
  let codigo: number | null = null;
  let mensagem: string;
  let ehJson = false;
  let json: unknown = null;
  try {
    json = JSON.parse(texto);
    ehJson = true;
  } catch {
    // Corpo não-JSON num erro é o caso de gateway/WAF no meio. Fica o texto cru.
  }

  if (ehJson) {
    // K9-quater (#5391): corpo que é JSON NUNCA vira detalhe bruto — escapes
    // equivalentes como `\u002e` e `\/` escapariam da troca literal e seriam
    // reversíveis. Só entram `message`, `error_user_title` e `error_user_msg`
    // quando forem string (já decodificados pelo JSON.parse), redigidos e
    // cortados em 400. Sem nenhum campo em texto, sai um diagnóstico local.
    const erroRemoto =
      json &&
      typeof json === "object" &&
      !Array.isArray(json) &&
      "error" in json &&
      json.error &&
      typeof json.error === "object" &&
      !Array.isArray(json.error)
        ? (json.error as Record<string, unknown>)
        : null;
    if (typeof erroRemoto?.code === "number" && Number.isFinite(erroRemoto.code)) {
      codigo = erroRemoto.code;
    }
    const msg = typeof erroRemoto?.message === "string" ? erroRemoto.message.trim() : "";
    // A frase QUE A META MOSTRA AO USUÁRIO (#2098). O `message` dela é o
    // "Invalid parameter" que não diz nada — foi exatamente isso que escondeu
    // o page_id faltando por quanto tempo. Com `error_user_title` +
    // `error_user_msg` o `detail` do livro-razão passa a nomear a causa, que é
    // o que quem opera consegue corrigir.
    const titulo =
      typeof erroRemoto?.error_user_title === "string" ? erroRemoto.error_user_title.trim() : "";
    const frase =
      typeof erroRemoto?.error_user_msg === "string" ? erroRemoto.error_user_msg.trim() : "";
    const partes = [msg, titulo, frase].filter(Boolean);
    if (partes.length > 0) {
      mensagem = prepararDetalheRemoto(partes.join(" — "), alvosDeRedacao);
    } else {
      mensagem =
        codigo !== null
          ? `A Meta respondeu HTTP ${resposta.status} sem mensagem de texto (código ${codigo})`
          : `A Meta respondeu HTTP ${resposta.status} sem mensagem de texto`;
    }
  } else {
    mensagem = prepararDetalheRemoto(texto, alvosDeRedacao);
  }

  logger.warn("[conversoes.meta] envio recusado", {
    status: resposta.status,
    codigo,
    leadId: conversao.leadId,
  });

  if (resposta.status === 429 || resposta.status >= 500) {
    return { tipo: "transitorio", detalhe: `${resposta.status}: ${mensagem}` };
  }
  return classifica4xx(codigo, mensagem);
}

export const transporteMeta: TransporteDeConversao = {
  plataforma: "meta_ads",
  enviar,
  identificadoresNoEvento: identificadoresNoEventoMeta,
};

/** Exportados para o teste poder vigiar as regras sem falar com a rede. */
export const INTERNOS = {
  hash,
  classifica4xx,
  IDADE_MAXIMA_MS,
  VERSAO_DA_API,
} as const;
