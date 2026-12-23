import { ingestSocialInbound, socialPayloadBelongsToSession } from "./social/ingest";
import { CHANNEL_PROVIDER_SOCIAL } from "./capabilities";
/**
 * Entrada de webhook, do lado de dentro do seam.
 *
 * A rota não pode saber QUAL canal é — o invariante 1 da doutrina proíbe, e o
 * `lint:channels` reprovou a primeira versão desta rota exatamente por isso,
 * que é a catraca funcionando. Então a rota entrega o que sabe (a sessão, o
 * corpo cru, o header de assinatura) e recebe um desfecho; toda a decisão
 * específica de canal mora aqui.
 *
 * Um canal seguinte entra com um `case` neste arquivo e zero linhas na rota.
 *
 * ─── Por que a assinatura é verificada AQUI, e não na rota ──────────────────
 *
 * Porque o esquema é do canal: header, algoritmo e formato mudam por provider
 * (um assina SHA-512 com um nome de header, outro SHA-256 com outro). Uma rota
 * que verificasse teria que perguntar de quem é o payload — o `if (provider ===
 * ...)` que a doutrina existe para impedir.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

import { ingestTelegramInbound } from "./bot/ingest";
import { TELEGRAM_SECRET_HEADER, verifyTelegramSecretToken } from "./bot/webhook";
import {
  CANAIS_QUE_RESPONDEM_ANTES,
  CHANNEL_PROVIDER_DATAFY,
  CHANNEL_PROVIDER_FZAP,
  CHANNEL_PROVIDER_TELEGRAM,
  CHANNEL_PROVIDER_TWILIO,
  CHANNEL_PROVIDER_ZERNIO,
} from "./capabilities";
import { aplicarEstadoFzap, aplicarReciboFzap, ingerirEnvelopeFzap } from "./fzap/inbound";
import { FZAP_ACEITA_TOKEN_DO_CORPO, lerEntregaFzap, verifyFzapInbound } from "./fzap/webhook";
import { canalGraphParceiroLigado } from "./graph-parceiro/credentials";
import { graphPartnerRefsDaSessao } from "./graph-parceiro/session";
import {
  HEADER_ASSINATURA,
  HEADER_TIMESTAMP,
  verifyGraphPartnerSignature,
} from "./graph-parceiro/webhook";
import { sincronizarSaudeDaConexao } from "./health";
import { lerEnvelopeMeta } from "./meta/envelope";
import { avisarStatusDoModelo, desfechoDoAviso } from "./meta/aviso-do-modelo";
import {
  ingestMetaAppContactSync,
  ingestMetaEcho,
  ingestMetaInbound,
  type IngestOutcome,
} from "./meta/ingest";
import {
  MOTIVO_CONTATO_ANONIMIZADO,
  MOTIVO_TITULAR_APAGADO,
  perguntarTitularesApagadosNoLote,
  type ApagadosNoLote,
} from "./meta/titular-apagado";
import { parseMetaWebhook } from "./meta/webhook";
import { samePhone } from "./phone-variants";
import { ingerirSmsRecebido } from "./sms/ingest";
import { aplicarAvisoDeStatus } from "./sms/status";
import {
  assinaturaDoSmsValida,
  ehAvisoDeStatus,
  formularioDoWebhook,
  lerAvisoDeStatus,
  lerSmsRecebido,
} from "./sms/twilio";
import {
  atualizarEspelhoDoTemplate,
  avisoDoEvento,
  registrarAviso,
  saudeDoEvento,
} from "./zernio/avisos";
import { aplicarEdicaoZernio, ingestZernioInbound } from "./zernio/ingest";
import { ingestZernioComment } from "./zernio/ingest-comentario";
import { parseZernioComment } from "./zernio/comentario";
import { lerEnvelopeZernio } from "./zernio/envelope";
import {
  parseZernioEdicao,
  parseZernioInbound,
  verifyZernioSignature,
  type ZernioInboundMessage,
} from "./zernio/webhook";
import type { ChannelProvider } from "./types";

/** Curto demais para ser segredo — placeholder ou lixo de decrypt. */
const MIN_SECRET_LEN = 16;

export interface InboundWebhookInput {
  session: {
    id: string;
    organization_id: string;
    provider: string;
    /** Como o operador chama esta conexão. Entra no título do aviso: com dois
     *  números ligados, "WhatsApp fora do ar" não diz QUAL. */
    display_name?: string | null;
    phone_number?: string | null;
  };
  rawBody: string;
  /** Todos os headers da requisição — cada canal lê o SEU. */
  headers: Headers;
  /** Segredo já decifrado pela rota, ou null quando não foi possível. */
  secret: string | null;
  /**
   * A URL pública EXATA em que o canal entregou este webhook. Só o SMS precisa
   * dela (#4415): o fornecedor assina a URL junto com o corpo. Quem não tem a
   * URL (reprocessamento de arquivo) não passa nada, e a conferência do SMS
   * falha fechado.
   */
  urlPublica?: string | null;
}

/**
 * Gravações do lote que NÃO entraram.
 *
 * Existe porque o desfecho `failed` da ingestão não pode morrer na lista de
 * `outcomes`: a entrada fechava o arquivo como `processed` e respondia 200, e o
 * provedor — que leu 200 — não reentregava. A mensagem sumia com o arquivo
 * dizendo que deu certo (issue #6119).
 */
export interface FalhasDeGravacao {
  /** `etapa: motivo` de cada gravação que não entrou, na ordem do lote. */
  motivos: string[];
  /**
   * Alguma delas é transitória (`lib/waha/falha-transitoria.ts`)? Então repetir
   * resolve: a entrada pede a reentrega (503). Nenhuma é: repetir não muda nada,
   * e a entrada arquiva o corpo com o motivo (200).
   */
  transitoria: boolean;
}

