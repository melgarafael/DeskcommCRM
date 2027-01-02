/**
 * Minimal WAHA REST client used during onboarding (and elsewhere). Returns
 * `null` from `getWahaClient()` when env is not configured so callers can
 * gracefully render a "Docker is not up" banner instead of crashing.
 *
 * Auth: o contêiner recebe SHA512 hex; X-Api-Key recebe a chave plaintext.
 */
import { z } from "zod";
import { describeWahaServer, type WahaServerCapabilities } from "@/lib/channels/waha-server";

import { logger } from "@/lib/logger";
import {
  aplicarProxyNaConfig,
  proxyConfereNaConfig,
  proxyParaConfigDoWaha,
  ProxyRecusadoError,
  recusaDoDestinoDoProxy,
  type ProxyDeSaida,
} from "@/lib/channels/proxy-de-saida";
import { wahaPayloadSchema, type WahaPayload } from "@/lib/waha/envelope";
import { classificarFalhaDeAlcance, explicarFalhaDeAlcance } from "@/lib/net/alcance";
import { TETO_DE_MIDIA_MS } from "@/lib/waha/teto-de-midia";

/** Uma etiqueta do WhatsApp Business como o transporte a entrega (#5296). */
export interface EtiquetaDoWhatsappDoCanal {
  id: string;
  nome: string;
  /** `type` do WhatsApp: 5 personalizada, 4 modelo, 0/ausente antiga. */
  tipo: number | null;
  ativa: boolean | null;
}

/**
 * AS CONVERSAS QUE O CRM NÃO ATENDE, E POR ISSO NÃO PRECISA RECEBER.
 *
 * ─── O que isto custava, medido no banco de produção ────────────────────────
 *
 * Todo evento que o WAHA manda é arquivado inteiro em `webhook_events_log`.
 * Separando os eventos de mensagem por origem, em 20/08/2026:
 *
 *   estados / difusão ......... 23.010 eventos ... 271 MB
 *   grupos .................... 17.970 eventos .... 89 MB
 *   canais / newsletter ........ 1.818 eventos .... 16 MB
 *   conversa 1-a-1 ............. 4.739 eventos .... 19 MB   ← o negócio
 *
 * Ou seja: 376 dos 395 MB eram conversa que o CRM RECEBE, GRAVA INTEIRA e
 * DESCARTA. `handleInbound` já ignora tudo que não é 1-a-1 — o dinheiro era
 * gasto antes da decisão, no transporte e no arquivo.
 *
 * ─── Por que no WAHA e não num `if` nosso ───────────────────────────────────
 *
 * A doc dele é explícita: `ignore` impede "event processing AND database
 * storage" — ou seja, ele nem processa nem guarda. Um filtro do nosso lado
 * chegaria tarde: a mensagem já teria atravessado a rede, ocupado CPU do
 * contêiner e entrado no banco DELE. Cortar na fonte é a única versão que
 * economiza as três coisas.
 *
 * ─── Grupos entram na lista, e isso não muda o produto ──────────────────────
 *
 * O CLAUDE.md manda pular o vínculo de CRM quando o chat termina em `@g.us`.
 * Já hoje nenhuma mensagem de grupo vira conversa, contato ou lead: o
 * comportamento visível é idêntico com ou sem esta linha. O que muda é parar
 * de pagar por elas. Quem um dia quiser grupos inverte a chave.
 */
export const CONVERSAS_IGNORADAS = {
  /** Os "estados" que os contatos publicam. Sozinhos eram 69% do arquivo. */
  status: true,
  /** Listas de difusão. */
  broadcast: true,
  /** Canais / newsletters. */
  channels: true,
  /** Ver o parágrafo acima: o CRM já os descarta na entrada. */
  groups: true,
} as const;

/**
 * O ACERVO DO NÚMERO — o histórico que existe ANTES da vinculação.
 *
 * ─── O defeito (issue #999) ────────────────────────────────────────────────
 *
 * A sessão do NOWEB nascia só com o filtro: `config: { ignore }`. O padrão da
 * engine é `store { enabled: false, fullSync: false }` e não há variável de
 * ambiente que o mude — quem cria a sessão é que precisa PEDIR. Sem o pedido,
 * o canal não guarda nem entrega o que já estava no aparelho: só o que
 * acontece depois da vinculação. Medido na instalação da issue: 3 conversas e
 * 1 MB, contra 825 conversas e 57 MB com o acervo pedido.
 *
 * ─── Por que `fullSync` e não só `enabled` ─────────────────────────────────
 *
 * `fullSync` manda baixar o histórico ANTERIOR à vinculação. Ligando só
 * `enabled`, o acervo só enche a partir de agora — o mesmo defeito com outra
 * roupa. O custo é real e é do pareamento: na vinculação de um número
 * movimentado, o canal baixa o passado inteiro (tempo, CPU e disco DELE, no
 * teto de memória do contêiner). Quem não quer esse custo não liga a opção.
 *
 * ─── Desligado por padrão: decisão do mantenedor, não descuido ─────────────
 *
 * A #999 reabriu com decisão registrada na issue: desligado por padrão, com
 * opção POR CONEXÃO. O acervo guarda dado pessoal fora do alcance da
 * anonimização do CRM (ela limpa o banco do CRM, não o do canal), e o que ele
 * destrava hoje é pouco — o CRM ainda não lê o histórico de volta. Por isso a
 * constante abaixo NÃO entra no corpo sozinha: quem liga é a conexão
 * (`channel_sessions.metadata.guardar_historico`, sem migration).
 *
 * `resolvePhoneForLid`, mais abaixo neste arquivo, depende do store — a tabela
 * que traduz `<lid>` em telefone só existe com ele ligado. O caminho que cria
 * a sessão dispensava o que outro caminho do mesmo arquivo exigia.
 */
export const ACERVO_DO_HISTORICO = {
  /** Liga o acervo: sem isto o canal não guarda nem entrega o que já passou. */
  enabled: true,
  /** Baixa o histórico anterior à vinculação, não só o que vier depois. */
  fullSync: true,
} as const;

/**
 * O que a CONEXÃO pede ao canal na criação/reconfiguração da sessão.
 *
 * `undefined`/`{}` = o corpo continua idêntico ao de antes da #999. O nome da
 * opção é o do botão na tela, para o leitor do chamador reconhecer a decisão.
 *
 * Três estados, não dois: `true` liga, `false` desliga, e AUSENTE não toca no
 * `store` — deixa como encontrou. A reconexão de quem não tem a chave no
 * `metadata` chega sem a opção, e a sessão dela pode ter o store ligado por
 * fora (pelo painel do canal, ou criada enquanto o #1000 esteve na main). A
 * doc do NOWEB avisa: "Do not change the values after you scanned QR, it can
 * lead to the loss of the chat history". Desligar só com `false` explícito,
 * que vem do PATCH /acervo — escolha de quem administra, na tela.
 */
export interface OpcoesDeAcervo {
  /** Guarda (`true`) ou desliga (`false`) o acervo; ausente = não mexe. */
  guardarHistorico?: boolean;
  /**
   * Proxy de saída da sessão (#4916): `undefined` = não mexe (o corpo de
   * `createSession` continua idêntico ao de antes do recurso), `null` = remove
   * o proxy da config, objeto = aplica. Quem resolve número → empresa → nada é
   * `resolverProxyDeSaida`, em `lib/channels/proxy-de-saida.ts`.
   */
  proxy?: ProxyDeSaida | null;
  /**
   * Aplica o proxy MESMO quando a comparação diz que ele já está igual. Só o
   * PATCH do cartão usa: a senha não volta na leitura do WAHA, então trocar só
   * a senha não seria detectado — e o operador confirmou a reconexão.
   */
  forcarProxy?: boolean;
}

/** O `store` que a sessão TEM hoje — `null` = a engine está no default (desligado). */
function storeDaSessao(config: Record<string, unknown> | null | undefined) {
  const noweb = config?.noweb;
  if (!noweb || typeof noweb !== "object" || Array.isArray(noweb)) return null;
  const store = (noweb as Record<string, unknown>).store;
  if (!store || typeof store !== "object" || Array.isArray(store)) return null;
  return store as { enabled?: unknown; fullSync?: unknown };
}

/**
 * A sessão já está do jeito que a conexão PEDIU?
 *
 * `guardar=false` conforma com o default da engine (sem `noweb.store`, ou com
 * `enabled: false`); `guardar=true` exige `enabled: true`. É a régua de AMBOS
 * os lados: ela decide se a convergência precisa de um PUT, e um PUT reinicia
 * a sessão — ninguém pode pagar restart por uma opção que não mudou.
 */
function acervoEstaConferido(config: Record<string, unknown> | null | undefined, guardar: boolean | undefined): boolean {
  if (guardar === undefined) return true;
  const ligado = storeDaSessao(config)?.enabled === true;
  return guardar ? ligado : !ligado;
}

/** Grava (ou desliga) o acervo na config que vai no PUT, sem tocar no resto do `noweb`. */
function aplicarAcervoNaConfig(config: Record<string, unknown>, guardar: boolean | undefined): void {
  if (acervoEstaConferido(config, guardar)) return;
  const atual = config.noweb;
  const noweb = atual && typeof atual === "object" && !Array.isArray(atual)
    ? { ...(atual as Record<string, unknown>) }
    : {};
  noweb.store = guardar ? ACERVO_DO_HISTORICO : { enabled: false, fullSync: false };
  config.noweb = noweb;
}

/**
 * As chaves do filtro que o CRM IMPÕE. `groups` fica de fora de propósito: desde a
 * funcionalidade de grupos na inbox, quem decide `groups` é `definirRecebimentoDeGrupos`,
 * a partir de `channel_session_groups`. Compatibilidade e convergência não a tocam.
 */
export const CHAVES_DO_FILTRO_FIXAS = Object.fromEntries(
  Object.entries(CONVERSAS_IGNORADAS).filter(([k]) => k !== "groups"),
) as Omit<typeof CONVERSAS_IGNORADAS, "groups">;

/**
 * Teto de relógio das chamadas ao WAHA.
 *
 * 15s não é número escolhido aqui: é o que `docs/specs/03-spec-whatsapp-waha.md`
 * já prescrevia na linha 636 (`timeoutMs: cfg?.timeoutMs ?? 15_000`). Duas
 * réguas para a mesma grandeza divergem na primeira mudança.
 *
 * O WAHA é dependência externa e cai. O modo de falha caro não é a recusa
 * imediata — essa devolve `ECONNREFUSED` na hora — é o socket que ACEITA e não
 * responde: sem teto, a Server Action ou a rota fica presa até o limite do
 * runtime. (issue #470)
 */
export const TETO_PADRAO_MS = 15_000;

// O teto de mídia mora em `./teto-de-midia`, sem dependência de servidor: o
// navegador espera o envio de mídia por ele (`hooks/inbox/useSendMessage.ts`).
export { TETO_DE_MIDIA_MS };

