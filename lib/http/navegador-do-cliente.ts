/**
 * O `user-agent` de quem clicou — validado sem nunca cortar (#5391, fatia 4b).
 *
 * A coluna `meta_ads_click_refs.client_user_agent` exige tamanho entre 1 e 512
 * caracteres (CHECK no banco) e é enviada em claro no `user_data` da Meta. Um
 * cabeçalho corrompido, com caractere de controle, fora do ASCII ou maior que o
 * teto vira `null`: a linha do clique entra sem o navegador, em vez de gravar
 * lixo ou quebrar o INSERT.
 */

export const TAMANHO_MAXIMO_DO_NAVEGADOR = 512;

/** Só ASCII imprimível (`0x20` a `0x7E`): recusa controles e não-ASCII. */
const RE_ASCII_IMPRIMIVEL = /^[\x20-\x7E]+$/;

/**
 * Normaliza e valida um valor de `user-agent`.
 *
 * - Aceita apenas caracteres ASCII imprimíveis (`0x20`–`0x7E`);
 * - Aplica `trim()` e exige de 1 a 512 caracteres;
 * - Fora disso devolve `null` — nunca trunca.
 */
export function normalizarNavegadorDoCliente(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  if (!RE_ASCII_IMPRIMIVEL.test(valor)) return null;
  const limpo = valor.trim();
  if (limpo.length < 1 || limpo.length > TAMANHO_MAXIMO_DO_NAVEGADOR) return null;
  return limpo;
}

/** Lê e valida o cabeçalho `user-agent` da requisição. */
export function navegadorDoCliente(headers: Headers): string | null {
  return normalizarNavegadorDoCliente(headers.get("user-agent"));
}
