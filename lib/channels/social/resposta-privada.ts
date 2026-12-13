/**
 * A RESPOSTA PRIVADA a um comentário do Instagram (#5932).
 *
 * ─── Por que o provedor mora em `lib/channels/` ────────────────────────────
 *
 * `pnpm lint:channels` só permite o nome do provedor dentro de `lib/channels/`.
 * O executor da automação (`lib/automation/actions/`) fala com este módulo por
 * nomes neutros ("a conta do comentário", "o provedor"); quem conhece o
 * caminho HTTP, a chave e o formato do erro é este arquivo.
 *
 * ─── O caminho, conferido contra a API ─────────────────────────────────────
 *
 * `POST {base}/v1/inbox/comments/{postId}/{commentId}/private-reply` com
 * `{ accountId, message }`. A conta sai da SESSÃO do comentário — nunca do
 * corpo da regra nem do payload do webhook. `postId` e `commentId` são os da
 * linha `channel_comments`, já conferidos pelo executor contra o evento.
 *
 * ─── Por que não usamos `socialRequest` ────────────────────────────────────
 *
 * O cliente social é ótimo para o caminho feliz e LANÇA no não-2xx — e é
 * exatamente no corpo do não-2xx que moram os três desfechos que não podem
 * virar "erro genérico": já respondido, expirado, oportunidade gasta. 429 e 502
 * também dizem, no corpo, se a mensagem saiu (`not_sent` × `unknown`). Por
 * isso a chamada é de `fetch` cru, com a mesma origem fixa e as mesmas travas
 * do cliente (sem redirect, sem cache, timeout).
 *
 * ─── O que volta ───────────────────────────────────────────────────────────
 *
 * `enviado` só com 2xx de verdade. Recusas conhecidas voltam com um `motivo`
 * do vocabulário fechado (`reply-private-comment-motivos.ts`); o executor é
 * quem transforma em recibo. Texto cru do provedor vai só para o log — nunca
 * para o recibo, que é lido por quem opera e é persistido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { MotivoDaRespostaPrivada } from "@/lib/automation/reply-private-comment-motivos";
import { logger } from "@/lib/logger";

import { canalDesativado } from "../desativado";
import { zernioBaseUrl, zernioCredsForAccountId } from "../zernio/credentials";

/** O nome do provedor na linha — o mesmo de `channel_sessions.provider`. */
const PROVIDER = "zernio_social";

const TIMEOUT_MS = 15_000;

type Bruto = Record<string, unknown>;

const obj = (v: unknown): Bruto | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Bruto) : null;

const texto = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

const numero = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v);
  return null;
};

export interface EntradaDaRespostaPrivada {
  organizationId: string;
  /** A sessão do comentário — é dela que sai a conta que responde. */
  channelSessionId: string;
  /** Id da rede, tirado da linha `channel_comments`, não do payload cru. */
  postId: string;
  commentId: string;
  /** Texto já renderizado pelo executor (não é template). */
  message: string;
}

export type ResultadoDaRespostaPrivada =
  | { enviado: true; messageId: string | null }
  | {
      enviado: false;
      motivo: MotivoDaRespostaPrivada;
      /** Status HTTP do provedor; `null` quando nem houve resposta. */
      statusHttp: number | null;
      /** Espera segura do `Retry-After`, em segundos; `null` quando não há. */
      retryAfterSeconds: number | null;
    };

/**
 * Lê o corpo de uma recusa. A forma do provedor tem o erro em `error`
 * (`{ error: { code, message, details } }` + `platformError`), mas os campos de
 * decisão também podem vir no topo — a leitura aceita as duas.
 */
/**
 * `Retry-After` pode vir em segundos ou como data HTTP. A tela só mostra um
 * número de segundos; data ilegível vira `null`, nunca "0".
 */
function segundosDeRetryAfter(valor: string | null, agora = Date.now()): number | null {
  if (!valor) return null;
  const texto = valor.trim();
  if (/^\d+$/.test(texto)) {
    const segundos = Number(texto);
    return Number.isSafeInteger(segundos) && segundos >= 0 ? segundos : null;
  }
  const quando = Date.parse(texto);
  if (!Number.isFinite(quando)) return null;
  const segundos = Math.max(0, Math.ceil((quando - agora) / 1000));
  return Number.isSafeInteger(segundos) ? segundos : null;
}