/**
 * O ERRO DIZ O STATUS. NUNCA O CORPO QUE O WAHA DEVOLVEU.
 *
 * ─── Por onde o corpo saía ──────────────────────────────────────────────────
 *
 * Oito pontos deste arquivo montavam a exceção como
 * `waha_<acao>_<status>: <200 primeiros bytes do corpo>`. E essa mensagem não
 * fica no log: as três rotas de sessão a devolvem ao cliente HTTP —
 *
 *   app/api/v1/channel-sessions/route.ts:127
 *   app/api/v1/channel-sessions/[id]/route.ts:324
 *   app/api/v1/channel-sessions/[id]/reconnect/route.ts:155
 *
 *       return fail("waha_error", wahaFriendlyError(err), 502, { requestId });
 *
 * e `wahaFriendlyError` termina em `... (WAHA): ${msg}` para tudo que
 * `classificarFalhaDeAlcance` não reconhece — que é justamente o caso de um
 * HTTP com status: não houve falha de rede, houve resposta. Ou seja: o corpo
 * de um serviço de terceiro atravessava a nossa API e chegava ao navegador.
 *
 * ─── Por que "logar em vez de propagar" não é a saída ───────────────────────
 *
 * A alternativa óbvia seria manter o corpo, mas só no log estruturado. O
 * cabeçalho de `lib/logger.ts` fecha essa porta com todas as letras: "Never log
 * secrets, raw tokens, message bodies, CPF, or phone numbers". O corpo de erro
 * do WAHA é, por construção, um envelope que pode conter qualquer um dos
 * cinco — ele responde sobre sessões cujo conteúdo é conversa de cliente.
 * Conteúdo de origem desconhecida não vira nem resposta nem linha de log.
 *
 * ─── O que NÃO se perde ─────────────────────────────────────────────────────
 *
 * O status HTTP continua no nome do erro (`waha_create_500`), e ele é o que
 * separa "configuração/credencial" (4xx) de "o WAHA quebrou" (5xx). O teto de
 * relógio continua dizendo `waha_timeout` com o alvo. Quem precisa do corpo
 * inteiro lê o log do próprio contêiner do WAHA, que é onde ele nasce e o
 * único lugar em que ele já estava com dono.
 *
 * Achado de @prevprocesso-maker no PR #465.
 */
export interface WahaClientOpts {
  /** Sobrescreve o teto padrão. Existe para o teste; produção usa o default. */
  tetoMs?: number;
}

const sessionSnapshotSchema = z.object({
  name: z.string(),
  status: z.string(),
  config: z.record(z.string(), z.unknown()).nullable().optional(),
  engine: z.union([z.string(), z.object({ engine: z.string().optional() })]).optional(),
  me: z.record(z.string(), z.unknown()).nullable().optional(),
  qr: z.string().optional(),
}).passthrough();

export type WahaSessionSnapshot = z.infer<typeof sessionSnapshotSchema>;
type SessionOperation = "create" | "start" | "restart" | "stop" | "logout" | "delete";

/**
 * Um contato do aparelho, como o `GET /api/contacts/all` devolve (doc do WAHA,
 * seção "Get all contacts").
 *
 * `name` é o nome salvo na AGENDA do aparelho; `pushname` é o nome de perfil
 * do WhatsApp. Os marcadores vêm como `null` quando o WAHA não os traz —
 * mentir com `false` convidaria o chamador a tratar "não sei" como "não é".
 */
export interface ContatoDoAparelho {
  id: string;
  name: string | null;
  pushname: string | null;
  /** `true` = está salvo na agenda do aparelho. */
  isMyContact: boolean | null;
  /** `true` = o número tem WhatsApp. `false` = salvo na agenda, mas sem WhatsApp. */
  isWAContact: boolean | null;
  /** `true` = é o próprio número do operador. */
  isMe: boolean | null;
}

/** Tolerante aos extras que o WAHA acrescenta; só o que usamos é tipado. */
const contatoDoAparelhoSchema = z.object({
  id: z.string(),
  name: z.string().nullish(),
  pushname: z.string().nullish(),
  pushName: z.string().nullish(),
  isMyContact: z.boolean().nullish(),
  isWAContact: z.boolean().nullish(),
  isMe: z.boolean().nullish(),
}).passthrough();


/** Mantém o prefixo/status que checkHealth e os callers já classificam. */
export class WahaSessionError extends Error {
  constructor(
    public readonly operation: SessionOperation,
    public readonly httpStatus: number,
  ) {
    super(`waha_${operation}_${httpStatus}`);
    this.name = "WahaSessionError";
  }
}

/**
 * A recusa do ENVIO pelo WhatsApp, com o código que vem no CORPO.
 *
 * Os três envios (`sendMessage`, `sendContactVcard`, `sendMedia`) respondem 500
 * quando o WhatsApp recusa, e o número do erro NÃO está no status HTTP — está
 * no corpo (`{"exception":{"message":"2 UNKNOWN: server returned error 463"}}`,
 * como a documentação do WAHA mostra em `overview/how-to-avoid-blocking`).
 * Lançar só `waha_500`, como se fazia aqui, apagava a única informação que separa "o número foi restrito a
 * contatos novos" de "o serviço caiu": a primeira não melhora reconectando — e
 * é o que piora o quadro —, a segunda sim.
 *
 * `message` continua `waha_<status>` porque é isso que os leitores de hoje
 * procuram (`statusHttpDoErroWaha`); o código do WhatsApp viaja em campo
 * próprio, para quem sabe o que ele significa (`restricaoDaRecusaDoEnvio` em
 * `../channels/adapters/waha.ts`).
 */
export class RecusaDoEnvioDoWhatsapp extends Error {
  constructor(
    public readonly httpStatus: number,
    /** O código que o WhatsApp devolveu no corpo (463, 475…), quando há. */
    public readonly codigo: number | null,
    /**
     * O WAHA quebrou sem dizer que o WhatsApp recusou: a mensagem pode ter
     * saído (`envioFicouIncerto`). Decidido em `recusaDoEnvio`.
     */
    public readonly respostaIncerta: boolean = false,
  ) {
    super(`waha_${httpStatus}`);
    this.name = "RecusaDoEnvioDoWhatsapp";
  }
}

/** O `server returned error <código>` do corpo — a forma medida do WAHA. */
const CODIGO_NO_CORPO = /server returned error\s+(\d{1,4})/i;

/**
 * O código do WhatsApp lido do corpo da recusa, ou `null`.
 *
 * Puro e exportado porque é ele que carrega a diferença entre "contato novo
 * bloqueado" (463), "cota de contatos novos esgotada" (475) e qualquer outro
 * 500 do transporte — e um leitor desses merece caso próprio.
 */
export function codigoDaRecusaNoCorpo(corpo: string): number | null {
  const achado = CODIGO_NO_CORPO.exec(corpo);
  return achado ? Number(achado[1]) : null;
}

/**
 * Os textos de 5xx que PROVAM que nada saiu: a sessão não existe ou não tem
 * aparelho, ou o processo do motor não atendeu.
 *
 * "websocket not connected" e "Connection Closed" ficam FORA de propósito: o
 * motor GOWS também devolve o primeiro depois de já ter mandado a mensagem e
 * perdido a conexão esperando o recibo.
 */
const NADA_SAIU =
  /session (?:is )?not (?:found|started)|doesn't contain a device JID|No connection established|ECONNREFUSED/i;

/**
 * A resposta de erro de um ENVIO, com o código do WhatsApp lido do CORPO.
 *
 * Num 5xx o padrão é a DÚVIDA: o WAHA devolve 500 também quando a conexão cai ou
 * o tempo acaba DEPOIS de a mensagem sair. Só provam o contrário o código do
 * WhatsApp, um texto de `NADA_SAIU` e o 503 (o serviço não atendeu o pedido).
 *
 * `res.text()` num `!res.ok` é leitura única e barata — o corpo do erro do WAHA
 * é um JSON curto. Falha ao ler o corpo não impede a recusa: o erro sai com
 * `codigo: null` (o envio não deixa de falhar por causa do diagnóstico).
 */
export async function recusaDoEnvio(res: Response): Promise<RecusaDoEnvioDoWhatsapp> {
  const corpo = await res.text().catch(() => "");
  const codigo = codigoDaRecusaNoCorpo(corpo);
  return new RecusaDoEnvioDoWhatsapp(
    res.status,
    codigo,
    res.status >= 500 && res.status !== 503 && codigo === null && !NADA_SAIU.test(corpo),
  );
}

const errorEnvelope = z.object({ statusCode: z.number(), error: z.string(), message: z.string() });

/**
 * O leitor da lista de participantes (`participantesDoGrupo`), puro para o
 * teste ler a forma medida sem rede. Aceita a v2 (`{ id, pn }`) e a v1
 * (`{ id, phoneNumber }`); `id` em `@lid` vira `lid`, e o telefone sai em
 * E.164 (`+<dígitos>`) — o MESMO formato do `group_sender` e das menções
 * recebidas, para a lista e a bolha procurarem o contato pela mesma chave.
 */
export function lerParticipantesDoGrupo(
  bruto: unknown,
): Array<{ jid: string; lid: string | null; phone: string | null }> {
  if (!Array.isArray(bruto)) return [];
  const vistos = new Set<string>();
  const lista: Array<{ jid: string; lid: string | null; phone: string | null }> = [];
  for (const item of bruto) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : null;
    const m = id ? /^(\d{5,40})@(lid|c\.us|s\.whatsapp\.net)$/.exec(id) : null;
    if (!m) continue;
    const [, digitos, sufixo] = m as unknown as [string, string, string];
    // O envio aceita `@lid` e `@c.us`; o `@s.whatsapp.net` da v1 é o mesmo
    // telefone com outro sufixo.
    const jid = sufixo === "lid" ? `${digitos}@lid` : `${digitos}@c.us`;
    if (vistos.has(jid)) continue;
    vistos.add(jid);
    const pnBruto = typeof o.pn === "string" ? o.pn : typeof o.phoneNumber === "string" ? o.phoneNumber : null;
    const pn = pnBruto ? /^(\d{8,15})@/.exec(pnBruto)?.[1] ?? null : null;
    const telefoneDoId = sufixo === "lid" ? null : digitos.length >= 8 && digitos.length <= 15 ? digitos : null;
    const telefone = pn ?? telefoneDoId;
    lista.push({ jid, lid: sufixo === "lid" ? digitos : null, phone: telefone ? `+${telefone}` : null });
  }
  return lista;
}

/**
 * Um pedido de entrada pendente num grupo com aprovação ligada (#6346).
 *
 * Forma do WAHA 2026.11.1 (documentação de Groups › Join requests):
 * `{ requesterId, requesterPn, addedById, parentGroupId, requestMethod, timestamp }`.
 * O `requesterId` chega em `@lid` na maioria dos grupos, e o telefone — quando
 * o WAHA consegue resolver — vem à parte em `requesterPn` (`@c.us`). Guardar os
 * dois separados é o que permite conferir o número SEM confundir os dígitos do
 * `@lid` com telefone: `lid` é identidade opaca e `phone` só existe quando há
 * prova de telefone (`requesterPn` ou um `requesterId` que já é telefone).
 */