export type InboundWebhookOutcome =
  | { ok: true; body: Record<string, unknown>; falhas?: FalhasDeGravacao }
  | {
      ok: false;
      /**
       * `contrato_violado` é distinto de `invalid_json` de propósito: um diz
       * que o corpo não é JSON, o outro que é JSON com um campo do tipo errado.
       * Quem investiga procura em lugares diferentes, e o segundo significa que
       * o fio mudou — a única causa possível num payload que passou pelo HMAC.
       */
      code: "unauthorized" | "provider_mismatch" | "invalid_json" | "contrato_violado";
      message: string;
    };

/**
 * Este canal sabe receber webhook? Perguntado pela rota ANTES de qualquer
 * trabalho — e respondido sem nomear provider do lado de fora.
 */
export function acceptsInboundWebhook(provider: string): boolean {
  // O canal Datafy é opcional da instalação: desligado, a entrada dele não
  // existe — nem para quem tem o token de uma sessão gravada antes.
  if (provider === CHANNEL_PROVIDER_DATAFY) return canalGraphParceiroLigado();
  return (
    provider === CHANNEL_PROVIDER_ZERNIO ||
    provider === CHANNEL_PROVIDER_SOCIAL ||
    provider === CHANNEL_PROVIDER_TELEGRAM ||
    provider === CHANNEL_PROVIDER_TWILIO ||
    provider === CHANNEL_PROVIDER_FZAP
  );
}

/** Authenticate before archiving raw payloads. The handler repeats this guard for non-HTTP callers. */
export function verifyInboundWebhookSignature(
  provider: string,
  raw: string,
  headers: Headers,
  secret: string | null,
  urlPublica: string | null = null,
): boolean {
  if (!acceptsInboundWebhook(provider) || !secret || secret.length < MIN_SECRET_LEN) return false;
  // SMS (#4415): o fornecedor assina a URL + o formulário com a chave da conta,
  // que é o segredo do webhook desta conexão. Sem a URL não há o que conferir.
  if (provider === CHANNEL_PROVIDER_TWILIO) {
    if (!urlPublica) return false;
    return assinaturaDoSmsValida(secret, urlPublica, formularioDoWebhook(raw), headers.get("x-twilio-signature"));
  }
  // Cada canal assina do seu jeito; o esquema do Datafy está em `graph-parceiro/webhook`.
  if (provider === CHANNEL_PROVIDER_DATAFY) {
    return verifyGraphPartnerSignature(raw, headers.get(HEADER_ASSINATURA), headers.get(HEADER_TIMESTAMP), secret);
  }
  // ─── A EXCEÇÃO DECLARADA: o Telegram não assina o corpo ───────────────────
  //
  // Ele manda o `secret_token` que NÓS inventamos no `setWebhook` de volta
  // no cabeçalho de todo update, comparado em tempo constante
  // (`verifyTelegramSecretToken`). Autentica a requisição, não o corpo: é
  // exceção de protocolo deste fornecedor, sem equivalência com um HMAC.
  if (provider === CHANNEL_PROVIDER_TELEGRAM) {
    return verifyTelegramSecretToken(headers.get(TELEGRAM_SECRET_HEADER), secret);
  }
  if (provider === CHANNEL_PROVIDER_FZAP) {
    return verifyFzapInbound({
      rawBody: raw,
      headers,
      secret,
      instanceToken: null,
      aceitaTokenDoCorpo: FZAP_ACEITA_TOKEN_DO_CORPO,
    });
  }
  return verifyZernioSignature(raw, headers.get("x-zernio-signature"), secret);
}

/**
 * O EVENTO É DESTA CONEXÃO?
 *
 * ─── O defeito, medido numa instalação real (23/09/2026) ─────────────────────
 *
 * Esta guarda existia só para o canal SOCIAL. Para o WhatsApp pelo provedor
 * intermediado ela devolvia `true` sem olhar nada — e o webhook do provedor NÃO
 * é por número: é por ESPAÇO DE TRABALHO. Um webhook recebe os eventos de TODAS
 * as contas daquela chave. Na instalação medida eram dez contas no mesmo espaço
 * (dois WhatsApp, e Facebook/Instagram/Meta Ads de três negócios diferentes).
 *
 * Resultado: a caixa de entrada de um número recebeu 33 mensagens de
 * boas-vindas de OUTRO negócio, enviadas por OUTRO número do mesmo espaço. O
 * dono viu na conversa clientes que não eram dele, e nada na tela explicava.
 *
 * O parser já lia a conta (`ZernioWebhookEvent.accountId`, com o comentário
 * "casa com channel_sessions.zernio_account_id") — só ninguém comparava.
 *
 * ─── Evento SEM conta: depende de quem é o evento ───────────────────────────
 *
 * Nem todo evento do provedor carrega a conta: os de número
 * (`whatsapp.number.*`) trazem só o objeto `number`, e recusá-los por isso
 * cegaria o vigia de canal. Esses passam aqui e são conferidos pelo NÚMERO em
 * `zernioInbound`.
 *
 * Já `message.*` e `whatsapp.template.*` trazem a conta SEMPRE, pela
 * documentação do provedor. Nesses, a ausência é anomalia, e anomalia não
 * entra: sem a conta não há como dizer de qual número o evento é, e ingerir
 * seria escolher por palpite a caixa de entrada.
 */
