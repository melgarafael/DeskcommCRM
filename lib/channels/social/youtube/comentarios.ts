/**
 * Leitura dos COMENTÁRIOS de um vídeo do YouTube (issue #5756, fatia 1).
 *
 * O canal `youtube` já está no catálogo social (`./../catalog.ts:47`) pela porta
 * intermediada, mas até aqui nenhuma rede tinha ingestão de COMENTÁRIO: as redes
 * com `inbox: true` trazem só mensagem direta. Este módulo é a peça que faltava
 * para o pedido da comunidade — ler os comentários de um vídeo e entregá-los no
 * MESMO formato interno de mensagem que o agente já consome. Quem chama esta
 * leitura em produção é `ingerirComentariosDoVideo` (`./../ingest.ts`): o
 * comentário lido vira contato, conversa na Inbox e mensagem de entrada.
 *
 * ─── O que este arquivo faz ────────────────────────────────────────────────
 *
 * 1. `carregarCanalDoYoutube` — a sessão do canal, lida do banco JÁ filtrada
 *    pela organização, pelo id da sessão e pelo provider social. É o mesmo
 *    recorte de `./../ingest.ts`: com service role, o filtro manual de
 *    `organization_id` é a única barreira, então ele mora na consulta.
 * 2. `lerComentariosDoVideo` — uma página de threads de UM vídeo pela YouTube
 *    Data API v3 (`commentThreads`), normalizada para o formato interno
 *    (`SocialMessage`, o mesmo que `./../parser.ts` produz para as redes com
 *    atendimento). O agente recebe autor, texto, data, id do comentário e id do
 *    vídeo — nada de HTML da API vazando para o turno.
 *
 * ─── O que NÃO está aqui, de propósito ─────────────────────────────────────
 *
 * - **Publicar resposta.** Este módulo só LÊ. Responder comentário em público
 *   exige a permissão de escrita do canal e a trava do desenho social: a IA
 *   nasce desligada em conversa de comentário, e publicar em público fica com
 *   gerente para cima (ver `./../publicacao-publica.ts`). O transporte da
 *   resposta pública segue fora desta fatia — issue #5756, item 3.
 * - **Webhook/polling de comentário novo.** A leitura é sob demanda: quem chama
 *   decide quando. Nada de cron nem de assinatura do YouTube aqui.
 * - **OAuth novo.** Comentário público se lê com chave de API
 *   (`YOUTUBE_API_KEY`, em `chaveDaApiDoYoutube`); a conexão do canal pelo dono
 *   continua sendo a da porta intermediada e não muda nesta fatia.
 *
 * ─── Duas guardas que parecem redundantes e não são ────────────────────────
 *
 * - **Escopo por organização.** `lerComentariosDoVideo` recebe a organização
 *   SEPARADA do canal e recusa quando as duas divergem. É defesa em
 *   profundidade para quem carregar a sessão por id (service role) e passar a
 *   organização de outro lugar: a consulta filtra, e a função confere.
 * - **Filtro de vídeo.** A resposta da API é uma lista de THREADS; um item de
 *   outro vídeo (payload trocado, cache do provedor) não pode entrar como
 *   conversa deste vídeo. Cada thread é conferida contra o `videoId` pedido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { SOCIAL_PROVIDER, socialMessageId } from "../catalog";
import type { SocialMessage } from "../parser";

/** Endpoint de leitura. Fixo: credencial nunca segue redirect para outro host. */
const URL_DOS_COMENTARIOS = "https://www.googleapis.com/youtube/v3/commentThreads";

/** Teto da API por página (o máximo documentado). */
const MAXIMO_POR_PAGINA = 100;

/** Um id de vídeo do YouTube tem 11 caracteres de `[A-Za-z0-9_-]`. */
const ID_DE_VIDEO = /^[A-Za-z0-9_-]{11}$/;

/**
 * Aceita o id do vídeo ou o link que a pessoa copiou do YouTube e devolve o id.
 *
 * Os três lugares de onde o link costuma vir — `youtube.com/watch?v=`, o
 * endereço curto `youtu.be/` e os caminhos `/shorts/`, `/embed/` e `/live/` —
 * são reconhecidos. Qualquer outra coisa devolve `null` em vez de tentar a API:
 * um id inválido gastaria cota para receber 400 do Google.
 */