export interface PedidoDeEntradaDoGrupo {
  requesterId: string;
  requesterPn: string | null;
  lid: string | null;
  phone: string | null;
  requestMethod: string | null;
  timestamp: number | null;
}

/**
 * Leitor puro da lista de pedidos de entrada. Devolve `null` quando o corpo não
 * é lista — resposta 200 com formato inesperado NÃO pode virar "não há pedido
 * nenhum", senão a automação acharia que a fila esvaziou.
 */
export function lerPedidosDeEntrada(bruto: unknown): PedidoDeEntradaDoGrupo[] | null {
  if (!Array.isArray(bruto)) return null;
  const lista: PedidoDeEntradaDoGrupo[] = [];
  for (const item of bruto) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const requesterId = typeof o.requesterId === "string" ? o.requesterId : null;
    if (!requesterId) continue;
    const doId = /^(\d{5,40})@(lid|c\.us|s\.whatsapp\.net)$/.exec(requesterId);
    const lid = doId?.[2] === "lid" ? (doId[1] ?? null) : null;
    const pnBruto = typeof o.requesterPn === "string" ? o.requesterPn : null;
    const pnDigitos = pnBruto ? /^(\d{8,15})@(?:c\.us|s\.whatsapp\.net)$/.exec(pnBruto)?.[1] ?? null : null;
    const doIdTelefone = doId && doId[2] !== "lid" && (doId[1] ?? "").length >= 8 && (doId[1] ?? "").length <= 15 ? doId[1] : null;
    const telefone = pnDigitos ?? doIdTelefone;
    lista.push({
      requesterId,
      requesterPn: pnBruto,
      lid,
      phone: telefone ? `+${telefone}` : null,
      requestMethod: typeof o.requestMethod === "string" ? o.requestMethod : null,
      timestamp: typeof o.timestamp === "number" ? o.timestamp : null,
    });
  }
  return lista;
}

/** Envelopes exatos observados/upstream; não há allowlist genérica de 409. */
function knownSessionConflict(body: unknown, status: number, operation: SessionOperation, name: string): boolean {
  const parsed = errorEnvelope.safeParse(body);
  if (!parsed.success || parsed.data.statusCode !== status) return false;
  const value = parsed.data;
  if (status === 404) return value.error === "Not Found" && value.message === "Session not found";
  if (status !== 422 || value.error !== "Unprocessable Entity") return false;
  if (operation === "create") return value.message === `Session '${name}' already exists. Use PUT to update it.`;
  if (operation === "start") return value.message === `Session '${name}' is already started.`;
  return false;
}