function recusa(
  corpo: unknown,
  statusHttp: number | null,
  retryAfter: string | null,
  contexto: { organizationId: string; commentId: string },
): ResultadoDaRespostaPrivada {
  const raiz = obj(corpo) ?? {};
  const erro = obj(raiz.error) ?? raiz;
  const detalhes = obj(raiz.details) ?? obj(erro.details) ?? {};
  const plataforma = obj(raiz.platformError) ?? obj(erro.platformError) ?? obj(raiz.platform_error) ?? {};

  const subcodigo =
    numero(plataforma.error_subcode) ??
    numero(plataforma.errorSubcode) ??
    numero(erro.error_subcode) ??
    numero(raiz.error_subcode);
  const codigo = numero(plataforma.code) ?? numero(erro.code) ?? numero(raiz.code);
  const gasto =
    detalhes.privateReplyConsumed === true ||
    raiz.privateReplyConsumed === true ||
    erro.privateReplyConsumed === true;
  const desfecho =
    texto(detalhes.privateReplyOutcome) ??
    texto(raiz.privateReplyOutcome) ??
    texto(erro.privateReplyOutcome);

  // Só códigos de máquina no log. O `message` do provedor pode trazer e-mail,
  // telefone ou nome do cliente; o recibo persistido e o log não precisam dele
  // para diagnosticar — `http_status` + `platform_code` + `platform_subcode`
  // bastam, e são o que a investigação usa.
  logger.warn("[social] resposta privada ao comentario nao concluida", {
    organization_id: contexto.organizationId,
    comment_id: contexto.commentId,
    http_status: statusHttp,
    platform_code: codigo,
    platform_subcode: subcodigo,
  });

  const motivo: MotivoDaRespostaPrivada = (() => {
    // Os subcódigos da Meta vêm primeiro: são a explicação mais específica.
    if (subcodigo === 2534023) return "comentario_ja_respondido";
    if (subcodigo === 2534024) return "janela_de_7_dias_expirada";
    if (subcodigo === 2534014) return "comentador_nao_encontrado";
    if (subcodigo === 2534025) return "comentario_nao_elegivel";
    if (subcodigo === 2534066) return "comentario_recusado";
    // `privateReplyConsumed` NÃO é "já respondido": a chance pode ter sido
    // gasta por esta tentativa que falhou. O recibo diz exatamente isso.
    if (gasto) return "oportunidade_de_resposta_esgotada";
    if (statusHttp === 429) {
      return desfecho === "not_sent" ? "limite_do_provedor" : "resultado_incerto";
    }
    if (statusHttp !== null && statusHttp >= 500) return "resultado_incerto";
    return "falha_do_provedor";
  })();

  return {
    enviado: false,
    motivo,
    statusHttp,
    retryAfterSeconds: segundosDeRetryAfter(retryAfter),
  };
}

/**
 * A conta do comentário e o seu estado. A sessão é lida SEMPRE com a
 * organização e o provedor na consulta: service role bypassa RLS, e o id da
 * sessão vem de um payload — sem o filtro, um id de outra empresa seria aceito.
 */
async function lerSessao(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<
  | { ok: true; accountId: string }
  | { ok: false; motivo: MotivoDaRespostaPrivada }
> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, provider, status, archived_at, metadata, zernio_account_id")
    .eq("organization_id", organizationId)
    .eq("id", channelSessionId)
    .eq("provider", PROVIDER)
    .maybeSingle();

  if (error) return { ok: false, motivo: "canal_indisponivel" };
  if (!data) return { ok: false, motivo: "canal_nao_encontrado" };

  const linha = data as {
    status?: string | null;
    archived_at?: string | null;
    metadata?: unknown;
    zernio_account_id?: string | null;
  };
  if (linha.archived_at) return { ok: false, motivo: "conta_arquivada" };
  if (canalDesativado(linha.metadata)) return { ok: false, motivo: "canal_desativado" };
  if (linha.status !== "WORKING") return { ok: false, motivo: "canal_inativo" };

  const accountId = texto(linha.zernio_account_id);
  if (!accountId) return { ok: false, motivo: "conta_social_sem_chave" };
  return { ok: true, accountId };
}