export async function inboundPayloadBelongsToSession(admin: SupabaseClient, input: InboundWebhookInput): Promise<boolean> {
  if (input.session.provider === CHANNEL_PROVIDER_SOCIAL) {
    return socialPayloadBelongsToSession(admin, input.session.organization_id, input.session.id, input.rawBody);
  }
  if (input.session.provider === CHANNEL_PROVIDER_ZERNIO) {
    const { evento, conta: contaDoEvento } = cabecalhoDoEventoZernio(input.rawBody);
    if (contaDoEvento === null) return !EVENTOS_QUE_SEMPRE_TRAZEM_CONTA.some((p) => evento?.startsWith(p));
    // A guarda busca a conta ELA MESMA, como a do canal social: a rota do
    // webhook é genérica, e `lint:channels` recusa nome de coluna de provedor
    // ali. Uma guarda que dependesse de a rota lembrar de trazer a coluna
    // devolveria `true` sem filtrar nada no dia em que ela esquecesse.
    const { data, error } = await admin
      .from("channel_sessions")
      .select("zernio_account_id")
      .eq("organization_id", input.session.organization_id)
      .eq("id", input.session.id)
      .maybeSingle();
    if (error) throw new Error("zernio_session_lookup_failed");
    const contaDaSessao = (data as { zernio_account_id?: string | null } | null)?.zernio_account_id ?? null;
    // Sessão sem conta RECUSA. Hoje este ramo não executa — a constraint
    // `channel_sessions_provider_ref_check` exige `zernio_account_id` nesta
    // sessão —, e é por isso que ele pode ser o fechado: se um dia a constraint
    // afrouxar, "não sei de quem é a sessão" não vira "aceito de qualquer conta".
    return contaDaSessao !== null && contaDoEvento === contaDaSessao;
  }
  return true;
}

/** Prefixos de evento que o provedor documenta como SEMPRE trazendo a conta. */
const EVENTOS_QUE_SEMPRE_TRAZEM_CONTA = [
  "message.",
  "whatsapp.template.",
  // O comentário (#4075): sem `account.id` não há como dizer de QUAL perfil é o
  // post comentado, e o webhook do provedor é por espaço de trabalho — aceitar
  // às cegas jogaria o comentário na caixa de outra conta.
  "comment.",
];

/** A conta que o provedor diz ter originado o evento — os mesmos três lugares que o parser lê. */
export function contaDoEventoZernio(rawBody: string): string | null {
  return cabecalhoDoEventoZernio(rawBody).conta;
}

function cabecalhoDoEventoZernio(rawBody: string): { evento: string | null; conta: string | null } {
  let p: unknown;
  try {
    p = JSON.parse(rawBody);
  } catch {
    return { evento: null, conta: null };
  }
  if (!p || typeof p !== "object") return { evento: null, conta: null };
  const o = p as Record<string, unknown>;
  const conta = o.account && typeof o.account === "object" ? (o.account as Record<string, unknown>) : null;
  const valor = conta?.id ?? conta?.accountId ?? o.accountId;
  return {
    evento: typeof o.event === "string" ? o.event : null,
    conta: typeof valor === "string" && valor.length > 0 ? valor : null,
  };
}

export async function handleInboundWebhook(
  admin: SupabaseClient,
  input: InboundWebhookInput,
): Promise<InboundWebhookOutcome> {
  const provider = input.session.provider as ChannelProvider;

  switch (provider) {
    case CHANNEL_PROVIDER_SOCIAL:
    case CHANNEL_PROVIDER_ZERNIO:
      return zernioInbound(admin, input);
    case CHANNEL_PROVIDER_DATAFY:
      return datafyInbound(admin, input);
    case CHANNEL_PROVIDER_TELEGRAM:
      return telegramInbound(admin, input);
    case CHANNEL_PROVIDER_TWILIO:
      return smsInbound(admin, input);
    case CHANNEL_PROVIDER_FZAP:
      return fzapInbound(admin, input);
    default:
      // Token de um canal que não entra por aqui. É configuração trocada, não
      // ataque — mas processar seria ler o payload com o parser errado.
      return { ok: false, code: "provider_mismatch", message: "canal não recebe por esta rota" };
  }
}

/**
 * RESPONDER ANTES DE PROCESSAR — quais eventos, de qual canal.
 *
 * ─── O defeito, medido numa instalação real (27/10/2026) ────────────────────
 *
 * O provedor intermediado dá por falha a entrega que não recebe resposta em 5 s
 * e reentrega. A ingestão de uma mensagem faz ~30 idas sequenciais ao banco
 * (contato, conversa, mensagem, carimbo, negócio, follow-up, despacho do
 * agente) e, no pino, o endereço aproximado (até 2,5 s). Em 30
 * dias, 368 de 1.304 mensagens entregues tiveram ao menos uma tentativa vencida
 * (no pico, p50 3,6 s e p90 4,6 s na 1ª tentativa). Nenhuma se perdeu — o
 * processamento terminava e a reentrega batia no `23505` —, mas cada vencida
 * rodava a ingestão de novo, e o vencimento é o que sobra para perder a
 * mensagem no dia em que a reentrega também falhar.
 *
 * Então a mensagem nova é arquivada, aceita e respondida; a ingestão roda
 * depois da resposta (`_entrada-do-canal.ts`), e o que ficar no meio — o
 * contêiner reiniciou — o cron `webhook-replay` reprocessa pelo arquivo.
 *
 * ─── Por que SÓ mensagem nova, e não todo evento ───────────────────────────
 *
 * Mensagem nova é o único evento cuja repetição o banco absorve sozinho:
 * `unique (organization_id, external_id)` faz a segunda vez virar `23505`. Os
 * outros continuam respondendo depois de processar, como antes, porque o
 * reprocessamento atrasado de cada um tem dono e tem custo:
 *
 *   - estado do número e revisão de modelo: o último que chega vence. Um
 *     `suspenso` reprocessado minutos depois de um `conectado` deixaria o canal
 *     marcado fora do ar estando no ar;
 *   - edição e apagamento: a edição mais velha reprocessada por cima da nova
 *     devolveria o texto antigo;
 *   - desfecho de envio (`entregue`/`lida`): só protege `read` de rebaixar, e
 *     um `sent` atrasado desceria o tique de `delivered`.
 *
 * Nenhum deles é o que vencia: são poucas idas ao banco cada um.
 *
 * Vale só para o canal intermediado de WhatsApp. O de redes sociais divide a
 * rota, mas ficou como estava: o arquivo dele não grava (o CHECK de
 * `webhook_events_log.provider` não conhece o valor), e sem arquivo não há o
 * que reprocessar — responder antes perderia a mensagem.
 */
