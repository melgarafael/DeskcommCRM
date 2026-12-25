/**
 * OAuth 2.0 do Bling (authorization code + refresh token) — issue #5217.
 *
 * Endpoints usados (API v3):
 *  - Autorização: `https://www.bling.com.br/Api/v3/oauth/authorize`
 *    (`response_type=code`, `client_id`, `state`; o `state` é CSRF e quem gera
 *    e confere é a rota que iniciar o fluxo — este módulo só monta a URL).
 *  - Token: `POST https://api.bling.com.br/Api/v3/oauth/token`, com
 *    `Authorization: Basic base64(client_id:client_secret)` e corpo
 *    `application/x-www-form-urlencoded`:
 *      `grant_type=authorization_code&code=…` ou
 *      `grant_type=refresh_token&refresh_token=…`.
 *
 * O Bling ROTACIONA o `refresh_token` a cada renovação; quando a resposta não
 * trouxer um novo, o anterior é preservado (perder o refresh token obrigaria a
 * revenda a autorizar o aplicativo de novo).
 *
 * Nenhum token é logado. A mensagem de erro carrega só o status e o
 * `type`/`message` que o Bling devolve — nunca o corpo cru, que pode ecoar
 * credencial em resposta de gateway mal configurado.
 */
import {
  BLING_AUTORIZACAO_URL,
  BLING_TOKEN_URL,
  BLING_VALIDADE_PADRAO_DO_TOKEN_S,
  buscaHttpPadrao,
  mensagemDeErro,
  type BuscaHttp,
} from "./config";

export interface TokensDoBling {
  accessToken: string;
  refreshToken: string | null;
  expiraEm: Date;
  escopo: string;
}

export type ResultadoDoToken =
  | { ok: true; tokens: TokensDoBling }
  | { ok: false; erroDeToken: true; motivo: string; status?: number };

export interface CredenciaisDoAplicativo {
  clientId: string;
  clientSecret: string;
  fetchImpl?: BuscaHttp;
  agora?: Date;
}

function textoDe(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  if (typeof valor === "object") return "";
  return String(valor).trim();
}

/** Extrai `error.type` / `error.message` (objeto) ou `error` / `error_description` (string). */
function motivoDoCorpo(texto: string): string {
  if (texto.trim() === "") return "";
  try {
    const corpo = JSON.parse(texto) as Record<string, unknown>;
    const erro = corpo.error;
    if (erro !== null && typeof erro === "object" && !Array.isArray(erro)) {
      const obj = erro as Record<string, unknown>;
      const mensagem = textoDe(obj.message);
      const tipo = textoDe(obj.type);
      return [tipo, mensagem].filter(Boolean).join(": ").slice(0, 200);
    }
    const partes = [textoDe(erro), textoDe(corpo.error_description)].filter(Boolean);
    return partes.join(": ").slice(0, 200);
  } catch {
    return "";
  }
}

/**
 * URL para a tela de autorização do Bling. O `state` é obrigatório aqui: quem
 * chama precisa ter guardado o mesmo valor para conferir no retorno (CSRF).
 */
export function urlDeAutorizacao(entrada: {
  clientId: string;
  state: string;
  redirectUri?: string;
}): string {
  const url = new URL(BLING_AUTORIZACAO_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", entrada.clientId);
  url.searchParams.set("state", entrada.state);
  if (entrada.redirectUri) url.searchParams.set("redirect_uri", entrada.redirectUri);
  return url.toString();
}

async function pedirToken(
  corpo: URLSearchParams,
  credenciais: CredenciaisDoAplicativo,
  refreshTokenAnterior: string | null,
): Promise<ResultadoDoToken> {
  const fetchImpl = credenciais.fetchImpl ?? buscaHttpPadrao;
  const agora = credenciais.agora ?? new Date();
  const basic = Buffer.from(`${credenciais.clientId}:${credenciais.clientSecret}`, "utf8").toString(
    "base64",
  );

  let resposta: Response;
  try {
    resposta = await fetchImpl(BLING_TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: corpo.toString(),
      cache: "no-store",
    });
  } catch (erro) {
    return {
      ok: false,
      erroDeToken: true,
      motivo: `falha de rede ao falar com o OAuth do Bling: ${mensagemDeErro(erro).slice(0, 200)}`,
    };
  }

  const texto = await resposta.text().catch(() => "");
  if (!resposta.ok) {
    const detalhe = motivoDoCorpo(texto);
    return {
      ok: false,
      erroDeToken: true,
      status: resposta.status,
      motivo: `OAuth do Bling respondeu ${resposta.status}${detalhe ? `: ${detalhe}` : ""}`,
    };
  }

  let bruto: Record<string, unknown>;
  try {
    const parseado = JSON.parse(texto) as unknown;
    if (parseado === null || typeof parseado !== "object" || Array.isArray(parseado)) {
      return { ok: false, erroDeToken: true, motivo: "resposta do OAuth do Bling sem objeto JSON" };
    }
    bruto = parseado as Record<string, unknown>;
  } catch {
    return { ok: false, erroDeToken: true, motivo: "resposta do OAuth do Bling não é JSON válido" };
  }

  const accessToken = textoDe(bruto.access_token);
  if (accessToken === "") {
    return {
      ok: false,
      erroDeToken: true,
      motivo: "resposta do OAuth do Bling sem access_token",
    };
  }

  const expiraEmS =
    typeof bruto.expires_in === "number" &&
    Number.isFinite(bruto.expires_in) &&
    bruto.expires_in > 0
      ? bruto.expires_in
      : BLING_VALIDADE_PADRAO_DO_TOKEN_S;
  const refreshToken = textoDe(bruto.refresh_token) || refreshTokenAnterior;

  return {
    ok: true,
    tokens: {
      accessToken,
      refreshToken: refreshToken === "" ? null : refreshToken,
      expiraEm: new Date(agora.getTime() + expiraEmS * 1000),
      escopo: textoDe(bruto.scope),
    },
  };
}

/** Troca o `code` do retorno da autorização pelos tokens de acesso e renovação. */
export async function trocarCodigoPorTokens(
  entrada: CredenciaisDoAplicativo & { codigo: string },
): Promise<ResultadoDoToken> {
  const codigo = entrada.codigo.trim();
  if (codigo === "") {
    return { ok: false, erroDeToken: true, motivo: "código de autorização do Bling vazio" };
  }
  if (entrada.clientId.trim() === "" || entrada.clientSecret === "") {
    return {
      ok: false,
      erroDeToken: true,
      motivo: "aplicativo do Bling sem client_id ou client_secret",
    };
  }
  const corpo = new URLSearchParams({
    grant_type: "authorization_code",
    code: codigo,
  });
  return pedirToken(corpo, entrada, null);
}

/** Renova o acesso com o `refresh_token`; o `refresh_token` novo substitui o antigo quando vier. */
export async function renovarTokens(
  entrada: CredenciaisDoAplicativo & { refreshToken: string },
): Promise<ResultadoDoToken> {
  const refreshToken = entrada.refreshToken.trim();
  if (refreshToken === "") {
    return { ok: false, erroDeToken: true, motivo: "refresh_token do Bling vazio" };
  }
  if (entrada.clientId.trim() === "" || entrada.clientSecret === "") {
    return {
      ok: false,
      erroDeToken: true,
      motivo: "aplicativo do Bling sem client_id ou client_secret",
    };
  }
  const corpo = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  return pedirToken(corpo, entrada, refreshToken);
}