export class WahaClient {
  private readonly tetoMs: number;

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    opts: WahaClientOpts = {},
  ) {
    this.tetoMs = opts.tetoMs ?? TETO_PADRAO_MS;
  }

  /**
   * `fetch` com teto, e com erro que DIZ que foi o relógio.
   *
   * Sem a segunda parte, um estouro de teto chega ao log como um erro de rede
   * genérico e o diagnóstico começa procurando defeito de contrato — que é o
   * caminho mais caro possível para "a dependência externa não respondeu".
   */
  private async fetchComTeto(
    url: string | URL,
    init: RequestInit,
    tetoMs?: number,
  ): Promise<Response> {
    const teto = tetoMs ?? this.tetoMs;
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(teto) });
    } catch (e) {
      const nome = e instanceof Error ? e.name : "";
      if (nome === "TimeoutError" || nome === "AbortError") {
        throw new Error(`waha_timeout: o WAHA não respondeu em ${teto}ms (${url})`);
      }
      throw e;
    }
  }

  /** server/version é diagnóstico, nunca uma licença inventada pelo cliente. */
  async getServerVersion(): Promise<WahaServerCapabilities> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/server/version`, {
      headers: { "X-Api-Key": this.apiKey },
    });
    if (!res.ok) throw new Error(`waha_version_${res.status}`);
    return describeWahaServer(await res.json().catch(() => null));
  }

  private async sessionAfter(name: string, operation: SessionOperation, status: number): Promise<WahaSessionSnapshot | null> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`, {
      headers: { "X-Api-Key": this.apiKey },
    });
    // O endpoint exato é a pós-condição de ausência; 404 de proxy/HTML não é.
    const body: unknown = await res.json().catch(() => null);
    if (res.status === 404 && knownSessionConflict(body, 404, operation, name)) return null;
    if (!res.ok) throw new WahaSessionError(operation, res.status);
    const parsed = sessionSnapshotSchema.safeParse(body);
    if (!parsed.success || parsed.data.name !== name) throw new WahaSessionError(operation, status);
    return parsed.data;
  }

  /** Leitura de identidade exata para sincronização local, incluindo ausência estruturada. */
  async getVerifiedSession(name: string): Promise<WahaSessionSnapshot | null> {
    return this.sessionAfter(name, "start", 502);
  }

  private async compatibleSession(session: WahaSessionSnapshot): Promise<boolean> {
    if (!session.config) return false;
    const engine = typeof session.engine === "string" ? session.engine : session.engine?.engine;
    const actualEngine = engine ?? (await this.getServerVersion()).engine;
    // O contrato de criação atual é NOWEB. Engine desconhecido não é licença:
    // a operação já foi tentada, mas não podemos confirmar uma sessão incompatível.
    if (actualEngine !== "NOWEB") return false;
    const ignore = session.config.ignore;
    if (ignore === undefined) return true; // sessão legada; convergência preserva webhooks
    if (!ignore || typeof ignore !== "object" || Array.isArray(ignore)) return false;
    return Object.entries(CHAVES_DO_FILTRO_FIXAS).every(([key, value]) =>
      !(key in ignore) || (ignore as Record<string, unknown>)[key] === value);
  }

  /** Porta granular para a futura reserva: created nunca significa ownership. */
  async createSession(name: string, opcoes: OpcoesDeAcervo = {}): Promise<{ created: boolean; session: WahaSessionSnapshot }> {
    // O acervo vai JUNTO com o filtro, mas SÓ quando a conexão pediu (opção
    // desligada por padrão — decisão do mantenedor na issue #999). Sem a opção,
    // o corpo é byte a byte o de sempre. Ver ACERVO_DO_HISTORICO.
    const config: Record<string, unknown> = { ignore: CONVERSAS_IGNORADAS };
    if (opcoes.guardarHistorico) config.noweb = { store: ACERVO_DO_HISTORICO };
    // #4916: só entra quando a conexão TEM proxy (próprio ou herdado do padrão
    // da empresa). Sem proxy, o corpo continua byte a byte o de sempre.
    // O destino é conferido AQUI, onde o proxy entra na sessão, e não só em
    // quem chama: o padrão da empresa e o `metadata` são graváveis por outros
    // caminhos além da rota.
    if (opcoes.proxy) {
      const recusa = await recusaDoDestinoDoProxy(opcoes.proxy);
      if (recusa) throw new ProxyRecusadoError(recusa);
      config.proxy = proxyParaConfigDoWaha(opcoes.proxy);
    }
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sessions`, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ name, start: false, config }),
    });
    if (!res.ok && !knownSessionConflict(await res.json().catch(() => null), res.status, "create", name)) {
      throw new WahaSessionError("create", res.status);
    }
    // 404 não é conflito de create, mesmo que use envelope reconhecido.
    if (!res.ok && res.status !== 422) throw new WahaSessionError("create", res.status);
    const session = await this.sessionAfter(name, "create", res.status);
    if (!session || !(await this.compatibleSession(session))) throw new WahaSessionError("create", res.status);
    return { created: res.ok, session };
  }

  /** Compatível com os callers: cria se necessário e inicia, confirmando GET. */
  async startSession(name: string, opcoes: OpcoesDeAcervo = {}): Promise<{ qr?: string; status: string }> {
    const creation = await this.createSession(name, opcoes);
    const ignore = creation.session.config?.ignore;
    const filtersCurrent = ignore && typeof ignore === "object" && Object.entries(CHAVES_DO_FILTRO_FIXAS)
      .every(([key, value]) => (ignore as Record<string, unknown>)[key] === value);
    // Sessão que JÁ existe: `POST /api/sessions` responde 422 e a config não é
    // aplicada nesse caminho. Então quem ligou a opção em um número já pareado
    // só consegue o acervo pela convergência (guardando daqui em diante: o
    // fullSync é da vinculação). Sem a opção, o critério é o de sempre
    // e o store fica como estava (ver OpcoesDeAcervo).
    const acervoFalta = !acervoEstaConferido(creation.session.config, opcoes.guardarHistorico);
    // #4916: proxy trocado (ou removido) só vale na sessão existente pela
    // convergência — `POST /api/sessions` não aplica config em sessão que já
    // existe. `undefined` continua não tocando em nada.
    const proxyFalta = opcoes.proxy !== undefined && !proxyConfereNaConfig(creation.session.config, opcoes.proxy);
    if (!creation.created && (!filtersCurrent || acervoFalta || proxyFalta)) await this.convergirConfigDaSessao(name, opcoes);
    return this.startExistingSession(name);
  }

  /** Não cria nem remove: a futura operação de reserva mantém seu próprio recibo. */
  async startExistingSession(name: string): Promise<WahaSessionSnapshot> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sessions/${encodeURIComponent(name)}/start`, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!res.ok && !(res.status === 422 && knownSessionConflict(await res.json().catch(() => null), res.status, "start", name))) {
      throw new WahaSessionError("start", res.status);
    }
    const session = await this.sessionAfter(name, "start", res.status);
    if (!session || !["STARTING", "SCAN_QR_CODE", "WORKING"].includes(session.status) || !(await this.compatibleSession(session))) {
      throw new WahaSessionError("start", res.status);
    }
    return session;
  }

  private async finishSession(name: string, operation: "stop" | "logout" | "delete"): Promise<void> {
    const path = `/api/sessions/${encodeURIComponent(name)}${operation === "delete" ? "" : `/${operation}`}`;
    const res = await this.fetchComTeto(`${this.baseUrl}${path}`, {
      method: operation === "delete" ? "DELETE" : "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      ...(operation === "delete" ? {} : { body: JSON.stringify({}) }),
    });
    if (!res.ok && !(res.status === 404 && knownSessionConflict(await res.json().catch(() => null), res.status, operation, name))) {
      throw new WahaSessionError(operation, res.status);
    }
    const session = await this.sessionAfter(name, operation, res.status);
    // Ausência confirmada satisfaz parar/deslogar também, sem recriar transporte.
    if (!session) return;
    if (operation === "stop" && session.status === "STOPPED") return;
    // Logout mantém config; quando ativo reinicia sem autenticação. WORKING ou
    // me preenchido não provam descarte de credenciais. STARTING sem me é a
    // retomada do transporte após logout, não promessa de canal conectado.
    // https://waha.devlike.pro/docs/how-to/sessions/#logout-session
    if (operation === "logout" && ["STOPPED", "STARTING", "SCAN_QR_CODE"].includes(session.status) && session.me === null) return;
    throw new WahaSessionError(operation, res.status);
  }

  /**
   * Reinicia a sessão SEM deslogar e SEM pedir QR (#5557).
   *
   * `POST /api/sessions/{name}/restart` é a operação que a issue mediu como a
   * que destrava a sessão que diz `WORKING` e está muda: as credenciais moram
   * no volume, então o transporte sobe de novo sem novo pareamento. É diferente
   * de `stopSession` (que a deixa parada) e de `logoutSession` (que descarta a
   * credencial e exige o celular).
   *
   * Mesmo contrato dos vizinhos: mesma base, mesmos headers, mesma pós-condição
   * verificada por GET. Não aceita parâmetro extra — o restart do WAHA não tem
   * corpo além do vazio.
   */
  async restartSession(name: string): Promise<WahaSessionSnapshot> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sessions/${encodeURIComponent(name)}/restart`, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!res.ok) throw new WahaSessionError("restart", res.status);
    const session = await this.sessionAfter(name, "restart", res.status);
    if (!session || !["STARTING", "WORKING", "SCAN_QR_CODE"].includes(session.status) || !(await this.compatibleSession(session))) {
      throw new WahaSessionError("restart", res.status);
    }
    return session;
  }

  async stopSession(name: string): Promise<void> {
    return this.finishSession(name, "stop");
  }

  async logoutSession(name: string): Promise<void> {
    return this.finishSession(name, "logout");
  }

  /**
   * Põe a config de uma sessão que já existe no estado que queremos.
   *
   * ─── LÊ ANTES DE ESCREVER, e isto não é preciosismo ────────────────────────
   *
   * A doc do WAHA é literal: o PUT "updates a session with a FULL new
   * configuration". Mandar `{config: {ignore}}` sozinho não acrescenta o filtro
   * — SUBSTITUI a config inteira, e leva junto o bloco `webhooks`. O resultado
   * seria uma sessão de pé, conectada, sem entregar mensagem nenhuma ao CRM:
   * a pior forma de falhar, porque nada fica vermelho.
   *
   * Por isso o GET vem primeiro e o `ignore` é ENXERTADO no que já existe. Se o
   * GET não responder, não há PUT: sem saber o que há lá, escrever é apostar o
   * canal inteiro numa economia de bytes.
   *
   * ─── E ele REINICIA a sessão ───────────────────────────────────────────────
   *
   * "If the session is not in a STOPPED status, it will be stopped and started
   * with the new configuration." Sem QR novo — as credenciais moram em disco —
   * mas é uma janela de segundos sem canal. Aceitável aqui porque este caminho
   * só roda dentro de `startSession`, que já é o momento em que a sessão está
   * sendo (re)iniciada de propósito.
   *
   * NÃO lança: é melhoria de custo, não condição de envio. Uma versão do WAHA
   * que não conheça a rota faria toda reconexão falhar por causa de uma
   * economia — trocar mensagem por byte é o negócio errado.
   */
  async convergirConfigDaSessao(name: string, opcoes: OpcoesDeAcervo = {}): Promise<boolean> {
    // Mesma conferência de `createSession`: este PUT é o outro lugar onde um
    // proxy entra na sessão. Recusado, nada é reescrito.
    if (opcoes.proxy) {
      const recusa = await recusaDoDestinoDoProxy(opcoes.proxy);
      if (recusa) {
        logger.warn("[waha] proxy recusado na conferência do destino; a config da sessão fica como está", { recusa });
        return false;
      }
    }
    const url = `${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`;
    try {
      const atual = await this.fetchComTeto(url, { headers: { "X-Api-Key": this.apiKey } });
      if (!atual.ok) {
        logger.warn("[waha] não li a config da sessão; não vou reescrevê-la", {
          status: atual.status,
        });
        return false;
      }
      const parsed = sessionSnapshotSchema.safeParse(await atual.json().catch(() => null));
      if (!parsed.success || parsed.data.name !== name) {
        logger.warn("[waha] a sessão respondeu sem identidade correta; não vou reescrevê-la", {});
        return false;
      }
      const sessao = parsed.data;
      if (!sessao.config) return false;

      // Checa só o ENGINE aqui, não `compatibleSession()` inteiro: aquele também
      // exige que o filtro JÁ esteja correto, e o trabalho deste método é
      // justamente corrigir um filtro que drift ou — o caso comum — entrou
      // como `{}` numa sessão legada. Recusar converger porque o filtro está
      // errado seria recusar o próprio propósito da função.
      const engine = typeof sessao.engine === "string" ? sessao.engine : sessao.engine?.engine;
      const actualEngine = engine ?? (await this.getServerVersion()).engine;
      if (actualEngine !== "NOWEB") {
        logger.warn("[waha] engine incompatível; não vou reescrever o filtro da sessão", {});
        return false;
      }

      // `groups` NÃO entra no que este método impõe: desde a funcionalidade de
      // grupos na inbox, quem decide `groups` é `definirRecebimentoDeGrupos`.
      // Preserva o valor atual (ou o default de criação, se a sessão nunca
      // teve a chave) em vez de reescrevê-lo às cegas.
      const ignoreAtual = (typeof sessao.config.ignore === "object" && sessao.config.ignore !== null
        ? sessao.config.ignore
        : {}) as Record<string, unknown>;
      const groupsAtual = typeof ignoreAtual.groups === "boolean" ? ignoreAtual.groups : CONVERSAS_IGNORADAS.groups;
      // Já está como queremos: não reiniciar a sessão à toa. Este caminho roda
      // em TODA reconexão, e um restart desnecessário por rodada seria pior que
      // o gasto que ele evita.
      // Comparação chave a chave, não `JSON.stringify`: `stringify` é sensível
      // à ORDEM das chaves, então o dia em que o WAHA devolver o mesmo objeto
      // com as chaves noutra sequência, esta guarda passa a dizer "mudou" e a
      // sessão reinicia a cada reconexão — sem que nada tenha mudado.
      const guardarHistorico = opcoes.guardarHistorico;
      const filtroConferido = Object.entries(CHAVES_DO_FILTRO_FIXAS).every(([k, v]) => ignoreAtual[k] === v);
      // O acervo entra na MESMA régua do filtro: sem isto, quem ligou a opção em
      // um número já pareado nunca teria o PUT (o filtro já estava certo), e
      // quem desligou levaria um restart para reafirmar o default da engine.
      // O proxy (#4916) segue a mesma régua: só PUT quando ele difere do que a
      // sessão tem — e `undefined` nunca é "difere", para a reconexão de quem
      // não usa proxy continuar sem restart.
      const proxyConferido = opcoes.proxy === undefined || (!opcoes.forcarProxy && proxyConfereNaConfig(sessao.config, opcoes.proxy));
      if (filtroConferido && acervoEstaConferido(sessao.config, guardarHistorico) && proxyConferido) return true;
      const config: Record<string, unknown> = { ...sessao.config, ignore: { ...CHAVES_DO_FILTRO_FIXAS, groups: groupsAtual } };
      aplicarAcervoNaConfig(config, guardarHistorico);
      if (opcoes.proxy !== undefined) aplicarProxyNaConfig(config, opcoes.proxy);

      const res = await this.fetchComTeto(url, {
        method: "PUT",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ name, config }),
      });
      if (!res.ok) {
        logger.warn("[waha] não consegui convergir a config da sessão", { status: res.status });
        return false;
      }
      return true;
    } catch (err) {
      // Rede fora aqui não é assunto de quem só quer iniciar a sessão — a
      // convergência é oportunista e a sessão sobe do mesmo jeito. Mas os
      // outros dois caminhos de falha deste mesmo bloco logam, e sem esta
      // linha a única falha INVISÍVEL seria justamente a que faz a economia
      // não acontecer: a config fica velha e ninguém fica sabendo.
      logger.warn("[waha] não consegui falar com o WAHA para convergir a config", {
        erro: err instanceof Error ? err.message : "unknown",
      });
      return false;
    }
  }

  /**
   * Grupos em que o número está. Medido no WAHA real (Task 0,
   * `.superpowers/sdd/2026-09-23-grupos-na-inbox/task-0-report.md`):
   * `GET /api/{session}/groups` devolve um OBJETO chaveado por id de grupo,
   * não um array — mas a tolerância a array também fica, para não quebrar
   * contra uma versão futura do WAHA que volte a ele.
   *
   * `group.id` é sempre string simples (nunca `{ _serialized }`), em dois
   * formatos: moderno (`<18 dígitos>@g.us`) e legado
   * (`<telefone>-<timestamp>@g.us`, 34/98 grupos reais medidos). Os dois
   * terminam em `@g.us`, e é essa a única checagem — não `18 dígitos`.
   */
  async listarGrupos(session: string): Promise<Array<{ chatId: string; subject: string | null }>> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/${encodeURIComponent(session)}/groups`, {
      headers: { "X-Api-Key": this.apiKey },
    });
    if (!res.ok) throw new Error(`waha_groups_${res.status}`);
    const bruto = (await res.json().catch(() => null)) as unknown;
    const lista = Array.isArray(bruto) ? bruto : bruto && typeof bruto === "object" ? Object.values(bruto) : [];
    const grupos: Array<{ chatId: string; subject: string | null }> = [];
    for (const item of lista) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const id = o.id;
      const chatId =
        typeof id === "string" ? id
        : id && typeof id === "object" && typeof (id as Record<string, unknown>)._serialized === "string"
          ? ((id as Record<string, unknown>)._serialized as string)
          : typeof o.JID === "string" ? (o.JID as string) : null;
      if (!chatId || !chatId.endsWith("@g.us")) continue;
      const subject = typeof o.subject === "string" ? o.subject : typeof o.name === "string" ? o.name : null;
      grupos.push({ chatId, subject });
    }
    return grupos;
  }

  /**
   * Quem está no grupo — a lista de quem a equipe pode mencionar (#5879).
   *
   * `GET /api/{session}/groups/{id}/participants/v2`. Medido no WAHA 2026.11.1
   * (NOWEB) num grupo real: um ARRAY de `{ id, pn, role }`, com `id` em
   * `<dígitos>@lid` e o telefone à parte em `pn` (`<dígitos>@c.us`). A rota v1
   * (`/participants`) devolve o mesmo com outros nomes (`phoneNumber` em
   * `@s.whatsapp.net`, `admin`), e o leitor aceita as duas formas para não
   * depender de qual delas o WAHA da instalação tem.
   *
   * O `jid` devolvido é o endereço que o envio passa em `mentions`: é o `id` do
   * participante como veio. Item fora do formato é descartado um a um.
   * LANÇA `waha_group_participants_<status>`, como os vizinhos.
   */
  async participantesDoGrupo(
    session: string,
    groupChatId: string,
  ): Promise<Array<{ jid: string; lid: string | null; phone: string | null }>> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(groupChatId)}/participants/v2`,
      { headers: { "X-Api-Key": this.apiKey, Accept: "application/json" } },
    );
    if (!res.ok) throw new Error(`waha_group_participants_${res.status}`);
    const bruto: unknown = await res.json().catch(() => null);
    return lerParticipantesDoGrupo(bruto);
  }

  /**
   * A exigência de aprovação de entrada do grupo (#6346).
   * `GET /api/{session}/groups/{id}/settings/security/membership-approval`.
   */
  async lerAprovacaoDeEntrada(session: string, groupChatId: string): Promise<boolean> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(groupChatId)}/settings/security/membership-approval`,
      { headers: { "X-Api-Key": this.apiKey, Accept: "application/json" } },
    );
    if (!res.ok) throw new Error(`waha_group_membership_approval_${res.status}`);
    const bruto = (await res.json().catch(() => null)) as unknown;
    if (!bruto || typeof bruto !== "object" || typeof (bruto as Record<string, unknown>).newMembersApprovalRequired !== "boolean") {
      throw new Error("waha_group_membership_approval_invalido");
    }
    return (bruto as { newMembersApprovalRequired: boolean }).newMembersApprovalRequired;
  }

  /**
   * Liga/desliga a exigência de aprovação de entrada e CONFIRMA relendo: `true`
   * só quando o GET seguinte devolve o valor pedido.
   */
  async definirAprovacaoDeEntrada(session: string, groupChatId: string, exigir: boolean): Promise<boolean> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(groupChatId)}/settings/security/membership-approval`,
      {
        method: "PUT",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ newMembersApprovalRequired: exigir }),
      },
    );
    if (!res.ok) throw new Error(`waha_group_membership_approval_set_${res.status}`);
    const depois = await this.lerAprovacaoDeEntrada(session, groupChatId);
    return depois === exigir;
  }

  /**
   * Pedidos de entrada pendentes no grupo (#6346).
   * `GET /api/{session}/groups/{id}/participants/join-requests`.
   * Lança `waha_group_join_requests_invalido` se o corpo 200 não for lista.
   */
  async pedidosDeEntrada(session: string, groupChatId: string): Promise<PedidoDeEntradaDoGrupo[]> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(groupChatId)}/participants/join-requests`,
      { headers: { "X-Api-Key": this.apiKey, Accept: "application/json" } },
    );
    if (!res.ok) throw new Error(`waha_group_join_requests_${res.status}`);
    const bruto: unknown = await res.json().catch(() => null);
    const pedidos = lerPedidosDeEntrada(bruto);
    if (pedidos === null) throw new Error("waha_group_join_requests_invalido");
    return pedidos;
  }

  private async decidirPedidosDeEntrada(
    session: string,
    groupChatId: string,
    requesterIds: string[],
    acao: "approve" | "reject",
  ): Promise<Array<{ requesterId: string; success: boolean }>> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(groupChatId)}/participants/join-requests/${acao}`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ participants: requesterIds.map((id) => ({ id })) }),
      },
    );
    if (!res.ok) throw new Error(`waha_group_join_requests_${acao}_${res.status}`);
    const bruto: unknown = await res.json().catch(() => null);
    if (!Array.isArray(bruto)) throw new Error("waha_group_join_requests_decisao_invalida");
    const resultado: Array<{ requesterId: string; success: boolean }> = [];
    for (const item of bruto) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      if (typeof o.requesterId !== "string") continue;
      resultado.push({ requesterId: o.requesterId, success: o.success === true });
    }
    return resultado;
  }

  /** Aprova pedidos de entrada pelo `requesterId` (o `@lid` que o WAHA lista). */
  async aprovarPedidosDeEntrada(
    session: string,
    groupChatId: string,
    requesterIds: string[],
  ): Promise<Array<{ requesterId: string; success: boolean }>> {
    return this.decidirPedidosDeEntrada(session, groupChatId, requesterIds, "approve");
  }

  /** Recusa pedidos de entrada pelo `requesterId`. Só chamado com decisão explícita. */
  async recusarPedidosDeEntrada(
    session: string,
    groupChatId: string,
    requesterIds: string[],
  ): Promise<Array<{ requesterId: string; success: boolean }>> {
    return this.decidirPedidosDeEntrada(session, groupChatId, requesterIds, "reject");
  }

  /**
   * Remove participantes do grupo (#6346).
   * `POST /api/{session}/groups/{id}/participants/remove`.
   */
  async removerParticipantesDoGrupo(session: string, groupChatId: string, participantIds: string[]): Promise<void> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(groupChatId)}/participants/remove`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ participants: participantIds.map((id) => ({ id })) }),
      },
    );
    if (!res.ok) throw new Error(`waha_group_participants_remove_${res.status}`);
  }

  /**
   * Lê o filtro de grupos da sessão. SÓ LEITURA — nunca escreve.
   *
   * Existe porque `GET /groups` vazio tem DUAS causas: o número não está em
   * grupo nenhum, ou a sessão está com `ignore.groups` ligado e o NOWEB não
   * popula o store de onde a lista sai (#5365). Sem esta leitura a tela não
   * tem como distinguir as duas e acaba culpando o número.
   *
   * `null` = não deu para ler (WAHA fora do ar, resposta sem identidade):
   * "não sei" NUNCA vira "o filtro está desligado", senão a tela voltaria a
   * afirmar ausência sem prova.
   */
  async lerFiltroDeGrupos(name: string): Promise<{ ignoreGroups: boolean; storeEnabled: boolean } | null> {
    const url = `${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`;
    try {
      const res = await this.fetchComTeto(url, { headers: { "X-Api-Key": this.apiKey } });
      if (!res.ok) return null;
      const parsed = sessionSnapshotSchema.safeParse(await res.json().catch(() => null));
      if (!parsed.success || parsed.data.name !== name) return null;
      const ignore = parsed.data.config?.ignore;
      const ignoreGroups =
        typeof ignore === "object" && ignore !== null && !Array.isArray(ignore)
          ? (ignore as Record<string, unknown>).groups === true
          : false;
      return { ignoreGroups, storeEnabled: storeDaSessao(parsed.data.config)?.enabled === true };
    } catch {
      return null;
    }
  }

  /**
   * Conversas do acervo, paginadas por offset. Medido no WAHA real (2026.7.2,
   * NOWEB): o id vem como `id` (string) OU `id._serialized`, e a lista traz
   * `@s.whatsapp.net`, `@lid`, `@g.us` e `status@broadcast`. Grupo e status
   * ficam de fora: o importador só lê conversa 1:1.
   */
  async listarConversas(
    session: string,
    opts: { limit: number; offset: number },
  ): Promise<Array<{ chatId: string; ultimaEm: number | null }>> {
    const { conversas } = await this.paginaDeConversas(session, opts);
    return conversas.map(({ chatId, ultimaEm }) => ({ chatId, ultimaEm }));
  }

  /**
   * A mesma página de `listarConversas`, com o que o paginador precisa para
   * não confundir "acabou" com "a página só tinha grupo": `lidas` é quantos
   * itens o canal devolveu ANTES do corte de grupo/status, e `posicao` é o
   * offset de cada conversa 1:1 na lista do canal (o cursor da importação).
   *
   * `sortBy=id&sortOrder=asc`: a ordem padrão é pela última mensagem, e uma
   * mensagem nova move a conversa para o topo — o cursor por posição pularia
   * uma conversa inteira. Por id, conversa nova só desloca as seguintes (uma
   * repetida, que a deduplicação recusa), nunca some uma. NÃO medido no
   * servidor real: um canal que ignore os parâmetros volta à ordem padrão.
   *
   * Resposta 200 que não é lista lança `waha_chats_invalido`: virar lista vazia
   * faria o paginador concluir a importação no meio.
   */
  async paginaDeConversas(
    session: string,
    opts: { limit: number; offset: number },
  ): Promise<{ conversas: Array<{ chatId: string; ultimaEm: number | null; posicao: number }>; lidas: number }> {
    const qs = new URLSearchParams({
      limit: String(opts.limit),
      offset: String(opts.offset),
      sortBy: "id",
      sortOrder: "asc",
    });
    const res = await this.fetchComTeto(`${this.baseUrl}/api/${encodeURIComponent(session)}/chats?${qs}`, {
      headers: { "X-Api-Key": this.apiKey },
    });
    if (!res.ok) throw new Error(`waha_chats_${res.status}`);
    const bruto = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(bruto)) throw new Error("waha_chats_invalido");
    const conversas: Array<{ chatId: string; ultimaEm: number | null; posicao: number }> = [];
    bruto.forEach((item, i) => {
      if (!item || typeof item !== "object") return;
      const o = item as Record<string, unknown>;
      const id = o.id;
      const chatId =
        typeof id === "string" ? id
        : id && typeof id === "object" && typeof (id as Record<string, unknown>)._serialized === "string"
          ? ((id as Record<string, unknown>)._serialized as string)
          : null;
      if (!chatId || chatId.endsWith("@g.us") || chatId === "status@broadcast") return;
      const ultima = o.conversationTimestamp ?? (o.lastMessage as Record<string, unknown> | null | undefined)?.timestamp;
      conversas.push({ chatId, ultimaEm: typeof ultima === "number" ? ultima : null, posicao: opts.offset + i });
    });
    return { conversas, lidas: bruto.length };
  }

  /**
   * As etiquetas do WhatsApp Business da sessão (#5296, saída 3).
   *
   * Endpoint medido na doc do provedor (disponível em todos os engines, NOWEB
   * inclusive): `GET /api/{sessão}/labels`. A resposta traz, no MESMO lugar,
   * as listas embutidas do aplicativo — quem separa etiqueta de negócio de
   * "Não lidas"/"Grupos" é `etiquetasImportaveis` (`lib/contacts`), não este
   * cliente. Aqui só se traduz o envelope e se recusa o que não é lista:
   * resposta 200 que não é array lança, porque virar lista vazia faria a rota
   * dizer "não há etiqueta" quando houve falha de formato.
   */
  async listarEtiquetasDoWhatsapp(session: string): Promise<EtiquetaDoWhatsappDoCanal[]> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/${encodeURIComponent(session)}/labels`, {
      headers: { "X-Api-Key": this.apiKey },
    });
    if (!res.ok) throw new Error(`waha_labels_${res.status}`);
    const bruto = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(bruto)) throw new Error("waha_labels_invalido");
    const etiquetas: EtiquetaDoWhatsappDoCanal[] = [];
    for (const item of bruto) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const id = typeof o.id === "string" ? o.id : typeof o.id === "number" ? String(o.id) : null;
      const nome = typeof o.name === "string" ? o.name : null;
      if (id === null || nome === null) continue;
      etiquetas.push({
        id,
        nome,
        tipo: typeof o.type === "number" ? o.type : null,
        ativa: typeof o.isActive === "boolean" ? o.isActive : null,
      });
    }
    return etiquetas;
  }

  /**
   * Os JIDs das conversas de uma etiqueta (`GET /api/{sessão}/labels/{id}/chats`).
   *
   * O formato do item depende do engine, como no endpoint de chats: o id vem
   * como string OU como `{ _serialized }`. Grupo e status são cortados aqui
   * porque não são conversa 1:1 em NENHUM consumidor deste cliente; `@lid`
   * passa, e quem decide que ele não tem telefone é o plano da importação.
   */
  async conversasDaEtiqueta(session: string, labelId: string): Promise<string[]> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/labels/${encodeURIComponent(labelId)}/chats`,
      { headers: { "X-Api-Key": this.apiKey } },
    );
    if (!res.ok) throw new Error(`waha_etiqueta_${res.status}`);
    const bruto = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(bruto)) throw new Error("waha_etiqueta_invalida");
    const conversas: string[] = [];
    for (const item of bruto) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const id = o.id;
      const chatId =
        typeof id === "string" ? id
        : id && typeof id === "object" && typeof (id as Record<string, unknown>)._serialized === "string"
          ? ((id as Record<string, unknown>)._serialized as string)
          : null;
      if (!chatId || chatId.endsWith("@g.us") || chatId === "status@broadcast") continue;
      conversas.push(chatId);
    }
    return conversas;
  }

  /**
   * Mensagens de uma conversa, SEM mídia, do mais antigo para o mais novo.
   * Medido no 2026.7.2: o servidor ordena por `sortBy`/`sortOrder` e já filtra
   * por `filter.timestamp.gte` (epoch em segundos); o filtro local fica por
   * defesa. Item que o schema recusa é descartado sem derrubar a lista.
   */
  async listarMensagens(
    session: string,
    chatId: string,
    opts: { limit: number; offset: number; desde: number },
  ): Promise<WahaPayload[]> {
    return (await this.paginaDeMensagens(session, chatId, opts)).mensagens;
  }

  /**
   * A mesma página de `listarMensagens`, com `lidas` = quantos itens o canal
   * devolveu ANTES do schema e do filtro local. O paginador avança o offset por
   * `lidas` e só dá a conversa por terminada com `lidas === 0`: avançar pelo
   * limite pedido pularia mensagens quando o canal devolve menos que o pedido,
   * e medir o fim pelo que sobrou do schema terminaria a conversa numa página
   * inteira recusada.
   */
  async paginaDeMensagens(
    session: string,
    chatId: string,
    opts: { limit: number; offset: number; desde: number },
  ): Promise<{ mensagens: WahaPayload[]; lidas: number }> {
    const qs = new URLSearchParams({
      limit: String(opts.limit),
      offset: String(opts.offset),
      downloadMedia: "false",
      sortBy: "timestamp",
      sortOrder: "asc",
      "filter.timestamp.gte": String(opts.desde),
    });
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages?${qs}`,
      { headers: { "X-Api-Key": this.apiKey } },
    );
    if (!res.ok) throw new Error(`waha_messages_${res.status}`);
    const bruto = (await res.json().catch(() => null)) as unknown;
    // 200 que não é lista NÃO é conversa vazia: o paginador a daria por terminada.
    if (!Array.isArray(bruto)) throw new Error("waha_messages_invalido");
    const mensagens: WahaPayload[] = [];
    for (const item of bruto) {
      const p = wahaPayloadSchema.safeParse(item);
      if (!p.success) continue;
      if (typeof p.data.timestamp !== "number" || p.data.timestamp < opts.desde) continue;
      mensagens.push(p.data);
    }
    return { mensagens, lidas: bruto.length };
  }

  /**
   * Pede a mídia de UMA mensagem. `erro: true` quando o WhatsApp não guarda
   * mais o arquivo (`media.error` na resposta); `url: null` sem `erro` quando
   * a mensagem simplesmente não traz URL. `opts.tetoMs` troca o teto do
   * cliente: o importador passa o que cabe no prazo da rodada.
   *
   * O teto do `AbortSignal` vale também para a LEITURA do corpo: estourar ali é
   * `waha_timeout`, não "sem URL". Engolir esse estouro (o `.catch(() => null)`
   * de antes) fazia o importador tratar a mídia como "não veio agora" e pedi-la
   * de novo a cada página refeita, sem nunca contar tentativa.
   */
  async baixarMidiaDaMensagem(
    session: string,
    chatId: string,
    messageId: string,
    opts: { tetoMs?: number } = {},
  ): Promise<{ url: string | null; erro: boolean }> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}?downloadMedia=true`,
      { headers: { "X-Api-Key": this.apiKey } },
      opts.tetoMs,
    );
    if (!res.ok) throw new Error(`waha_media_${res.status}`);
    let texto: string;
    try {
      texto = await res.text();
    } catch (e) {
      const nome = e instanceof Error ? e.name : "";
      if (nome === "TimeoutError" || nome === "AbortError") {
        throw new Error(`waha_timeout: o WAHA não terminou de responder em ${opts.tetoMs ?? this.tetoMs}ms (mídia)`);
      }
      throw e;
    }
    let bruto: Record<string, unknown> | null = null;
    try {
      bruto = JSON.parse(texto) as Record<string, unknown> | null;
    } catch {
      bruto = null;
    }
    const media = bruto && typeof bruto.media === "object" ? (bruto.media as Record<string, unknown> | null) : null;
    if (!media) return { url: null, erro: false };
    if (media.error) return { url: null, erro: true };
    return { url: typeof media.url === "string" && media.url ? media.url : null, erro: false };
  }

  /**
   * Liga ou desliga o recebimento de grupos NESTA sessão. Só devolve `true` quando o GET
   * seguinte confirma a troca: o WAHA já respondeu 200 para operação que não aconteceu
   * (medido na issue melgarafael/DeskcommCRM#1428).
   *
   * ─── Por que não chama `startExistingSession` ──────────────────────────────
   *
   * A Task 0 mediu o WAHA real (2026.7.2, NOWEB): o `PUT` já muda o status para
   * `STARTING` sozinho, como efeito colateral, e a sessão volta a `WORKING` por
   * conta própria em poucos segundos (≤5s, 6/6 polls) — sem pedido de restart
   * manual. Chamar `startExistingSession` aqui seria um segundo restart em cima
   * do que o próprio WAHA já dispara.
   *
   * O que este método faz em vez disso: espera, com teto, a sessão sair de
   * `STARTING`, e só então confirma `ignore.groups`. Devolver `true` com a
   * sessão ainda reiniciando seria aceitável SE o valor já estivesse
   * confirmado — mas medir enquanto ainda está `STARTING` arriscaria ler um
   * `config` transitório, então a espera vem antes da leitura que decide.
   */
  async definirRecebimentoDeGrupos(name: string, receber: boolean): Promise<boolean> {
    const url = `${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`;
    const ler = async () => {
      const r = await this.fetchComTeto(url, { headers: { "X-Api-Key": this.apiKey } });
      if (!r.ok) return null;
      const p = sessionSnapshotSchema.safeParse(await r.json().catch(() => null));
      return p.success && p.data.name === name ? p.data : null;
    };
    const atual = await ler();
    if (!atual?.config) return false;
    // IDEMPOTENTE: já está como pedido → confirma sem PUT. O PUT reinicia a
    // sessão (vai a STARTING), e este método é chamado em TODO "ligar grupo" e
    // em toda (re)conexão do número — escrever sem mudança seria um reinício
    // de sessão por clique.
    const ignoreAtual = typeof atual.config.ignore === "object" && atual.config.ignore
      ? (atual.config.ignore as Record<string, unknown>)
      : null;
    if (ignoreAtual && ignoreAtual.groups === !receber) return true;
    const ignore = {
      ...((typeof atual.config.ignore === "object" && atual.config.ignore) || {}),
      ...CHAVES_DO_FILTRO_FIXAS,
      groups: !receber,
    };
    const put = await this.fetchComTeto(url, {
      method: "PUT",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ name, config: { ...atual.config, ignore } }),
    });
    if (!put.ok) return false;
    // Teto de ~10s no total, em passos de 2s: bounded, e curto o bastante para
    // não prender a rota que chama isto. Só espera quando a sessão realmente
    // está reiniciando (STARTING); no caso comum (fica WORKING o tempo todo,
    // como a Task 0 mediu em produção) o laço nem entra.
    const TETO_DE_ESPERA_MS = 10_000;
    const PASSO_MS = 2_000;
    const inicio = Date.now();
    let depois = await ler();
    while (depois?.status === "STARTING" && Date.now() - inicio < TETO_DE_ESPERA_MS) {
      await new Promise((r) => setTimeout(r, PASSO_MS));
      depois = await ler();
    }
    const g = depois?.config && typeof depois.config.ignore === "object" && depois.config.ignore
      ? (depois.config.ignore as Record<string, unknown>).groups
      : undefined;
    return g === !receber;
  }

  /** Remoção só converge depois de GET da identidade exata confirmar ausência. */
  async deleteSession(name: string): Promise<void> {
    return this.finishSession(name, "delete");
  }

  /**
   * `GET /api/sessions/{name}` — o QR (quando há) e o RETRATO do aparelho.
   *
   * `me` sai cru (`unknown`) porque é nele que vêm `reachoutTimelock` e
   * `messageCapping`, os dois sinais de restrição a contatos novos (#5891).
   * Quem os interpreta é `lerRestricaoDoNumero` (`./restricao-do-numero.ts`) —
   * uma regra só, compartilhada com o `session.status` do webhook, que entrega
   * os mesmos campos em `payload.data`.
   */
  async getSessionQr(name: string): Promise<{ qr?: string; status: string; me?: unknown }> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sessions/${encodeURIComponent(name)}`, {
      headers: { "X-Api-Key": this.apiKey },
    });
    if (!res.ok) throw new Error(`waha_${res.status}`);
    return (await res.json()) as { qr?: string; status: string; me?: unknown };
  }

  /**
   * URL da foto de perfil do contato, ou null.
   *
   * NÃO lança quando falha: contato sem foto, com privacidade fechada ou
   * simplesmente desconhecido é o caso COMUM, não erro. Quem chama é um cron de
   * varredura — transformar isso em exceção encheria o log de ruído sobre o
   * estado normal da maioria dos contatos.
   *
   * A URL vem assinada pelo CDN do WhatsApp e expira (~9 dias, medido em
   * instalação real). Quem chama baixa e persiste; guardar a URL faz a foto
   * sumir sozinha depois.
   */
  async getProfilePictureUrl(session: string, chatId: string): Promise<string | null> {
    try {
      const res = await this.fetchComTeto(
        `${this.baseUrl}/api/contacts/profile-picture` +
          `?session=${encodeURIComponent(session)}&contactId=${encodeURIComponent(chatId)}`,
        { headers: { "X-Api-Key": this.apiKey } },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { profilePictureURL?: string | null };
      return body.profilePictureURL ?? null;
    } catch {
      return null;
    }
  }

  /**
   * O nome salvo na agenda do aparelho, e o apelido do perfil.
   *
   * `name` é o que a pessoa GRAVOU no celular. `pushname` é o que o contato
   * escolheu no próprio perfil — o mesmo campo que o webhook já entrega, e que
   * falta justamente quando a lista mostra só o telefone. `null` quando o
   * canal não responde: ausência de agenda não é erro, e quem chama carimba
   * a tentativa para a fila girar.
   *
   * NOWEB só responde isto com o store da sessão ligado. Sem store a chamada
   * volta erro e este método devolve null — o mesmo contrato de
   * `resolvePhoneForLid`.
   */
  async getContact(
    session: string,
    contactId: string,
    tetoMs = 2_500,
  ): Promise<{ name: string | null; pushname: string | null; shortName: string | null } | null> {
    try {
      const url = new URL(`${this.baseUrl}/api/contacts`);
      url.searchParams.set("session", session);
      url.searchParams.set("contactId", contactId);
      const res = await this.fetchComTeto(url, { headers: { "X-Api-Key": this.apiKey } }, tetoMs);
      if (!res.ok) return null;
      const body = (await res.json()) as {
        name?: unknown;
        pushname?: unknown;
        shortName?: unknown;
      };
      const texto = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);
      return { name: texto(body.name), pushname: texto(body.pushname), shortName: texto(body.shortName) };
    } catch {
      return null;
    }
  }

  /**
   * O telefone por trás de um id opaco (`<lid>@lid`), quando o canal souber.
   *
   * ─── Por que isto não é sempre possível ─────────────────────────────────
   *
   * O WhatsApp passou a identificar quem escreve por um id opaco em vez do
   * número. O canal mantém uma tabela de tradução, mas ela só existe com o
   * STORE habilitado na sessão (`noweb.store.enabled`) — sem isso, todo pedido
   * volta 400 dizendo exatamente isso, medido numa instalação real.
   *
   * E mesmo com o store ligado a tabela é POVOADA POR ATIVIDADE: ela nasce
   * vazia e enche conforme as conversas acontecem. `null` aqui significa "ainda
   * não sei", não "não existe" — quem chama precisa poder tentar de novo depois
   * sem tratar isto como erro.
   *
   * `falhaLanca`: quem decide algo de segurança pela resposta (a trava de
   * apagamento a pedido da importação do histórico) precisa separar "não sei"
   * de "não consegui perguntar". Com ele, falha de transporte e 5xx lançam;
   * 4xx e `pn` vazio seguem `null`.
   */
  async resolvePhoneForLid(
    session: string,
    lid: string,
    opts: { falhaLanca?: boolean } = {},
  ): Promise<string | null> {
    try {
      const res = await this.fetchComTeto(
        `${this.baseUrl}/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`,
        { headers: { "X-Api-Key": this.apiKey } },
      );
      if (res.status >= 500 && opts.falhaLanca) throw new Error(`waha_lid_${res.status}`);
      if (!res.ok) return null;
      const body = (await res.json()) as { pn?: string | null };
      // `595981402525@c.us` → `+595981402525`. O sufixo é endereçamento do
      // canal, não parte do número, e guardá-lo faria a tela mostrar lixo.
      const pn = body.pn;
      if (!pn) return null;
      const digitos = String(pn).split("@")[0]?.replace(/\D/g, "") ?? "";
      return digitos.length >= 8 ? `+${digitos}` : null;
    } catch (err) {
      if (opts.falhaLanca) throw err;
      return null;
    }
  }

  /**
   * `replyTo` = citar uma mensagem, como o "responder em cima" do WhatsApp.
   *
   * ─── O defeito que isto conserta ──────────────────────────────────────────
   *
   * A citação já existia de ponta a ponta MENOS aqui: a tela deixava escolher a
   * mensagem, o handler resolvia o `external_id` da citada e gravava
   * `reply_to_message_id`, e a bolha aparecia pendurada — no CRM. No WhatsApp do
   * cliente chegava mensagem solta. Ou seja, a tela prometia uma coisa e o
   * aparelho do outro lado mostrava outra, sem nada ficar vermelho.
   *
   * ─── O formato do id, que é onde isto falha em silêncio ───────────────────
   *
   * O `reply_to` do WAHA quer o id COMPLETO (`{fromMe}_{chatId}_{bareId}`), não
   * o cru. E o WAHA é assimétrico: a resposta de envio devolve o cru (`3EB0…`) e
   * o webhook entrega o completo — ver `bareWaMessageId`.
   *
   * Medido numa instalação real: as 1.734 mensagens de ENTRADA têm o id
   * completo, que é o formato certo. E citar o que o cliente disse é o caso que
   * importa — quem responde "em cima" está respondendo a ele.
   *
   * Por isso o id vai como está, sem reconstrução AQUI. Quem completa o bare é
   * o adapter (`idCompletoDaMensagem`, `lib/channels/adapters/waha.ts`), pela
   * mesma regra de editar e apagar: o que fica gravado bare é só o que é nosso
   * (`fromMe`) — o envio e, desde o #1855, o eco do celular.
   */
  async sendMessage(
    session: string,
    chatId: string,
    text: string,
    replyTo?: string | null,
    mentions?: readonly string[] | null,
    /** Id gerado por nós ANTES do envio (`id` do WAHA, "Pre-generated message id"). */
    id?: string | null,
  ): Promise<unknown> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sendText`, {
      method: "POST",
      headers: {
        "X-Api-Key": this.apiKey,
        "Content-Type": "application/json",
      },
      // Só entra quando existe: mandar `reply_to: null` é pedir para citar
      // "nada", e a API não tem por que ser gentil com isso. A mesma régua vale
      // para `mentions` (#5879): lista vazia não vai, e o corpo de quem não
      // menciona ninguém continua byte a byte o de antes.
      body: JSON.stringify({
        session,
        chatId,
        text,
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(mentions?.length ? { mentions: [...mentions] } : {}),
        ...(id ? { id } : {}),
      }),
    });
    // `recusaDoEnvio` lê o CORPO: é lá que o código do WhatsApp (463/475) vem.
    if (!res.ok) throw await recusaDoEnvio(res);
    return res.json();
  }

  /**
   * O visto azul: marca como lida a conversa (`Send Seen` da API do WAHA).
   *
   * `POST /api/sendSeen` — a sessão vai no CORPO, como em `sendText`, e não no
   * caminho, como a família de presença (`/api/{session}/presence`). Sem
   * `messageIds`, o pedido é "li esta conversa": o WAHA marca as não lidas dos
   * últimos 7 dias (até 30 numa conversa individual, 100 num grupo), que é o
   * que "respondi, então li" quer dizer — e sem precisar navegar pelos ids que
   * só o webhook conhece.
   *
   * LANÇA `waha_<status>`, como os vizinhos, e a decisão de falhar macio é de
   * QUEM CHAMA: `marcarConversaComoLida` (`./send`) engole e loga, e o põe
   * DEPOIS do envio para a resposta nunca esperar por enfeite de conversa.
   *
   * ⚠️ O "li esta conversa" NÃO vale no NOWEB sem store (#5015): sem ids, o
   * controller do WAHA vai por `readChatMessages`, que lê o store local, e com
   * "Guardar histórico" desligado (o padrão desde o #999) responde 400. Por isso
   * `messageIds`: com eles o pedido vai por `session.sendSeen` →
   * `sock.readMessages(keys)`, que não usa o store. O formato é o serializado que
   * o webhook entrega (`false_<chat>_<id>`) — o `remoteJid` sai do próprio id, e
   * a mensagem que chegou por `@lid` é lida no `@lid` dela. Ids `fromMe` o WAHA
   * ignora. Sem ids (ou lista vazia), o corpo é o de antes.
   */
  async sendSeen(session: string, chatId: string, messageIds?: readonly string[]): Promise<void> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sendSeen`, {
      method: "POST",
      headers: {
        "X-Api-Key": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session,
        chatId,
        ...(messageIds && messageIds.length > 0 ? { messageIds } : {}),
      }),
    });
    if (!res.ok) throw new Error(`waha_${res.status}`);
  }

  /**
   * Recusa uma chamada de voz recebida (`POST /api/{session}/calls/reject`).
   *
   * `from` e `id` vêm do payload do evento `call.received`, sem tradução. Quem
   * chama decide o que fazer com a falha: a ligação já está tocando, e o pior
   * resultado de errar é ela tocar como tocava antes.
   */
  async rejectCall(session: string, from: string, callId: string): Promise<void> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/calls/reject`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ from, id: callId }),
      },
    );
    if (!res.ok) throw new Error(`waha_${res.status}`);
  }

  /** O id completo identifica a mensagem no WAHA; o id curto do sendText não basta. */
  async editMessage(session: string, chatId: string, messageId: string, text: string): Promise<void> {
    const path = `/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`;
    const res = await this.fetchComTeto(`${this.baseUrl}${path}`, {
      method: "PUT",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new Error(`waha_${res.status}`);
  }

  /** A API WAHA recebe o id completo, sem chatId separado. */
  async sendReaction(session: string, messageId: string, reaction: string): Promise<void> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/reaction`, {
      method: "PUT",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ session, messageId, reaction }),
    });
    if (!res.ok) throw new Error(`waha_${res.status}`);
  }

  /** Sem `forMe`: para mensagem enviada, WAHA revoga para todos. */
  async deleteMessage(session: string, chatId: string, messageId: string): Promise<void> {
    const path = `/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`;
    const res = await this.fetchComTeto(`${this.baseUrl}${path}`, {
      method: "DELETE",
      headers: { "X-Api-Key": this.apiKey },
    });
    if (!res.ok) throw new Error(`waha_${res.status}`);
  }

  /**
   * O "digitando…" (e o "gravando…") no aparelho do cliente.
   *
   * ─── O contrato, e por que ele é diferente do resto deste arquivo ─────────
   *
   * A sessão vai no CAMINHO (`/api/{session}/presence`), não no corpo — ao
   * contrário de `sendText`/`sendMedia`, que a levam no corpo. Não é escolha
   * nossa: é como a doc do WAHA especifica a família de presença (a mesma que
   * expõe `GET /api/{session}/presence/{chatId}`). Uniformizar "para ficar
   * consistente" daria 404 em silêncio, e como quem chama falha macio, o
   * sintoma seria um "digitando…" que nunca acende e nenhum erro em lugar
   * nenhum.
   *
   * Valores aceitos: `online` e `offline` (sem `chatId`), `typing`, `recording`
   * e `paused` (com `chatId`). Aqui só os que precisam de chat entram no tipo —
   * `online`/`offline` mudariam a assinatura (o `chatId` sai) e ninguém os usa.
   *
   * ─── LANÇA, e isso é de propósito ────────────────────────────────────────
   *
   * A decisão de falhar macio é de QUEM CHAMA, não daqui: este cliente reporta
   * o que aconteceu (mesmo `waha_<status>` dos demais métodos) e o chamador —
   * `esperarComoHumano` — engole e loga. Engolir aqui esconderia de todo
   * chamador futuro que a chamada nem sequer é suportada pelo engine.
   *
   * ⚠️ Nem todo engine implementa presença de fato. No NOWEB (o default deste
   * produto) há relato de a chamada ser aceita e não surtir efeito visível. É
   * mais um motivo para o atraso de tempo — e não o indicador — ser a parte do
   * recurso que carrega o valor: o "digitando…" é bônus quando o engine
   * coopera, nunca a condição do conserto.
   */
  async setPresence(
    session: string,
    chatId: string,
    presence: "typing" | "recording" | "paused",
  ): Promise<void> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/presence`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ chatId, presence }),
      },
    );
    if (!res.ok) throw new Error(`waha_${res.status}`);
  }

  /**
   * Confere se o número existe no WhatsApp e devolve o chatId canônico.
   * Obrigatório antes de vcard em BR — o nono dígito do CRM nem sempre bate com o wa_id.
   */
  async checkContactExists(
    session: string,
    phoneDigits: string,
  ): Promise<{ numberExists: boolean; chatId?: string | null; pn?: string | null }> {
    const url = new URL(`${this.baseUrl}/api/contacts/check-exists`);
    url.searchParams.set("session", session);
    url.searchParams.set("phone", phoneDigits.replace(/\D/g, ""));
    const res = await this.fetchComTeto(url, {
      headers: { "X-Api-Key": this.apiKey, Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`waha_${res.status}`);
    }
    return res.json() as Promise<{ numberExists: boolean; chatId?: string | null; pn?: string | null }>;
  }

  /**
   * Uma página da AGENDA do aparelho pareado (`GET /api/contacts/all`) — issue #2736.
   *
   * ─── O que este endpoint devolve, e por que ele é o caminho certo ──────────
   *
   * É a lista de contatos que o PRÓPRIO aparelho conhece: `id` (`<número>@c.us`),
   * `name` (o nome salvo na AGENDA), `pushname` (o nome de perfil do WhatsApp)
   * e os marcadores `isMyContact` (está salvo na agenda do aparelho),
   * `isWAContact` (o número tem WhatsApp) e `isMe` (é o próprio operador).
   * Ou seja: o filtro "quem está salvo no celular" já vem pronto de lá — o CRM
   * não precisa adivinhar nada.
   *
   * ─── Paginação, e a ordenação que ela exige ────────────────────────────────
   *
   * `limit`/`offset` chegam na doc do WAHA como a saída para timeout em lista
   * grande. Sem uma ordenação FIXA, porém, o offset é uma aposta: a lista pode
   * voltar numa ordem que não é estável entre chamadas, e o salto pula ou
   * repete contato sem erro nenhum. Por isso `sortBy=id&sortOrder=asc` vão
   * junto em TODA chamada — é o que torna "página seguinte" uma pergunta com
   * resposta.
   *
   * ─── O caso NOWEB sem store: `[]` ou 400, e o 400 NÃO é instabilidade ─────
   *
   * No NOWEB (o engine padrão do kit) este endpoint só enxerga o que o store
   * da sessão guardou (`noweb.store.enabled` — a opção "Guardar histórico" da
   * conexão). Sem ele a resposta é `[]`: lista vazia é um desfecho legítimo e
   * quem chama decide o que comunicar.
   *
   * Dependendo da versão do transporte, porém, o store desligado vira
   * **400** — e aí ele NÃO significa instabilidade, significa "este endpoint
   * não existe nesta sessão" (a doc do WAHA é explícita: os endpoints de
   * contatos não funcionam por padrão no NOWEB). O status sai daqui cru
   * (`waha_contacts_all_400`) e quem classifica é
   * `lib/channels/agenda-do-aparelho-falha.ts`: tratá-lo aqui como queda do
   * número foi o defeito do #4102 — a tela mandava conferir uma conexão que
   * estava boa, e a pessoa ficava travada sem saber que faltava ligar uma
   * opção. O corpo da resposta continua não atravessando.
   */
  async listarAgendaDoAparelho(
    session: string,
    pagina: { limit: number; offset: number },
  ): Promise<ContatoDoAparelho[]> {
    const url = new URL(`${this.baseUrl}/api/contacts/all`);
    url.searchParams.set("session", session);
    url.searchParams.set("limit", String(pagina.limit));
    url.searchParams.set("offset", String(pagina.offset));
    url.searchParams.set("sortBy", "id");
    url.searchParams.set("sortOrder", "asc");
    const res = await this.fetchComTeto(url, {
      headers: { "X-Api-Key": this.apiKey, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`waha_contacts_all_${res.status}`);
    const bruto: unknown = await res.json().catch(() => null);
    if (!Array.isArray(bruto)) return [];
    const contatos: ContatoDoAparelho[] = [];
    for (const item of bruto) {
      const parsed = contatoDoAparelhoSchema.safeParse(item);
      if (!parsed.success) continue;
      const c = parsed.data;
      contatos.push({
        id: c.id,
        name: c.name?.trim() || null,
        // O doc do WAHA escreve `pushname` minúsculo; builds antigos devolvem
        // `pushName`. As duas casas no schema custam um campo e evitam perder
        // o nome inteiro por diferença de caixa.
        pushname: (c.pushname ?? c.pushName)?.trim() || null,
        isMyContact: c.isMyContact ?? null,
        isWAContact: c.isWAContact ?? null,
        isMe: c.isMe ?? null,
      });
    }
    return contatos;
  }

  /**
   * Uma mensagem pelo id, ou `null` quando o canal não a tem.
   *
   * No NOWEB a leitura vem do acervo local: com "Guardar histórico" desligado o
   * WAHA responde 400, e isso LANÇA — "não sei" não é "não existe".
   */
  async mensagemPorId(session: string, chatId: string, id: string): Promise<unknown | null> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(id)}?downloadMedia=false`,
      { headers: { "X-Api-Key": this.apiKey } },
      5_000,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`waha_${res.status}`);
    return res.json().catch(() => null);
  }

  async sendContactVcard(
    session: string,
    chatId: string,
    contacts: Array<{
      fullName: string;
      phoneNumber: string;
      whatsappId: string;
      vcard: string;
    }>,
    id?: string | null,
  ): Promise<unknown> {
    const res = await this.fetchComTeto(`${this.baseUrl}/api/sendContactVcard`, {
      method: "POST",
      headers: {
        "X-Api-Key": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session, chatId, contacts, ...(id ? { id } : {}) }),
    });
    if (!res.ok) {
      throw await recusaDoEnvio(res);
    }
    return res.json();
  }

  async sendMedia(
    session: string,
    chatId: string,
    plan: { endpoint: string; payload: Record<string, unknown> },
  ): Promise<unknown> {
    // Teto MAIOR aqui: `media-send.ts` manda `convert: true` em vídeo e áudio, e
    // o WAHA roda ffmpeg e baixa a URL do Storage antes de responder. Com o teto
    // de texto, o envio de áudio legítimo seria cortado — o conserto do timeout
    // viraria um defeito novo, e mais silencioso que o original.
    const res = await this.fetchComTeto(`${this.baseUrl}/api/${plan.endpoint}`, {
      method: "POST",
      headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ session, chatId, ...plan.payload }),
    }, TETO_DE_MIDIA_MS);
    if (!res.ok) {
      throw await recusaDoEnvio(res);
    }
    return res.json();
  }

  /**
   * Publica uma imagem no STATUS do número (#3397): `POST /api/{session}/status/image`.
   *
   * O corpo não tem destinatário — Status não se endereça, se PUBLICA. O que
   * escolhe quem vê é `contacts`: uma lista de JIDs, ou vazia/ausente para o
   * número inteiro. Numa sessão NOWEB a lista não consulta nada; é o número
   * inteiro que busca os contatos no acervo do histórico (`noweb.store`), e sem
   * ele o provedor responde 400. Por isso quem chama decide o público ANTES, e
   * a ferramenta explica o que falta em vez de ligar o acervo por conta própria
   * (decisão da #999).
   *
   * Teto de MÍDIA, como `sendMedia`: o provedor grava o arquivo antes de
   * responder, e o teto de texto cortaria uma publicação legítima.
   */
  async sendStatusImage(
    session: string,
    imagem: { mimetype: string; data: string; caption?: string; contacts?: string[] },
  ): Promise<unknown> {
    const res = await this.fetchComTeto(
      `${this.baseUrl}/api/${encodeURIComponent(session)}/status/image`,
      {
        method: "POST",
        headers: { "X-Api-Key": this.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          file: { mimetype: imagem.mimetype, filename: "status", data: imagem.data },
          ...(imagem.caption ? { caption: imagem.caption } : {}),
          // Lista vazia NÃO vai no corpo: no provedor ela e a ausência são a
          // mesma coisa, e mandar `contacts: []` sugeriria um público que não
          // existe. Quem quer todos diz `todos` na camada de cima.
          ...(imagem.contacts?.length ? { contacts: imagem.contacts } : {}),
        }),
      },
      TETO_DE_MIDIA_MS,
    );
    if (!res.ok) {
      throw new Error(`waha_status_${res.status}`);
    }
    return res.json();
  }
}

/**
 * Traduz erros crus do WAHA numa mensagem que aponta ONDE mexer.
 *
 * A versão anterior mandava TODA falha de rede para a mesma frase — "confirme
 * que o container está no ar" —, inclusive `ENOTFOUND`, que significa o oposto:
 * o endereço configurado não existe, então não há container nenhum a conferir.
 * Em produção isso mandou o dono reiniciar durante semanas um container que
 * nunca havia caído. Reiniciar o que está de pé não conserta um endereço errado,
 * e a frase errada é pior que nenhuma: ela encerra a investigação.
 *
 * Aceita o erro CRU, e não só a mensagem, porque o código real (`ENOTFOUND`,
 * `ECONNREFUSED`) vive na cadeia de `cause` — `err.message` sozinho é sempre
 * "fetch failed". Continua aceitando string para os pontos que já achataram o
 * erro; lá a classificação cai no texto e degrada para "indeterminada", que é a
 * verdade disponível.
 */
export function wahaFriendlyError(erro: unknown): string {
  const falha = classificarFalhaDeAlcance(erro);
  if (falha !== "indeterminada") {
    return explicarFalhaDeAlcance(falha, "o WhatsApp (WAHA)");
  }
  const msg = erro instanceof Error ? erro.message : String(erro ?? "unknown");
  return `Falha na comunicação com o WhatsApp (WAHA): ${msg}`;
}

/**
 * Returns a configured client or null. Null means the WAHA Docker isn't up
 * or the env is using the dev placeholder; the UI must render a banner
 * prompting the user to start it.
 */
export function getWahaClient(): WahaClient | null {
  const url = process.env.WAHA_API_BASE_URL;
  const key = process.env.WAHA_API_KEY;
  if (!url || !key || key === "dev_plaintext_change_me") return null;
  return new WahaClient(url, key);
}
