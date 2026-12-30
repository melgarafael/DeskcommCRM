/**
 * A API v2 do provedor intermediado — o transporte, sem regra de negócio.
 *
 * ─── Por que existe ─────────────────────────────────────────────────────────
 *
 * Desde 07/12/2026 o provedor só acrescenta recurso na v2, e a v1 perde suporte
 * em 07/03/2027 (continua respondendo, mas defeito nela não é mais corrigido).
 * Este módulo concentra o que a v2 mudou para quem chama, para que cada chamada
 * migrada não reaprenda as quatro diferenças:
 *
 *   1. **Endereço.** `https://api.zernio.com/v2`, não `https://zernio.com/api/v1`.
 *      A mesma chave e o mesmo `Authorization: Bearer`.
 *   2. **Erro num corpo só**: `error.{code, type, message, param, retryable,
 *      requestId, details}`. A recusa da Meta, que na v1 vinha na RAIZ
 *      (`platformError`), vem em `error.details.platformError`.
 *   3. **`Idempotency-Key` obrigatória** em algumas escritas (o envio de
 *      mensagem, criar transmissão, criar modelo). Sem ela a chamada é recusada.
 *   4. **Campo desconhecido é recusado** (400 `unknown_field`) — a v1 ignorava.
 *
 * ─── O que este módulo NÃO decide ───────────────────────────────────────────
 *
 * O texto de erro que o resto do sistema lê (`zernio_send_failed: …`,
 * `zernio_throttled: …`, `[plataforma:NNN]`) é de cada chamador: é contrato com a
 * tela e com a campanha (`../erro-da-plataforma.ts`), e mudar a versão da API
 * não pode mudar o que a pessoa lê. Aqui só se extrai o que a v2 diz, num
 * formato que deixa o chamador escrever o MESMO texto de antes.
 *
 * Puro I/O de transporte: não consulta banco, não conhece organização.
 */
import { randomUUID } from "node:crypto";

/** O padrão de `zernioBaseUrl()` — a base da v1, sem a versão. */
export const BASE_V1_PADRAO = "https://zernio.com/api";
/** Onde a v2 responde. A v1 morava num caminho do site; a v2 tem host próprio. */
export const BASE_V2_PADRAO = "https://api.zernio.com/v2";

/**
 * A base da v2 a partir da base que a credencial carrega.
 *
 * Sem `ZERNIO_API_BASE_URL`, a credencial traz a base padrão da v1 e a v2 vai
 * ao host próprio dela. Com a variável apontando para outro lugar (homologação,
 * ou o dublê dos testes), a v2 fica no MESMO lugar, em `/v2` — assim um único
 * knob continua levando as duas versões juntas, e quem já tem a variável no
 * `.env` não precisa acrescentar outra.
 */
export function baseDaV2(baseUrl: string | null | undefined): string {
  const base = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (base === "" || base === BASE_V1_PADRAO || ehDoProprioFornecedor(base)) return BASE_V2_PADRAO;
  return `${base}/v2`;
}

/**
 * Qualquer endereço do próprio fornecedor (`https://www.zernio.com/api`, o
 * padrão escrito à mão no `.env`…) é a v1 dele: a v2 mora no host próprio, e
 * `…/api/v2` não existe. Só o que aponta para FORA dele (homologação, dublê)
 * ganha o `/v2` no mesmo lugar.
 */
function ehDoProprioFornecedor(base: string): boolean {
  try {
    const host = new URL(base).hostname.toLowerCase();
    return host === "zernio.com" || host.endsWith(".zernio.com");
  } catch {
    return false;
  }
}

/** O que a v2 disse sobre uma recusa. Tudo `null` quando ela não disse. */
export interface ErroDaV2 {
  /** O código do provedor (`rate_limited`, `template_required`, `platform_api_error`…). */
  codigo: string | null;
  mensagem: string | null;
  /** `true` = o provedor diz que tentar de novo pode dar certo. */
  repetivel: boolean | null;
  requestId: string | null;
  /** O código da Meta, quando foi ela quem recusou (`131047`, `132000`…). */
  codigoDaPlataforma: string | null;
  /** Em que passo a recusa aconteceu (`template_lookup`…), quando a v2 diz. */
  fase: string | null;
}

type Bruto = Record<string, unknown>;

function obj(v: unknown): Bruto | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Bruto) : null;
}

