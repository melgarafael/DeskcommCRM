// app/api/v1/messages/[id]/media/route.ts
/**
 * GET /api/v1/messages/[id]/media — acesso autenticado à mídia da mensagem.
 * Persistida → 302 pra signed URL (TTL 1h) do bucket whatsapp-media.
 * Ainda não persistida (janela até o worker rodar) → proxy dos bytes do WAHA.
 * A URL desta rota é usada diretamente como src de <img>/<video>/<audio>
 * (cookie de sessão vai junto por ser same-origin; RLS decide o acesso).
 *
 * `?formato=aac` (F2 da ADR-0006): áudio ogg/webm/opus convertido NA HORA para
 * AAC em MP4, para o aparelho que não toca opus (Safari do iPhone antes do
 * 18.4). Os bytes vão direto na resposta, `no-store`, e o aparelho toca em
 * memória: nada é guardado no Storage nem no aparelho.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import type { Actor } from "@/lib/api/handlers/types";
import { mensagemForaDoAlcance } from "@/lib/inbox/conversa-ao-alcance";
import { traduzir } from "@/lib/i18n/dicionario";
import { extractBearer } from "@/lib/mcp/auth";
import { loadAuthUser } from "@/lib/auth/server";
import { navegacaoDeFora } from "@/lib/auth/navegacao-de-fora";
import { respostaDePonte } from "@/lib/auth/ponte-de-volta";
import { safeNext } from "@/lib/auth/safe-next";
import { marcaDaSaida } from "@/lib/branding/saida";
import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { cabecalhoDeDownload } from "@/lib/messaging/media/download-com-nome";
import { VALIDADE_DO_LINK_DE_MIDIA_S } from "@/lib/messaging/media/link-temporario";
import { midiaVeioDoCanal } from "@/lib/messaging/media/midia-do-canal";
import { assinarMidiaParaONavegador, cabecalhosDoArquivo, exibivelEmLinha } from "@/lib/messaging/media/midia-no-navegador";
import { nomeOriginalDaMensagem } from "@/lib/messaging/media/nome-de-arquivo";
import { baixarMidiaExterna } from "@/lib/messaging/media/nota-de-voz-por-url";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import {
  extrairObjetoCompartilhadoDoProprioStorage,
  type ObjetoCompartilhadoDoStorage,
} from "@/lib/messaging/media/url-de-midia-externa";
import { isMediaPathInOrganization } from "@/lib/messaging/media/upload-validation";
import { ConversorOcupado, TETO_REPRODUCAO_BYTES, paraReproducaoAac } from "@/lib/messaging/media/voice-transcode";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  DEFAULT_CHANNEL_PROVIDER,
  getAdapter,
  resolveSessionRef,
  type ChannelProvider,
  type ChannelSessionRef,
} from "@/lib/channels";
import { createAdminClient } from "@/lib/supabase/admin";
import { nomeParaBaixar } from "@/lib/messaging/media/nome-para-baixar";
import { fusoDaOrganizacao } from "@/lib/propostas/data-no-fuso";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const Consulta = z.object({
  formato: z.enum(["aac"]).optional(),
  /**
   * `?baixar=1` — pedido de DOWNLOAD com o nome original (#2613).
   *
   * `string` e não `coerce.boolean()`: query é texto, e `coerce` transformaria
   * `?baixar=0` em `true`. Quem decide é a comparação com `"1"`, no handler.
   */
  baixar: z.string().optional(),
});

/**
 * Teto da conversão para tocar: cada pedido é ffmpeg na CPU da VPS. O da
 * pessoa vem primeiro — quem martela o play esgota o próprio minuto, não o dos
 * colegas —, e o da organização segura a soma.
 */
const TETO_CONVERSAO_POR_USUARIO = 30;
const TETO_CONVERSAO_POR_ORGANIZACAO = 120;
const JANELA_CONVERSAO_S = 60;
/** Conversor do processo cheio: uma conversão leva poucos segundos. */
const ESPERA_CONVERSOR_OCUPADO_S = 5;