export function extrairIdDoVideoDoYoutube(entrada: string): string | null {
  const texto = entrada.trim();
  if (ID_DE_VIDEO.test(texto)) return texto;
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, "");
  let id: string | null = null;
  if (host === "youtu.be") {
    id = url.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (
    host === "youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtube-nocookie.com"
  ) {
    if (url.pathname === "/watch") {
      id = url.searchParams.get("v");
    } else {
      const caminho = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/);
      id = caminho?.[1] ?? null;
    }
  }
  return id && ID_DE_VIDEO.test(id) ? id : null;
}

/** A sessão do canal social, com o recorte de organização já aplicado. */
export interface CanalDoYoutube {
  organizationId: string;
  sessaoId: string;
  /** `UC…` — o canal dono dos vídeos. Casa com `snippet.channelId` da API. */
  canalId: string;
}

/** Um comentário já no formato interno de mensagem, com os campos do YouTube. */
export interface ComentarioDoYoutube extends SocialMessage {
  /** Id do vídeo comentado (o mesmo que foi pedido). */
  videoId: string;
  /** Id do COMENTÁRIO na plataforma — a chave para responder depois. */
  comentarioId: string;
  /** Quem escreveu, como o YouTube mostra. */
  autor: { id: string; nome: string | null };
}

export interface ComentariosDoVideo {
  videoId: string;
  canalId: string;
  comentarios: ComentarioDoYoutube[];
  /**
   * Token da próxima página, quando existe. Devolvido, não seguido: quem decide
   * paginar (ou parar) é quem chamou — este módulo não faz laço de rede.
   */
  proximoToken: string | null;
}

/** O `fetch` que este módulo usa. O teste entra por aqui; produção usa o global. */
export type Buscador = (url: string, init?: RequestInit) => Promise<Response>;

export interface PedidoDeComentarios {
  /** Organização de QUEM PEDE. Precisa ser a dona da sessão do canal. */
  organizationId: string;
  canal: CanalDoYoutube;
  videoId: string;
  /** Só para teste/instalação que injeta a chave; o padrão lê o ambiente. */
  chaveDaApi?: string;
  buscar?: Buscador;
}

/** A sessão não é de um canal do YouTube conectado (ou não existe). */
export class CanalDoYoutubeAusente extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "CanalDoYoutubeAusente";
  }
}

/** A sessão do canal é de OUTRA organização — recusa antes de qualquer rede. */
export class ComentariosForaDoEscopo extends Error {
  constructor() {
    super("Esta sessão de canal pertence a outra organização. Comentários não foram lidos.");
    this.name = "ComentariosForaDoEscopo";
  }
}

export type MotivoDaFalha =
  | "chave_ausente"
  | "video_invalido"
  | "video_desconhecido"
  | "comentarios_desativados"
  | "cota_esgotada"
  | "resposta_invalida"
  | "provedor_indisponivel";

/**
 * A leitura não aconteceu, e a frase diz o que fazer. Nunca é silêncio: uma
 * lista vazia por falha faria o agente concluir que o vídeo não tem comentário.
 */
export class FalhaAoLerComentariosDoYoutube extends Error {
  constructor(
    public readonly motivo: MotivoDaFalha,
    motivoEmTexto: string,
  ) {
    super(motivoEmTexto);
    this.name = "FalhaAoLerComentariosDoYoutube";
  }
}

/**
 * A chave da API do YouTube, do ambiente.
 *
 * Comentário público não exige OAuth: a Data API v3 aceita a chave para leitura.
 * Sem a chave NÃO se tenta a chamada — o 403 genérico do Google ("API key not
 * valid") não diria a quem instala o que configurar.
 */
export function chaveDaApiDoYoutube(): string {
  const chave = process.env.YOUTUBE_API_KEY?.trim();
  if (!chave)
    throw new FalhaAoLerComentariosDoYoutube(
      "chave_ausente",
      "A leitura de comentários do YouTube precisa da chave da API: configure YOUTUBE_API_KEY na instalação.",
    );
  return chave;
}