function texto(v: unknown): string | null {
  if (typeof v === "string" && v.trim() !== "") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

export function erroDaV2(json: unknown): ErroDaV2 {
  const erro = obj(obj(json)?.error);
  const detalhes = obj(erro?.details);
  const daPlataforma = obj(detalhes?.platformError);
  return {
    codigo: texto(erro?.code),
    mensagem: texto(erro?.message),
    repetivel: typeof erro?.retryable === "boolean" ? erro.retryable : null,
    requestId: texto(erro?.requestId),
    codigoDaPlataforma: texto(daPlataforma?.code),
    fase: texto(detalhes?.phase),
  };
}

/**
 * `<code>: <message>` — a MESMA forma do `detalhe` que a v1 produzia
 * (`<code>: <error>`), para o texto gravado na mensagem não mudar de cara.
 */
export function detalheDoErro(erro: ErroDaV2, statusText: string): string {
  if (erro.codigo) return `${erro.codigo}: ${erro.mensagem ?? ""}`.trim();
  return erro.mensagem ?? statusText;
}

/** ` [plataforma:NNN]` quando a Meta recusou; vazio quando não. */
export function marcaDaPlataforma(erro: ErroDaV2): string {
  return erro.codigoDaPlataforma ? ` [plataforma:${erro.codigoDaPlataforma}]` : "";
}

export interface RespostaDaV2<T> {
  ok: boolean;
  status: number;
  statusText: string;
  json: T | null;
  /** Preenchido também no sucesso (tudo `null`) — quem lê não precisa testar. */
  erro: ErroDaV2;
  /** Um cabeçalho da resposta (`retry-after`, `location`…), ou `null`. */
  cabecalho(nome: string): string | null;
}

export interface CredencialDaV2 {
  apiKey: string;
  baseUrl: string;
}

export interface OpcoesDaChamada {
  corpo?: unknown;
  consulta?: Record<string, string | number | null | undefined>;
  /**
   * Manda `Idempotency-Key` NOVA a cada chamada. É o que a v2 exige no envio de
   * mensagem e nas escritas que criam recurso. Nova a cada chamada (e não
   * derivada da mensagem) de propósito: a mesma chave devolve a PRIMEIRA
   * resposta, e uma recusa guardada faria a nova tentativa que a pessoa pediu
   * repetir a recusa velha sem nem chegar à plataforma.
   */
  idempotente?: boolean;
  /** Teto de espera. Sem ele, um provedor que pendura a conexão pendura quem chama. */
  tempoLimiteMs?: number;
}

/**
 * Uma chamada à v2. Lança SÓ quando não houve resposta (rede, teto de espera):
 * resposta de erro volta como `ok: false`, com `erro` lido, porque cada chamador
 * transforma a recusa no seu próprio texto.
 */
export async function chamarV2<T = Bruto>(
  credencial: CredencialDaV2,
  metodo: "GET" | "POST" | "PATCH" | "DELETE",
  caminho: string,
  opcoes: OpcoesDaChamada = {},
): Promise<RespostaDaV2<T>> {
  const url = new URL(`${baseDaV2(credencial.baseUrl)}${caminho}`);
  for (const [k, v] of Object.entries(opcoes.consulta ?? {})) {
    if (v !== null && v !== undefined && `${v}` !== "") url.searchParams.set(k, String(v));
  }
  const comCorpo = opcoes.corpo !== undefined;
  const res = await fetch(url.toString(), {
    method: metodo,
    headers: {
      Authorization: `Bearer ${credencial.apiKey}`,
      ...(comCorpo ? { "Content-Type": "application/json" } : {}),
      ...(opcoes.idempotente ? { "Idempotency-Key": randomUUID() } : {}),
    },
    ...(comCorpo ? { body: JSON.stringify(opcoes.corpo) } : {}),
    ...(opcoes.tempoLimiteMs ? { signal: AbortSignal.timeout(opcoes.tempoLimiteMs) } : {}),
  });
  const json = (await res.json().catch(() => null)) as T | null;
  return {
    ok: res.ok,
    status: res.status,
    statusText: res.statusText ?? "",
    json: res.ok ? json : null,
    erro: res.ok ? erroDaV2(null) : erroDaV2(json),
    // `res.headers` pode faltar no dublê de teste; ausência é "não disse".
    cabecalho: (nome) => res.headers?.get?.(nome) ?? null,
  };
}

/** A página de uma lista da v2: `{ data, pagination: { nextCursor, hasMore } }`. */
export interface PaginaDaV2<T> {
  data: T[];
  pagination?: { nextCursor?: string | null; hasMore?: boolean };
}

/** O cursor da próxima página, ou `null` quando esta foi a última. */
export function proximoCursor(pagina: PaginaDaV2<unknown> | null): string | null {
  if (!pagina?.pagination?.hasMore) return null;
  return texto(pagina.pagination.nextCursor);
}