export const EVENTOS_QUE_RESPONDEM_ANTES = ["message.received", "message.sent"] as const;

/** Os canais cuja entrada responde antes de processar (ver acima). A lista mora em `./capabilities.ts`. */
export { CANAIS_QUE_RESPONDEM_ANTES };

/**
 * Este evento é respondido ANTES de processar? Puro: decide pelo canal e pelo
 * corpo, sem banco. Corpo fora do contrato responde depois, como sempre — a
 * recusa (400, com o campo nomeado) precisa chegar ao provedor.
 */
export function processaDepoisDeResponder(provider: string, rawBody: string): boolean {
  if (!CANAIS_QUE_RESPONDEM_ANTES.includes(provider)) return false;
  const leitura = lerEnvelopeZernio(rawBody);
  if (!leitura.ok) return false;
  const evento = leitura.envelope.event;
  return typeof evento === "string" && (EVENTOS_QUE_RESPONDEM_ANTES as readonly string[]).includes(evento);
}

/**
 * Processa um evento que a entrada JÁ aceitou — assinatura e conta conferidas
 * antes da resposta, e a aceitação gravada no arquivo (`valid_signature`).
 *
 * É a mesma ingestão de `handleInboundWebhook`, sem reconferir a assinatura: o
 * reprocessamento lê o corpo do arquivo, onde o segredo de quem o assinou (o da
 * sessão ou o da instalação) não está gravado. A prova é a própria linha, que
 * só o servidor escreve.
 */
export async function processarEventoAceito(
  admin: SupabaseClient,
  input: { session: InboundWebhookInput["session"]; rawBody: string; retomada?: boolean },
): Promise<InboundWebhookOutcome> {
  if (!CANAIS_QUE_RESPONDEM_ANTES.includes(input.session.provider)) {
    return { ok: false, code: "provider_mismatch", message: "canal não responde antes de processar" };
  }
  return zernioEventoConferido(admin, input.session, input.rawBody, input.retomada);
}

/** A mensagem deste corpo aceito; `null` quando o corpo não é legível ou não traz uma. */
export function mensagemDaEntradaAceita(rawBody: string): ZernioInboundMessage | null {
  const leitura = lerEnvelopeZernio(rawBody);
  if (!leitura.ok) return null;
  return parseZernioInbound(leitura.envelope);
}

async function zernioInbound(
  admin: SupabaseClient,
  input: InboundWebhookInput,
): Promise<InboundWebhookOutcome> {
  // Fail-closed, sem a exceção que virou regra no canal por QR: lá, "não
  // consegui verificar" virava "processa assim mesmo", e isso deixou toda
  // instalação aceitando mensagem forjada de quem soubesse a URL. Este provider
  // assina sempre, então não há dilema a herdar.
  if (!input.secret || input.secret.length < MIN_SECRET_LEN) {
    return { ok: false, code: "unauthorized", message: "webhook_secret_unavailable" };
  }

  const assinatura = input.headers.get("x-zernio-signature");
  if (!verifyZernioSignature(input.rawBody, assinatura, input.secret)) {
    return { ok: false, code: "unauthorized", message: "bad_signature" };
  }

  return zernioEventoConferido(admin, input.session, input.rawBody);
}

/**
 * O evento deste canal, com a assinatura JÁ conferida por quem chama.
 *
 * Separado de `zernioInbound` para que a entrada que responde antes de
 * processar (`processarEventoAceito`) e o reprocessamento do arquivo passem pela
 * MESMA ingestão que a resposta síncrona — e não por uma cópia.
 */