/**
 * A sessão do canal, filtrada por organização, id e provider.
 *
 * O `metadata.social_platform` é quem diz que esta sessão é YouTube — a mesma
 * coluna que `./../ingest.ts` lê. Sessão de outra rede é recusada em vez de
 * "tentar mesmo assim": o id do canal do YouTube não existe ali.
 */
export async function carregarCanalDoYoutube(
  db: SupabaseClient,
  input: { organizationId: string; sessaoId: string },
): Promise<CanalDoYoutube> {
  const { data, error } = await db
    .from("channel_sessions")
    .select("id, metadata")
    .eq("organization_id", input.organizationId)
    .eq("id", input.sessaoId)
    .eq("provider", SOCIAL_PROVIDER)
    .is("archived_at", null)
    .maybeSingle();
  if (error) throw new CanalDoYoutubeAusente("Não foi possível ler a sessão do canal.");
  const metadata = (data?.metadata ?? {}) as Record<string, unknown>;
  if (!data || metadata.social_platform !== "youtube")
    throw new CanalDoYoutubeAusente("Esta sessão não é um canal do YouTube conectado.");
  const canalId =
    typeof metadata.youtube_channel_id === "string" ? metadata.youtube_channel_id.trim() : "";
  if (canalId === "")
    throw new CanalDoYoutubeAusente(
      "Esta sessão do YouTube não tem o id do canal gravado. Reconecte a conta em Redes sociais.",
    );
  return { organizationId: input.organizationId, sessaoId: data.id as string, canalId };
}

const threadSchema = z.object({
  id: z.string().min(1),
  snippet: z.object({
    videoId: z.string().min(1),
    channelId: z.string().nullish(),
    topLevelComment: z.object({
      id: z.string().min(1),
      snippet: z.object({
        authorDisplayName: z.string().nullish(),
        authorChannelId: z.object({ value: z.string().min(1) }).nullish(),
        textDisplay: z.string().nullish(),
        textOriginal: z.string().nullish(),
        publishedAt: z.iso.datetime({ offset: true }).nullish(),
      }),
    }),
  }),
});

const listaSchema = z.object({
  // `items` é o único campo obrigatório de fato; o resto é tolerado ausente.
  items: z.array(z.unknown()),
  nextPageToken: z.string().nullish(),
});

type CorpoDeErro = { error?: { errors?: { reason?: string }[]; message?: string } };

/** Traduz a recusa da API na frase que diz o que fazer. */
async function falhaDaResposta(response: Response): Promise<FalhaAoLerComentariosDoYoutube> {
  const corpo = (await response.json().catch(() => null)) as CorpoDeErro | null;
  const motivo = corpo?.error?.errors?.[0]?.reason ?? "";
  if (motivo === "commentsDisabled")
    return new FalhaAoLerComentariosDoYoutube(
      "comentarios_desativados",
      "Os comentários deste vídeo estão desativados no YouTube. Nenhum comentário pode ser lido enquanto o dono não os ligar.",
    );
  if (motivo === "quotaExceeded" || motivo === "dailyLimitExceeded")
    return new FalhaAoLerComentariosDoYoutube(
      "cota_esgotada",
      "A cota diária da API do YouTube se esgotou. A leitura de comentários volta quando a cota renovar; até lá nada novo entra.",
    );
  if (response.status === 404 || motivo === "videoNotFound")
    return new FalhaAoLerComentariosDoYoutube(
      "video_desconhecido",
      "O vídeo informado não existe, é privado ou foi removido. Confira o link do vídeo.",
    );
  return new FalhaAoLerComentariosDoYoutube(
    "provedor_indisponivel",
    `A API do YouTube não concluiu a leitura dos comentários (HTTP ${response.status}).`,
  );
}