/** O que o Safari antigo não toca e o ffmpeg sabe abrir. O resto já toca. */
const AUDIO_CONVERTIVEL = new Set(["audio/ogg", "audio/webm", "audio/opus"]);

type Linha = {
  media_url: string | null;
  media_mime: string | null;
  channel_session_id: string | null;
  direction: string | null;
  sent_via: string | null;
  metadata: unknown;
};

type ResponderDeps = {
  db: SupabaseClient;
  organizationId: string;
  actor: Actor;
  idioma: Idioma;
  messageId: string;
  requestId: string;
  /** Sujeito do limite de conversão AAC: `user.id` na sessão, o id do token no Bearer. */
  chaveDoUsuario: string;
};

/**
 * Os bytes que o worker ainda não persistiu, pelo ADAPTER do canal — nunca por
 * uma função fixa de um provedor. `null` = canal sem mídia de entrada, que é
 * estado normal e não defeito.
 */
async function buscarNoCanal(orgId: string, msg: Linha) {
  const admin = createAdminClient();
  const { data: sessao } = await admin
    .from("channel_sessions")
    .select(`provider, ${CHANNEL_SESSION_REF_COLUMNS}`)
    .eq("organization_id", orgId)
    .eq("id", msg.channel_session_id)
    .maybeSingle();

  const adapter = getAdapter(
    ((sessao?.provider as string) ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider,
  );
  const sessionRef = sessao ? resolveSessionRef(sessao as unknown as ChannelSessionRef) : null;
  if (!adapter.fetchInboundMedia || !sessionRef || !msg.media_url) return null;

  return adapter.fetchInboundMedia({
    organizationId: orgId,
    sessionRef,
    url: msg.media_url,
    hintMime: msg.media_mime,
  });
}

/**
 * Os bytes da mensagem que o Storage de mídia não serviu: pelo canal, a que veio do
 * canal; pelo próprio endereço, com a guarda de destino do envio, a que saiu daqui.
 */
async function buscarPeloEndereco(orgId: string, msg: Linha) {
  if (!msg.media_url || midiaVeioDoCanal(msg)) return buscarNoCanal(orgId, msg);
  return {
    buffer: await baixarMidiaExterna(msg.media_url, MAX_MEDIA_BYTES),
    mime: msg.media_mime ?? "application/octet-stream",
  };
}

/**
 * O arquivo coletivo desta mensagem, quando quem o apontou foi o servidor:
 *  · proposta: o caminho do endereço é o mesmo que o envio gravou na linha;
 *  · campanha, prospecção, follow-up e resposta rápida: a linha não guarda o
 *    caminho (LGPD e retenção apagariam o arquivo de todos), e vale a origem —
 *    esses envios nascem `automation` ou `ai` (`origemDaMensagem`).
 * Fora disso a mensagem abre pelo próprio endereço, como qualquer `media_url`.
 */
function objetoCompartilhadoDaMensagem(
  orgId: string,
  msg: Linha & { media_storage_path: string | null },
): ObjetoCompartilhadoDoStorage | null {
  if (!msg.media_url || midiaVeioDoCanal(msg)) return null;
  const objeto = extrairObjetoCompartilhadoDoProprioStorage(msg.media_url, orgId);
  if (!objeto) return null;
  const apontadoPeloServidor =
    objeto.bucket === "propostas"
      ? msg.media_storage_path === objeto.path
      : msg.sent_via === "automation" || msg.sent_via === "ai";
  return apontadoPeloServidor ? objeto : null;
}

interface RouteCtx {
  params: Promise<{ id: string }>;
}

async function responder(
  req: NextRequest,
  { db, organizationId, actor, idioma, messageId, requestId, chaveDoUsuario }: ResponderDeps,
): Promise<Response> {
  const t = (texto: string) => traduzir(texto, idioma);

  // Validação DEPOIS da autorização: quem não está logado recebe 401, não 422.
  const params = new URL(req.url).searchParams;
  const consulta = Consulta.safeParse({
    formato: params.get("formato") ?? undefined,
    baixar: params.get("baixar") ?? undefined,
  });
  if (!consulta.success) {
    return fail("validation_failed", t("Formato não suportado: use ?formato=aac."), 422, { requestId });
  }
  const paraTocar = consulta.data.formato === "aac";
  // `?baixar=1` e só ele (#2613): query é texto, e qualquer outro valor — `0`
  // inclusive — não deve virar download. Também não vale para a reprodução
  // convertida, que devolve bytes na hora e nunca foi download.
  const pediuBaixar = consulta.data.baixar === "1" && !paraTocar;
  if (paraTocar) {
    const porUsuario = await checkRateLimit(
      `midia-aac:${chaveDoUsuario}`,
      TETO_CONVERSAO_POR_USUARIO,
      JANELA_CONVERSAO_S,
    );
    const barrou = porUsuario.allowed
      ? await checkRateLimit(
          `midia-aac-org:${organizationId}`,
          TETO_CONVERSAO_POR_ORGANIZACAO,
          JANELA_CONVERSAO_S,
        )
      : porUsuario;
    if (!barrou.allowed) {
      return fail("rate_limited", t("Muitas conversões de áudio seguidas. Tente em um minuto."), 429, {
        requestId,
        headers: {
          "Retry-After": String(JANELA_CONVERSAO_S),
          "X-RateLimit-Limit": String(barrou.limit),
          "X-RateLimit-Remaining": String(Math.max(0, barrou.limit - barrou.count)),
        },
      });
    }
  }

  const foraDoAlcance = await mensagemForaDoAlcance(db, { organizationId, actor }, messageId, { requestId, t });
  if (foraDoAlcance) return foraDoAlcance;

  // Client passado pelo chamador: sessão (createClient) ou token (admin do
  // resolveAuthDual). Filtro explícito de organization_id por doutrina.
  const { data: msg, error } = await db
    .from("messages")
    .select("id, media_url, media_mime, media_size_bytes, media_storage_path, metadata, channel_session_id, direction, sent_via, sent_at")
    .eq("id", messageId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) {
    return fail("internal_error", t("Erro ao buscar mensagem."), 500, { requestId });
  }
  if (!msg) {
    return fail("not_found", t("Mensagem sem mídia."), 404, { requestId });
  }

  const objetoCompartilhado = objetoCompartilhadoDaMensagem(organizationId, msg);

  // Tipo que a tela não mostra em linha é sempre baixado (`midia-no-navegador`),
  // e com o mesmo nome do botão "baixar".
  const baixar = !paraTocar && (pediuBaixar || !exibivelEmLinha(msg.media_mime));

  // O nome do arquivo SÓ no download — o preview abre como sempre.
  // O original guardado pela ingestão (#2613) vence; sem ele (foto, vídeo e
  // áudio da API oficial chegam sem nome), `nomeParaBaixar` monta um com tipo,
  // data e hora. Antes, sem nome não havia `Content-Disposition`, e o
  // "baixar" de uma foto só a abria no navegador.
  const nomeOriginal = baixar ? nomeOriginalDaMensagem(msg.metadata) : null;
  const nomeDoArquivo = !baixar
    ? null
    : nomeParaBaixar(
        {
          id: msg.id,
          nomeOriginal,
          media_mime: msg.media_mime,
          media_storage_path: msg.media_storage_path ?? objetoCompartilhado?.path ?? null,
          sent_at: (msg as { sent_at?: string | null }).sent_at ?? null,
        },
        nomeOriginal ? "UTC" : await fusoDaOrganizacao(db, organizationId),
      );
  if (!msg.media_storage_path && !msg.media_url) {
    // A mídia foi podada pela retenção (o marcador `expired` da migration 0557 é
    // a prova escrita). 404 seria "não há o que servir" e deixaria a tela cair
    // no aviso genérico; 410 diz a verdade — o recurso EXISTIU e foi retirado
    // por política. O aceite do #1534 manda a rota NÃO buscar de novo do
    // provedor o que expirou: aqui nem um nem outro caminho roda, porque não há
    // `media_url` para o fallback seguir.
    const meta = (msg.metadata ?? {}) as Record<string, unknown>;
    const expirada = meta.media_status === "expired";
    const dias = typeof meta.media_retention_days === "number" ? meta.media_retention_days : null;
    return fail(
      expirada ? "media_expired" : "not_found",
      !expirada
        ? t("Mensagem sem mídia.")
        : dias !== null
          ? t("Mídia apagada pela política de retenção ({n} dias)").replace("{n}", String(dias))
          : t("Mídia apagada pela política de retenção."),
      expirada ? 410 : 404,
      { requestId },
    );
  }

  // A RLS autoriza a linha, não o objeto apontado por ela. O cliente admin
  // ignora a RLS do Storage: valide ANTES de assinar ou baixar para conversão.
  // Caminho inválido não pode cair no fallback do canal.
  if (msg.media_storage_path != null && !isMediaPathInOrganization(msg.media_storage_path, organizationId)) {
    return fail("not_found", t("Mensagem sem mídia."), 404, { requestId });
  }

  if (paraTocar) return converterParaTocar(organizationId, msg, objetoCompartilhado, requestId, t);

  // O PDF da proposta guarda o caminho na linha, mas mora em `propostas`: tentar
  // `whatsapp-media` sempre falha e grava um erro falso no log (#7303).
  if (msg.media_storage_path && objetoCompartilhado?.bucket !== "propostas") {
    // `download` é o que faz o Storage responder `Content-Disposition:
    // attachment; filename=<nome>` em vez do basename canônico — é a última
    // milha do #2613, onde o nome já aparecia na tela e morria no arquivo salvo.
    const assinada = await assinarMidiaParaONavegador(
      createAdminClient().storage.from("whatsapp-media"),
      msg.media_storage_path,
      VALIDADE_DO_LINK_DE_MIDIA_S,
      { mime: msg.media_mime, nome: nomeDoArquivo, baixar },
    );
    if ("url" in assinada) {
      const response = comIdDaRequisicao(NextResponse.redirect(assinada.url, 302), requestId);
      response.headers.set("X-Request-Id", requestId);
      return response;
    }
    logger.error("messages.media.sign_failed", {
      message_id: messageId,
      erro: assinada.erro,
    });
  }

  // Mídia compartilhada enviada por URL assinada do próprio Storage (campanhas,
  // prospecção fria, follow-ups, respostas rápidas e propostas): `media_storage_path`
  // fica nulo de propósito em whatsapp-media para que LGPD/retenção por contato
  // não apague o arquivo coletivo. Após 24 h o token da `media_url` vence; aqui
  // geramos um novo link assinado direto do Storage da organização.
  if (objetoCompartilhado) {
    const assinada = await assinarMidiaParaONavegador(
      createAdminClient().storage.from(objetoCompartilhado.bucket),
      objetoCompartilhado.path,
      VALIDADE_DO_LINK_DE_MIDIA_S,
      { mime: msg.media_mime, nome: nomeDoArquivo, baixar },
    );
    if ("url" in assinada) {
      const response = comIdDaRequisicao(NextResponse.redirect(assinada.url, 302), requestId);
      response.headers.set("X-Request-Id", requestId);
      return response;
    }
    logger.error("messages.media.sign_failed", {
      message_id: messageId,
      erro: assinada.erro,
    });
    return fail("not_found", t("Mensagem sem mídia."), 404, { requestId });
  }

  // ── Fallback: o worker ainda não persistiu ──────────────────────────────────
  //
  // O drain é cron de minuto a minuto, então esta janela é diária: quem abre a
  // conversa antes da persistência cai aqui. O browser não alcança o transporte
  // nem tem a credencial, por isso o proxy é server-side.
  //
  // Pelo ADAPTER, não por uma função fixa. Esta era literalmente a linha que o
  // conserto do worker removeu de lá e esqueceu aqui: com `fetchWahaMedia` em
  // duro, o path de um anexo do canal intermediado era procurado dentro do
  // contêiner do canal por QR — 404, e a tela dizia "mídia indisponível".
  //
  // Mensagem com arquivo próprio nunca busca no canal. A que saiu daqui por endereço
  // e guarda os dois (o PDF da proposta, que mora em outro bucket) abre pelo endereço.
  if (msg.media_url && (!msg.media_storage_path || !midiaVeioDoCanal(msg))) {
    try {
      const media = await buscarPeloEndereco(organizationId, msg);
      if (!media) {
        // Canal sem mídia de entrada não é defeito: é estado normal. 404 diz a
        // verdade ("não há o que servir"); 502 acusaria uma falha inexistente.
        return fail("not_found", t("Mensagem sem mídia."), 404, { requestId });
      }
      return comIdDaRequisicao(new Response(new Uint8Array(media.buffer), {
        status: 200,
        headers: {
          // O tipo que o CANAL devolveu, não só o da linha: estes bytes saem
          // da NOSSA origem, e a regra do link assinado vale aqui também.
          ...cabecalhosDoArquivo(media.mime),
          "Cache-Control": "private, max-age=60",
          // Mesmo nome do caminho persistido, pelo cabeçalho: aqui os bytes
          // saem da NOSSA resposta (o worker ainda não subiu pro Storage), e
          // sem isto o download desta janela perderia o nome mesmo tendo sido
          // pedido com `?baixar=1`.
          ...(nomeDoArquivo ? { "Content-Disposition": cabecalhoDeDownload(nomeDoArquivo) } : {}),
          "X-Request-Id": requestId,
        },
      }), requestId);
    } catch {
      return fail("bad_gateway", t("Mídia indisponível no momento."), 502, { requestId });
    }
  }

  return fail("not_found", t("Mensagem sem mídia."), 404, { requestId });
}

/**
 * `?formato=aac`: os bytes do áudio, convertidos para AAC em MP4.
 *
 * O tamanho é conferido ANTES de baixar (quando já se sabe) e depois: o
 * `media_size_bytes` do que o worker ainda não persistiu pode faltar.
 */
async function converterParaTocar(
  orgId: string,
  msg: Linha & { media_storage_path: string | null; media_size_bytes: number | null },
  objetoCompartilhado: ObjetoCompartilhadoDoStorage | null,
  requestId: string,
  t: (texto: string) => string,
): Promise<Response> {
  const base = (msg.media_mime ?? "").split(";")[0]!.trim().toLowerCase();
  if (!AUDIO_CONVERTIVEL.has(base)) {
    return fail("unsupported_media_type", t("Formato de áudio não suportado."), 415, { requestId });
  }
  const grandeDemais = () =>
    fail("payload_too_large", t("Não foi possível preparar o áudio para este aparelho."), 413, { requestId });
  if ((msg.media_size_bytes ?? 0) > TETO_REPRODUCAO_BYTES) return grandeDemais();

  let bytes: Buffer;
  try {
    if (msg.media_storage_path) {
      const { data, error } = await createAdminClient()
        .storage.from("whatsapp-media")
        .download(msg.media_storage_path);
      if (error || !data) throw new Error(error?.message ?? "download_vazio");
      bytes = Buffer.from(await data.arrayBuffer());
    } else if (objetoCompartilhado) {
      const { data, error } = await createAdminClient()
        .storage.from(objetoCompartilhado.bucket)
        .download(objetoCompartilhado.path);
      if (error || !data) throw new Error(error?.message ?? "download_vazio");
      bytes = Buffer.from(await data.arrayBuffer());
    } else {
      const media = await buscarPeloEndereco(orgId, msg);
      if (!media) return fail("not_found", t("Mensagem sem mídia."), 404, { requestId });
      bytes = Buffer.from(media.buffer);
    }
  } catch {
    return fail("bad_gateway", t("Mídia indisponível no momento."), 502, { requestId });
  }
  if (bytes.length > TETO_REPRODUCAO_BYTES) return grandeDemais();

  let aac: Buffer;
  try {
    aac = await paraReproducaoAac(bytes, orgId);
  } catch (err) {
    if (err instanceof ConversorOcupado) {
      return fail("conversor_ocupado", t("Muitos áudios sendo preparados agora. Tente em alguns segundos."), 503, {
        requestId,
        headers: { "Retry-After": String(ESPERA_CONVERSOR_OCUPADO_S) },
      });
    }
    logger.error("messages.media.conversao_aac_falhou", {
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("conversao_indisponivel", t("Não foi possível preparar o áudio para este aparelho."), 502, {
      requestId,
    });
  }
  return new Response(new Uint8Array(aac), {
    status: 200,
    headers: {
      "Content-Type": "audio/mp4",
      // `no-store`: nem o navegador nem um proxy guardam o áudio (D4 da ADR-0006).
      "Cache-Control": "private, no-store",
      "X-Request-Id": requestId,
    },
  });
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: messageId } = await ctx.params;

  // Ramo do token: Bearer `dsk_…` chega direto ao handler (o caminho está em
  // PUBLIC_PATHS). A identidade e a organização saem da linha do token.
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "messages",
      role: "viewer",
      scope: "mcp:read",
      // O token lê a mídia de qualquer conversa da organização; na sessão a
      // leitura acompanha as conversas que a pessoa vê.
      tokenRole: "manager",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "messages_media", requestId);
    if (teto) return teto;
    return responder(req, {
      db: authz.supabase,
      organizationId: authz.organizationId,
      actor: authz.actor,
      idioma: authz.idioma ?? IDIOMA_PADRAO,
      messageId,
      requestId,
      chaveDoUsuario: authz.apiTokenId ?? authz.actor.id,
    });
  }

  // Ramo da sessão: byte a byte igual ao que a rota já fazia hoje.
  const supabase = await createClient();

  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) {
    // #5466 — o PDF do Inbox no CELULAR.
    //
    // O cartão de documento abre a mídia em aba nova
    // (`components/inbox/media/DocumentCard.tsx`). No app instalado no Android
    // essa aba é um Custom Tab: navegação "de fora", e sob `SameSite=Strict` o
    // navegador RETÉM o cookie. Sem sessão, esta rota devolvia o JSON de 401 e a
    // pessoa via uma aba escura — enquanto no computador o mesmo PDF abria,
    // porque lá a aba é iniciada pelo nosso documento.
    //
    // A saída é a mesma das telas desde o #1646 (`lib/auth/ponte-de-volta.ts`):
    // um documento NOSSO, sem mídia nenhuma, que refaz a MESMA URL same-origin
    // — aí o cookie viaja e a rota decide com a sessão e a RLS de sempre. Nada
    // é afrouxado: sem cookie, a segunda navegação cai aqui de novo e recebe o
    // 401; `fetch`/`cors` de outro site nem entram nesta exceção. Quem não tem a
    // conversa continua barrado pelo filtro de organização e pela RLS.
    if (navegacaoDeFora(req)) {
      const marca = await marcaDaSaida(null);
      return respostaDePonte(
        safeNext(req.nextUrl.pathname + req.nextUrl.search, "/app"),
        marca.nome,
        "Abrindo…",
      );
    }
    return fail("unauthenticated", "Auth required.", 401, { requestId });
  }
  const authUser = await loadAuthUser();
  const t = (texto: string) => traduzir(texto, authUser?.idioma ?? "pt-BR");
  const ativa = await orgAtivaDaApi(authUser, requestId);
  if (!ativa.ok) return ativa.response;
  const activeOrg = ativa.org;
  if (!activeOrg) {
    return fail("no_active_org", t("No active organization."), 403, { requestId });
  }

  return responder(req, {
    db: supabase,
    organizationId: activeOrg.orgId,
    actor: { type: "user", id: user.id },
    idioma: authUser?.idioma ?? "pt-BR",
    messageId,
    requestId,
    chaveDoUsuario: user.id,
  });
}