async function zernioEventoConferido(
  admin: SupabaseClient,
  session: InboundWebhookInput["session"],
  rawBody: string,
  retomada = false,
): Promise<InboundWebhookOutcome> {
  const input = { session, rawBody };

  // ─── O contrato do fio, ANTES de qualquer leitura ─────────────────────────
  //
  // Aqui o payload era `unknown` e cada leitor se defendia sozinho com `str()`,
  // que devolve `null` para o que não é string. Nunca estourava — e era esse o
  // problema: um `conversationId` numérico virava `null`, o parser devolvia
  // `null`, e a rota respondia 200 `evento_sem_interesse`, exatamente como
  // responde a um evento que de fato não interessa. A mensagem do cliente sumia
  // com carimbo de normalidade.
  //
  // A recusa nomeia os CAMPOS e nunca os valores (dado de cliente), e a rota a
  // fecha no arquivo do webhook com `status: "error"` — onde alguém procura.
  const leitura = lerEnvelopeZernio(input.rawBody);
  if (!leitura.ok) {
    if (leitura.motivo === "json_invalido") {
      return { ok: false, code: "invalid_json", message: "invalid_json" };
    }
    return {
      ok: false,
      code: "contrato_violado",
      message: `payload fora do contrato do canal: ${leitura.campos.join(", ")}`,
    };
  }
  const payload = leitura.envelope;

  // ─── COMENTÁRIO de post (#4075) ──────────────────────────────────────────
  // Vem ANTES do ramo social porque não é mensagem: o caminho de mensagem
  // recusaria o payload (`parseSocialMessage` exige `message`), e era assim que
  // o comentário do cliente sumia com 200 `evento_sem_interesse`.
  //
  // A conta já foi conferida por `inboundPayloadBelongsToSession`; aqui só se
  // grava. `comment.*` entrou em `EVENTOS_QUE_SEMPRE_TRAZEM_CONTA`, então um
  // comentário sem `account.id` é anomalia e não entra.
  if (parseZernioComment(payload)) {
    const resultado = await ingestZernioComment(admin, {
      organizationId: input.session.organization_id,
      channelSessionId: input.session.id,
      payload,
    });
    return { ok: true, body: { ...resultado } };
  }

  if (input.session.provider === CHANNEL_PROVIDER_SOCIAL) {
    const result = await ingestSocialInbound(admin, input.session.organization_id, input.session.id, payload);
    return { ok: true, body: { ...result } };
  }

  // ─── O que a plataforma decide sozinha ───────────────────────────────────
  //
  // Revisão de modelo e mudança de estado do número não são mensagens, mas são
  // o tipo de coisa que só se descobre no disparo que não sai — com a campanha
  // montada e o cliente esperando. Vira aviso na Central, onde o humano já
  // procura o que está errado.
  //
  // ─── Evento de NÚMERO: só vale se o número é o desta sessão ──────────────
  //
  // `whatsapp.number.*` não traz conta — a guarda de conta deixa passar —, e o
  // webhook do provedor é por espaço de trabalho, não por número. Sem esta
  // conferência, o status de outro número do mesmo espaço mudaria o estado
  // DESTE canal e abriria aviso crítico aqui. Quem decide é `number.phoneNumber`
  // (campo do schema publicado pelo provedor) contra `channel_sessions.phone_number`.
  //
  // Sem os dois lados não há comparação, e o evento fica só no arquivo do
  // webhook: sem mudar status e sem aviso. É o lado seguro também se a rota um
  // dia deixar de trazer `phone_number` — o efeito é não aplicar, nunca
  // aplicar o de outro número.
  if (payload.event?.startsWith("whatsapp.number.")) {
    const doEvento = payload.number?.phoneNumber;
    const daSessao = input.session.phone_number;
    if (!doEvento || !daSessao) {
      return { ok: true, body: { status: "ignored", reason: "numero_sem_comparacao" } };
    }
    if (!samePhone(doEvento, daSessao)) {
      return { ok: true, body: { status: "ignored", reason: "evento_de_outro_numero" } };
    }
  }

  const aviso = avisoDoEvento(payload);
  if (aviso) {
    // O espelho local também: o aviso empurra para olhar, e a tela de modelos
    // precisa mostrar o estado novo. Ver o estado velho depois de ler o aviso é
    // pior que não ter avisado.
    const espelhado = await atualizarEspelhoDoTemplate(
      admin,
      input.session.organization_id,
      payload,
      input.session.id,
    );

    // ─── Evento de CONEXÃO passa pelo vigia, não por um insert cru ──────────
    //
    // `sincronizarSaudeDaConexao` é quem grava o episódio, carimba
    // `ref_kind`+`ref_id` no ítem e — a metade que faltava — RESOLVE o aviso
    // quando a conta volta. Chamando `registrarAviso` direto, o crítico ficava
    // aberto para sempre e a reconexão abria um `info` novo ao lado dele.
    //
    // Um caminho só: quem entra aqui NÃO passa também pelo insert cru, senão a
    // Central mostraria o mesmo problema duas vezes.
    const saude = saudeDoEvento(payload);
    if (saude) {
      const desfecho = await sincronizarSaudeDaConexao(
        admin,
        // O `status` que vai para `channel_session_health` é o OBSERVADO agora,
        // não o guardado: quem acabou de falar foi o provedor, e a linha do
        // episódio serve justamente para registrar o que ele disse.
        { id: input.session.id, organization_id: input.session.organization_id, status: saude.status },
        saude,
        // O APELIDO da conexão, não o texto do evento. Passar `aviso.title` aqui
        // produzia `WhatsApp "Número SUSPENSO — não é possível enviar." fora do
        // ar (FAILED)`: título quebrado que não identifica a conexão — exatamente
        // o que o apelido existe para resolver. E fica gravado na linha.
        input.session.display_name ?? input.session.phone_number ?? "sem nome",
        // Empurrão do provedor: ele é a autoridade sobre o estado do NÚMERO, e
        // por isso a varredura não fecha o que ele abriu.
        "empurrao",
      );
      return { ok: true, body: { status: "saude", kind: aviso.kind, desfecho, espelhado } };
    }

    // A Central mostra o texto como foi gravado: o aviso nasce no idioma da
    // organização (o `aviso` acima, em português, só decidiu o caminho).
    const idioma = await idiomaDoAviso(admin, input.session.organization_id);
    const desfecho = await registrarAviso(
      admin,
      input.session.organization_id,
      avisoDoEvento(payload, idioma) ?? aviso,
    );
    return { ok: true, body: { status: "aviso", kind: aviso.kind, desfecho, espelhado } };
  }

  // ─── Edição e apagamento ────────────────────────────────────────────────
  //
  // Vêm ANTES da ingestão, como os avisos: são correções de linha que já
  // existe, não mensagens novas. Deixá-los cair no `ingest` faria uma edição
  // criar uma conversa do nada, com um texto sem nada antes dele.
  const edicao = parseZernioEdicao(payload);
  if (edicao) {
    const desfecho = await aplicarEdicaoZernio(admin, input.session.organization_id, edicao);
    return { ok: true, body: { status: "edicao", tipo: edicao.tipo, desfecho } };
  }

  const r = await ingestZernioInbound(admin, {
    organizationId: input.session.organization_id,
    channelSessionId: input.session.id,
    payload,
    retomada,
  });
  return { ok: true, body: { ...r } };
}