/** Uma thread crua → mensagem interna, ou `null` quando não dá para conversar. */
function normalizarThread(
  bruto: unknown,
  pedido: { videoId: string; canalId: string },
): ComentarioDoYoutube | null {
  const parsed = threadSchema.safeParse(bruto);
  if (!parsed.success) return null;
  const thread = parsed.data;
  // Guarda do vídeo: a lista é de threads, e só a deste vídeo vira conversa.
  if (thread.snippet.videoId !== pedido.videoId) return null;
  // O channelId da thread é o dono do VÍDEO; quando vem, precisa ser o canal
  // desta sessão. Divergente = payload de outra conta, não deste canal.
  if (thread.snippet.channelId && thread.snippet.channelId !== pedido.canalId) return null;

  const comentario = thread.snippet.topLevelComment;
  const autorId = comentario.snippet.authorChannelId?.value;
  // Autor apagado não tem canal: não há como virar contato nem responder.
  if (!autorId) return null;
  // O dono do vídeo comentando no próprio vídeo não é cliente: sem esta guarda
  // a empresa viraria contato de si mesma (o caminho da DM tem o `fromSelf`).
  if (autorId === pedido.canalId) return null;

  const texto = comentario.snippet.textOriginal ?? comentario.snippet.textDisplay ?? null;
  const nome = comentario.snippet.authorDisplayName ?? null;

  return {
    platform: "youtube",
    participantId: autorId,
    accountId: pedido.canalId,
    conversationId: `youtube:${pedido.videoId}:${thread.id}`,
    externalId: socialMessageId(pedido.canalId, comentario.id),
    direction: "inbound",
    kind: "message",
    text: texto,
    sentAt: comentario.snippet.publishedAt ?? null,
    attachments: [],
    referral: null,
    identity: {
      phone: null,
      bsuid: null,
      username: null,
      anchor: null,
      displayName: nome,
    },
    videoId: pedido.videoId,
    comentarioId: comentario.id,
    autor: { id: autorId, nome },
  };
}

/**
 * Os comentários de UM vídeo, prontos para o agente responder.
 *
 * Uma página por chamada, sem laço: `proximoToken` volta para quem quiser
 * continuar. Sem rede no teste (o `buscar` entra pelo pedido).
 */
export async function lerComentariosDoVideo(
  pedido: PedidoDeComentarios,
): Promise<ComentariosDoVideo> {
  if (pedido.canal.organizationId !== pedido.organizationId) throw new ComentariosForaDoEscopo();
  if (!ID_DE_VIDEO.test(pedido.videoId))
    throw new FalhaAoLerComentariosDoYoutube(
      "video_invalido",
      "O vídeo informado não tem um id válido do YouTube. Confira o link do vídeo.",
    );

  const chave = pedido.chaveDaApi ?? chaveDaApiDoYoutube();
  const buscar: Buscador = pedido.buscar ?? ((url, init) => fetch(url, init));

  const url = new URL(URL_DOS_COMENTARIOS);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("videoId", pedido.videoId);
  url.searchParams.set("maxResults", String(MAXIMO_POR_PAGINA));
  // `textFormat=plainText` é o que faz o `textDisplay` vir sem HTML; o
  // `textOriginal` continua sendo a fonte preferida (é o texto do autor).
  url.searchParams.set("textFormat", "plainText");
  url.searchParams.set("order", "time");
  // A chave vai no cabeçalho, nunca na URL: URL com chave vaza em log de proxy
  // e de erro (a mesma regra do "API key NUNCA em query string").

  let response: Response;
  try {
    response = await buscar(url.toString(), {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/json", "x-goog-api-key": chave },
    });
  } catch (erro) {
    throw new FalhaAoLerComentariosDoYoutube(
      "provedor_indisponivel",
      `Não foi possível falar com a API do YouTube: ${erro instanceof Error ? erro.message : String(erro)}`,
    );
  }

  if (!response.ok) throw await falhaDaResposta(response);

  const lista = listaSchema.safeParse(await response.json().catch(() => null));
  if (!lista.success)
    throw new FalhaAoLerComentariosDoYoutube(
      "resposta_invalida",
      "A API do YouTube devolveu uma resposta fora do formato esperado. Nada foi lido.",
    );

  const comentarios = lista.data.items
    .map((item) =>
      normalizarThread(item, { videoId: pedido.videoId, canalId: pedido.canal.canalId }),
    )
    .filter((comentario): comentario is ComentarioDoYoutube => comentario !== null);

  return {
    videoId: pedido.videoId,
    canalId: pedido.canal.canalId,
    comentarios,
    proximoToken: lista.data.nextPageToken ?? null,
  };
}
