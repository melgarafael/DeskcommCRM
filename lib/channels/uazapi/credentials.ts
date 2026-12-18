/**
 * Credencial do provedor hospedado de QR (#4917, fatia F1).
 *
 * Nesta fatia a conta é DA INSTALAÇÃO, como o primeiro recorte do `zernio`:
 * `UAZAPI_SERVER_URL` e `UAZAPI_TOKEN` chegam pelo ambiente. A F2 da issue move
 * Server URL e token para credenciais cifradas por sessão/organização; até lá o
 * token NÃO aparece em resposta, log ou mensagem de erro — só no cabeçalho da
 * chamada ao provedor.
 */
export interface UazapiCredentials {
  /** Base sem barra final, ex.: `https://api.uazapi.com`. */
  baseUrl: string;
  /** Token da instância/instalação. Nunca entra em log nem em URL. */
  token: string;
}

/** Tamanho mínimo aceito para um token de teste/instância — não é segredo curto. */
const MIN_TOKEN_LEN = 8;

function baseUrlValida(bruta: string): string | null {
  let url: URL;
  try {
    url = new URL(bruta.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * Lê a credencial do ambiente. Devolve `null` quando falta o token ou a URL, ou
 * quando a URL não é http(s) — falhar fechado é melhor que chamar um host
 * arbitrário com o token da instalação no cabeçalho.
 */
export function credenciaisUazapiDoAmbiente(): UazapiCredentials | null {
  const token = process.env.UAZAPI_TOKEN?.trim() ?? "";
  if (token.length < MIN_TOKEN_LEN) return null;
  const bruta = process.env.UAZAPI_SERVER_URL ?? process.env.UAZAPI_API_BASE_URL ?? "";
  if (!bruta.trim()) return null;
  const baseUrl = baseUrlValida(bruta);
  if (!baseUrl) return null;
  return { baseUrl, token };
}