/**
 * Entrada do canal Datafy (recorte do #1130, @vgamkt).
 *
 * O payload é IDÊNTICO ao da Meta (o parceiro espelha a Cloud API), então a
 * leitura reusa `lerEnvelopeMeta` + `parseMetaWebhook` + `ingestMetaInbound`; o
 * que é do parceiro é só a assinatura, conferida de novo aqui porque esta
 * função também é chamada fora da rota.
 *
 * Fail-closed: sem o segredo `whsec_` gravado, nada entra. O evento só é aceito
 * se for do número e da conta DESTA sessão — a sessão veio do token do path, e
 * o corpo não escolhe onde gravar.
 */
async function datafyInbound(
  admin: SupabaseClient,
  input: InboundWebhookInput,
): Promise<InboundWebhookOutcome> {
  if (!verifyInboundWebhookSignature(input.session.provider, input.rawBody, input.headers, input.secret)) {
    return { ok: false, code: "unauthorized", message: "bad_signature" };
  }
  return processarEnvelopeDatafy(admin, input);
}

/**
 * O envelope do Datafy JÁ autenticado, pela mesma ingestão da rota.
 *
 * Exportado para o `webhook-replay` (`./reprocessar-transitoria-do-parceiro.ts`):
 * a linha que ficou `error` com `transitoria:` no arquivo volta a ser tentada
 * sem passar pelo HMAC de novo — a assinatura já foi conferida quando a entrega
 * chegou e a linha foi aberta só depois dela. Um segundo interpretador do
 * envelope divergiria do primeiro na primeira mudança do fio.
 */
export async function processarEnvelopeDatafy(
  admin: SupabaseClient,
  input: Pick<InboundWebhookInput, "session" | "rawBody">,
): Promise<InboundWebhookOutcome> {
  const leitura = lerEnvelopeMeta(input.rawBody);
  if (!leitura.ok) {
    if (leitura.motivo === "json_invalido") {
      return { ok: false, code: "invalid_json", message: "invalid_json" };
    }
    return {
      ok: false,
      code: "contrato_violado",
      message: `payload fora do contrato do canal: ${leitura.campos.join(", ")}`,
    };
  }

  const orgId = input.session.organization_id;
  const refs = await graphPartnerRefsDaSessao(admin, orgId, input.session.id);
  const eventos = parseMetaWebhook(leitura.envelope);
  const desfechos: string[] = [];
  const agora = new Date().toISOString();
  // A política de falha do lote, a MESMA da rota direta da Meta (`anotarFalha`
  // lá): transitória pede a reentrega, permanente fica arquivada com o motivo.
  // Antes dela, `failed` só entrava na lista e a entrega fechava como
  // `processed` com 200 — a mensagem sumia e o arquivo dizia que deu certo
  // (#6119).
  let pedirReentrega = false;
  const falhas: string[] = [];
  const anotarFalha = (tipo: string, r: IngestOutcome) => {
    if (r.status !== "failed") return;
    if (r.transitoria) pedirReentrega = true;
    falhas.push(`${tipo}: ${r.reason}`);
  };
  /**
   * A pergunta do apagado a pedido é do LOTE (uma consulta para todos os
   * contatos desta entrega, migration 9321). `undefined` = ainda não perguntou;
   * `null` = perguntou e falhou — aí cada evento cai na pergunta individual da
   * ingestão, que falha fechada sem parar o lote.
   */
  let apagadosDaAgenda: ApagadosNoLote | null | undefined;
  let puladosPorTitularApagado = 0;
  let puladosPorContatoAnonimizado = 0;

  for (const e of eventos) {
    // Mesma régua da rota do canal oficial: evento carimbado com outra conta é
    // de outra sessão, e ignorá-lo é o certo (200, para o provedor não repetir).
    if (refs.wabaId && e.wabaId && e.wabaId !== refs.wabaId) {
      desfechos.push("outra_conta");
      continue;
    }
    if (e.kind === "inbound_message") {
      if (e.phoneNumberId !== refs.phoneNumberId) {
        desfechos.push("outro_numero");
        continue;
      }
      const r = await ingestMetaInbound(admin, e, {
        organizationId: orgId,
        channelSessionId: input.session.id,
      });
      desfechos.push(r.status);
      anotarFalha("mensagem", r);
      continue;
    }
    if (e.kind === "outbound_echo") {
      // Coexistência pelo parceiro: resposta dada pelo app WhatsApp Business.
      if (e.phoneNumberId !== refs.phoneNumberId) {
        desfechos.push("outro_numero");
        continue;
      }
      const r = await ingestMetaEcho(admin, e, {
        organizationId: orgId,
        channelSessionId: input.session.id,
      });
      desfechos.push(`eco:${r.status}`);
      anotarFalha("eco", r);
      continue;
    }
    if (e.kind === "app_contact_sync") {
      // Coexistência pelo parceiro: contato editado no endereço do app. Mesma
      // régua das outras entradas — o número do payload tem de ser o DESTA sessão,
      // senão é de outro número e não vaza para cá.
      if (e.phoneNumberId !== refs.phoneNumberId) {
        desfechos.push("outro_numero");
        continue;
      }
      if (apagadosDaAgenda === undefined) {
        const lote = await perguntarTitularesApagadosNoLote(
          admin,
          orgId,
          eventos.filter((x) => x.kind === "app_contact_sync").map((x) => x.phone),
        );
        apagadosDaAgenda = lote.erro ? null : lote.apagados;
        if (lote.erro) {
          logger.error("[meta.ingest] a pergunta do titular apagado no lote falhou", {
            organization_id: orgId,
            erro: lote.erro,
          });
        }
      }
      const r = await ingestMetaAppContactSync(
        admin,
        e,
        { organizationId: orgId, channelSessionId: input.session.id },
        apagadosDaAgenda ?? undefined,
      );
      desfechos.push(`contato:${r.status}`);
      anotarFalha("contato", r);
      if (r.status === "ignored" && r.reason === MOTIVO_TITULAR_APAGADO) {
        puladosPorTitularApagado += 1;
      }
      if (r.status === "ignored" && r.reason === MOTIVO_CONTATO_ANONIMIZADO) {
        puladosPorContatoAnonimizado += 1;
      }
      continue;
    }
    if (e.kind === "message_status") {
      await admin
        .from("messages")
        .update({ status: e.status === "failed" ? "failed" : "sent", updated_at: agora })
        .eq("organization_id", orgId)
        .eq("external_id", e.externalId);
      desfechos.push("status");
      continue;
    }
    if (e.kind === "template_status") {
      // A revisão da plataforma decide depois da criação: sem isto a definição
      // ficava PENDING no espelho até alguém clicar em Sincronizar, e o seletor
      // do inbox não a oferecia. Escopo pela CONEXÃO desta entrega — a coluna
      // `waba_id` do espelho deste canal guarda o número, não a conta.
      const { data: espelhados, error } = await admin
        .from("meta_templates")
        .update({ status: e.event, rejected_reason: e.reason, updated_at: agora })
        .eq("organization_id", orgId)
        .eq("channel_session_id", input.session.id)
        .eq("name", e.templateName)
        .eq("language", e.templateLanguage)
        .select("id");
      // O aviso vem DEPOIS do espelho: o empurrão para olhar não pode chegar
      // antes de a tela que ele manda abrir já estar certa. Mesmo caminho do
      // canal oficial direto (`meta/aviso-do-modelo`), e nunca uma segunda
      // tabela de avisos — a Central é uma só.
      // E só quando o update casou linha: zero linhas volta sem erro, e o aviso
      // apontaria para um modelo que a tela não lista.
      let desfecho = "modelo_nao_atualizado";
      if (!error && (espelhados?.length ?? 0) > 0) {
        desfecho = desfechoDoAviso(
          await avisarStatusDoModelo(
            admin,
            { organizationId: orgId, channelSessionId: input.session.id },
            e,
          ),
        );
      }
      desfechos.push(desfecho);
      continue;
    }
    desfechos.push("ignorado");
  }

  // O que ficou de fora por LGPD não some em silêncio — `outcomes` só diz
  // `contato:ignored`. Só o contador, nunca o telefone.
  if (puladosPorTitularApagado > 0 || puladosPorContatoAnonimizado > 0) {
    logger.info("[meta.ingest] contatos da agenda não sincronizados por LGPD", {
      organization_id: orgId,
      pulados_por_titular_apagado: puladosPorTitularApagado,
      pulados_por_contato_anonimizado: puladosPorContatoAnonimizado,
    });
  }

  // A falha de gravação NÃO se resume a `outcomes`: ela sobe com o desfecho
  // para a entrada decidir entre pedir a reentrega (transitória) e arquivar o
  // corpo com o motivo (permanente). Sem isso o lote terminava sempre em
  // `ok: true` e o arquivo fechava `processed` com a mensagem perdida (#6119).
  if (falhas.length > 0) {
    return {
      ok: true,
      body: { received: eventos.length, outcomes: desfechos },
      falhas: { motivos: falhas, transitoria: pedirReentrega },
    };
  }

  return { ok: true, body: { received: eventos.length, outcomes: desfechos } };
}