/**
 * Envia a resposta privada. Não lança: todo desfecho vira `Resultado`.
 *
 * O executor já conferiu o comentário, a janela e o contato. Aqui a pergunta é
 * só "esta sessão ainda pode falar, com qual conta, e o que o provedor
 * respondeu?".
 */
export async function enviarRespostaPrivadaComentario(
  admin: SupabaseClient,
  entrada: EntradaDaRespostaPrivada,
): Promise<ResultadoDaRespostaPrivada> {
  const sessao = await lerSessao(admin, entrada.organizationId, entrada.channelSessionId);
  if (!sessao.ok) {
    return {
      enviado: false,
      motivo: sessao.motivo,
      statusHttp: null,
      retryAfterSeconds: null,
    };
  }

  let credenciais: Awaited<ReturnType<typeof zernioCredsForAccountId>>;
  try {
    credenciais = await zernioCredsForAccountId(admin, {
      organizationId: entrada.organizationId,
      accountId: sessao.accountId,
    });
  } catch {
    return {
      enviado: false,
      motivo: "canal_indisponivel",
      statusHttp: null,
      retryAfterSeconds: null,
    };
  }
  if (!credenciais) {
    return {
      enviado: false,
      motivo: "conta_social_sem_chave",
      statusHttp: null,
      retryAfterSeconds: null,
    };
  }

  const url = `${zernioBaseUrl()}/v1/inbox/comments/${encodeURIComponent(
    entrada.postId,
  )}/${encodeURIComponent(entrada.commentId)}/private-reply`;

  let resposta: Response;
  try {
    resposta = await fetch(url, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${credenciais.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ accountId: sessao.accountId, message: entrada.message }),
    });
  } catch (erro) {
    // Timeout/rede depois de o pedido sair: não dá para afirmar que não chegou.
    // O desfecho honesto é "incerto", e a automação não reenvia sozinha.
    logger.warn("[social] resposta privada ao comentario sem resposta", {
      organization_id: entrada.organizationId,
      comment_id: entrada.commentId,
      erro: erro instanceof Error ? erro.name : "Error",
    });
    return {
      enviado: false,
      motivo: "resultado_incerto",
      statusHttp: null,
      retryAfterSeconds: null,
    };
  }

  const retryAfter = resposta.headers.get("retry-after");
  let corpo: unknown = null;
  try {
    corpo = await resposta.json();
  } catch {
    corpo = null;
  }

  if (resposta.ok) {
    const raiz = obj(corpo);
    // 2xx com `success: false` não é sucesso: é o provedor dizendo "não" num
    // envelope de 200. Sem esta leitura, a ação diria "enviado" para uma recusa.
    if (raiz?.success === false) {
      return recusa(corpo, resposta.status, retryAfter, entrada);
    }
    // O contrato de SUCESSO do provedor é `status: "success"` + `messageId`.
    // Corpo vazio, JSON cortado no meio ou envelope sem esses campos não
    // confirma que a DM saiu; chamar isso de sucesso deixaria um recibo verde
    // para um envio que ninguém sabe se aconteceu. E "não sei" nunca reenvia
    // sozinho.
    const status = texto(raiz?.status);
    const messageId = texto(raiz?.message_id) ?? texto(raiz?.messageId);
    if (status !== "success" || !messageId) {
      logger.warn("[social] resposta privada ao comentario sem confirmacao", {
        organization_id: entrada.organizationId,
        comment_id: entrada.commentId,
        http_status: resposta.status,
      });
      return {
        enviado: false,
        motivo: "resultado_incerto",
        statusHttp: resposta.status,
        retryAfterSeconds: segundosDeRetryAfter(retryAfter),
      };
    }
    return { enviado: true, messageId };
  }

  return recusa(corpo, resposta.status, retryAfter, entrada);
}