/**
 * O corpo do 200 que um canal ESPERA no webhook, quando não é o JSON padrão.
 *
 * O fornecedor de SMS lê a resposta do webhook como instrução (TwiML): um JSON
 * ali é entregue, mas vira o aviso 12300 no painel dele a cada mensagem — o
 * operador abre o painel e vê erro onde não há. A resposta vazia diz "recebido,
 * não responda nada", e a resposta de verdade sai depois, pelo adapter.
 *
 * `null` = o canal aceita o JSON de `ok()`. Mora aqui, e não na rota, porque a
 * rota não pode perguntar QUAL canal é (invariante 1).
 */
export function respostaDeRecebimentoDoCanal(provider: string): { corpo: string; contentType: string } | null {
  if (provider === CHANNEL_PROVIDER_TWILIO) {
    return { corpo: '<?xml version="1.0" encoding="UTF-8"?><Response></Response>', contentType: "text/xml; charset=utf-8" };
  }
  return null;
}

/**
 * SMS recebido (#4415). Confere a assinatura de novo (o handler também serve a
 * quem não passou pela rota HTTP), lê o formulário pelo Zod, confirma que a
 * conta e o número são os DESTA conexão, e entrega à ingestão por telefone.
 */
async function smsInbound(admin: SupabaseClient, input: InboundWebhookInput): Promise<InboundWebhookOutcome> {
  if (
    !verifyInboundWebhookSignature(input.session.provider, input.rawBody, input.headers, input.secret, input.urlPublica ?? null)
  ) {
    return { ok: false, code: "unauthorized", message: "bad_signature" };
  }

  const params = formularioDoWebhook(input.rawBody);
  if (ehAvisoDeStatus(params)) return smsStatusInbound(admin, input, params);

  const leitura = lerSmsRecebido(params);
  if (!leitura.ok) {
    return {
      ok: false,
      code: "contrato_violado",
      message: `payload fora do contrato do canal: ${leitura.campos.join(", ")}`,
    };
  }
  const { sms } = leitura;

  const { data, error } = await admin
    .from("channel_sessions")
    .select("twilio_account_sid, phone_number")
    .eq("organization_id", input.session.organization_id)
    .eq("id", input.session.id)
    .maybeSingle();
  if (error) throw new Error("sms_session_lookup_failed");
  const sessao = data as { twilio_account_sid: string | null; phone_number: string | null } | null;

  // A chave assina por CONTA: um webhook de outro número da mesma conta,
  // apontado para esta URL por engano, passaria pela assinatura. Por isso o
  // número e a conta são conferidos contra a conexão.
  if (!sessao || sessao.twilio_account_sid !== sms.contaId) {
    return { ok: true, body: { status: "ignored", reason: "outra_conta" } };
  }
  if (!sessao.phone_number || !samePhone(sessao.phone_number, sms.para)) {
    return { ok: true, body: { status: "ignored", reason: "outro_numero" } };
  }

  const r = await ingerirSmsRecebido(admin, {
    organizationId: input.session.organization_id,
    channelSessionId: input.session.id,
    sms,
  });
  return { ok: true, body: { ...r } };
}

/**
 * Aviso de status de um SMS que enviamos (o recibo de entrega). Chega na mesma
 * URL e com a mesma assinatura do SMS recebido, já conferida por quem chama.
 * A mesma guarda de conta e número vale aqui, com o número da conexão no
 * `From`: no aviso, quem enviou fomos nós.
 */
async function smsStatusInbound(
  admin: SupabaseClient,
  input: InboundWebhookInput,
  params: Record<string, string>,
): Promise<InboundWebhookOutcome> {
  const leitura = lerAvisoDeStatus(params);
  if (!leitura.ok) {
    return {
      ok: false,
      code: "contrato_violado",
      message: `aviso de status fora do contrato do canal: ${leitura.campos.join(", ")}`,
    };
  }
  const { aviso } = leitura;

  const { data, error } = await admin
    .from("channel_sessions")
    .select("twilio_account_sid, phone_number")
    .eq("organization_id", input.session.organization_id)
    .eq("id", input.session.id)
    .maybeSingle();
  if (error) throw new Error("sms_session_lookup_failed");
  const sessao = data as { twilio_account_sid: string | null; phone_number: string | null } | null;
  if (!sessao || sessao.twilio_account_sid !== aviso.contaId) {
    return { ok: true, body: { status: "ignored", reason: "outra_conta" } };
  }
  if (!sessao.phone_number || !samePhone(sessao.phone_number, aviso.de)) {
    return { ok: true, body: { status: "ignored", reason: "outro_numero" } };
  }

  const r = await aplicarAvisoDeStatus(admin, {
    organizationId: input.session.organization_id,
    channelSessionId: input.session.id,
    aviso,
  });
  return { ok: true, body: { ...r } };
}

/**
 * O bot do Telegram entra por aqui.
 *
 * Duas diferenças em relação aos outros canais, e só duas: (1) a prova de
 * origem é o `secret_token` do cabeçalho, não um HMAC do corpo; (2) o update
 * pode ser de um chat que não é conversa (canal, grupo de outro robô) — e aí o
 * desfecho é `ignored`, não erro. O `bot_id` vem da SESSÃO, nunca do corpo.
 */
async function telegramInbound(
  admin: SupabaseClient,
  input: InboundWebhookInput,
): Promise<InboundWebhookOutcome> {
  if (!verifyInboundWebhookSignature(input.session.provider, input.rawBody, input.headers, input.secret)) {
    return { ok: false, code: "unauthorized", message: "bad_signature" };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(input.rawBody);
  } catch {
    return { ok: false, code: "invalid_json", message: "invalid_json" };
  }

  const resultado = await ingestTelegramInbound(admin, {
    organizationId: input.session.organization_id,
    channelSessionId: input.session.id,
    payload,
  });

  return { ok: true, body: { ...resultado } };
}

/**
 * O canal FZAP entra por aqui. Confere a assinatura de novo (o handler também
 * serve a quem não passou pela rota HTTP), lê o envelope documentado e roteia
 * cada tipo para o seu efeito: mensagem, recibo, estado ou observação.
 */
async function fzapInbound(
  admin: SupabaseClient,
  input: InboundWebhookInput,
): Promise<InboundWebhookOutcome> {
  if (!verifyInboundWebhookSignature(input.session.provider, input.rawBody, input.headers, input.secret)) {
    return { ok: false, code: "unauthorized", message: "bad_signature" };
  }
  const leitura = lerEntregaFzap(input.rawBody, input.headers);
  if (!leitura.ok) {
    return leitura.motivo === "json_invalido"
      ? { ok: false, code: "invalid_json", message: "invalid_json" }
      : {
          ok: false,
          code: "contrato_violado",
          message: `payload fora do contrato do canal: ${leitura.campos.join(", ")}`,
        };
  }
  const { envelope } = leitura;
  if (envelope.tipo === "Message") {
    const r = await ingerirEnvelopeFzap(admin, {
      organizationId: input.session.organization_id,
      channelSessionId: input.session.id,
      envelope,
    });
    return { ok: true, body: { ...r } };
  }
  if (envelope.tipo === "Receipt" || envelope.tipo === "ReadReceipt") {
    const r = await aplicarReciboFzap(admin, {
      organizationId: input.session.organization_id,
      channelSessionId: input.session.id,
      evento: envelope.evento,
      lido: envelope.tipo === "ReadReceipt",
    });
    return { ok: true, body: { ...r } };
  }
  if (envelope.tipo === "Connected" || envelope.tipo === "Disconnected") {
    const r = await aplicarEstadoFzap(admin, {
      organizationId: input.session.organization_id,
      channelSessionId: input.session.id,
      conectado: envelope.tipo === "Connected",
      evento: envelope.evento,
    });
    return { ok: true, body: { ...r } };
  }
  if (envelope.tipo === "MediaRetry") {
    return { ok: true, body: { status: "ignored", reason: "media_retry_observado" } };
  }
  return { ok: true, body: { status: "ignored", reason: "evento_desconhecido" } };
}
