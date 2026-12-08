/**
 * O `fbc` — a identidade de clique que a Meta casa quando o anúncio levou a uma
 * PÁGINA (e não a uma conversa, que é o caso do `ctwa_clid`).
 *
 * Módulo puro e sem import de propósito: é lido pela captura do formulário
 * (`lib/webhooks/inbound.ts`), pela estampa da origem da página
 * (`lib/leads/origem-do-site.ts`) e pela leitura de atribuição
 * (`lib/conversoes/leitura-da-atribuicao.ts`). Três cópias da mesma montagem
 * divergiriam no dia em que só uma ganhasse uma correção.
 *
 * ─── O formato, pela documentação da Conversions API ────────────────────────
 *
 * `fb.<subdomainIndex>.<creationTime>.<fbclid>`:
 *
 *   - `subdomainIndex` é `1` quando o valor é montado no servidor, sem cookie
 *     `_fbc` gravado;
 *   - `creationTime` é o instante, em milissegundos, em que o `fbclid` foi
 *     visto PELA PRIMEIRA VEZ — não o da conversão, que pode ser dias depois;
 *   - o `fbclid` entra exatamente como chegou: é sensível a maiúsculas, e
 *     qualquer alteração (caixa, corte) faz dele outro clique.
 *
 * O `fbc` viaja SEM hash. Quem o envia não pode passá-lo por `toLowerCase`.
 */

/** Teto de um `fbclid` inteiro: o mesmo dos ids de clique do Google na captura. */
export const TAMANHO_MAXIMO_DO_FBCLID = 512;

/** Teto do número aleatório do `_fbp` (mesma ordem de grandeza dos IDs decimais). */
export const TAMANHO_MAXIMO_DO_ALEATORIO_FBP = 30;

/**
 * Lista fechada dos cookies do Pixel da Meta aceitos no clique da página (#5391).
 *
 * Fica fora de `CHAVES_DE_UTM` de propósito: `_fbc` e `_fbp` são identidade de
 * navegador, não rótulo de campanha nem campo do `[dk1:]`. A mesma lista governa
 * a escrita em `meta_ads_click_refs.query_raw`, a leitura no casamento e a estampa.
 */
export const CHAVES_DE_COOKIES_DA_META = ["fbc", "fbp"] as const;

export type CookiesDoPixelMeta = Partial<
  Record<(typeof CHAVES_DE_COOKIES_DA_META)[number], string>
>;

/**
 * Até a #5190, o script do site e o servidor cortavam o `fbclid` em 200
 * caracteres, como se fosse um rótulo de campanha. Um `fbclid` com EXATAMENTE
 * este tamanho pode ser um corte — de dado antigo, ou de uma página que ainda
 * serve o script antigo em cache —, e de um corte não se monta `fbc`.
 */
export const CORTE_ANTIGO_DO_FBCLID = 200;

const RE_DO_FBCLID = new RegExp(`^[A-Za-z0-9._~-]{1,${TAMANHO_MAXIMO_DO_FBCLID}}$`);
const RE_DO_FBC = new RegExp(
  `^fb\\.[0-9]\\.[0-9]{10,13}\\.([A-Za-z0-9._~-]{1,${TAMANHO_MAXIMO_DO_FBCLID}})$`,
);
const RE_DO_FBP = new RegExp(
  `^fb\\.[0-9]\\.[0-9]{10,13}\\.[0-9]{1,${TAMANHO_MAXIMO_DO_ALEATORIO_FBP}}$`,
);

/**
 * O `fbclid` inteiro e bem formado, ou `null`.
 *
 * Identificador de clique não é rótulo: o que passa do teto é RECUSADO, nunca
 * cortado. Um `fbclid` cortado continua parecendo válido e não casa com clique
 * nenhum — pior que não ter.
 */
export function fbclidInteiro(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  return RE_DO_FBCLID.test(limpo) ? limpo : null;
}

/**
 * Cookie `_fbc` válido (`fb.<dígito>.<10 a 13 dígitos>.<fbclid até 512>`), ou `null`.
 * Preserva caixa e nunca corta: valor inválido é descartado em silêncio.
 */
export function fbcValido(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  return RE_DO_FBC.test(limpo) ? limpo : null;
}

/**
 * A cauda do `_fbc` (tudo o que vem depois do terceiro ponto), ou `null`.
 * Usa a mesma regex do validador para preservar pontos dentro do próprio `fbclid`.
 */
export function fbclidDoFbc(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  return RE_DO_FBC.exec(valor.trim())?.[1] ?? null;
}

/**
 * Cookie `_fbp` válido (`fb.<dígito>.<10 a 13 dígitos>.<números>`), ou `null`.
 * Nunca corta: valor inválido é descartado em silêncio.
 */
export function fbpValido(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  return RE_DO_FBP.test(limpo) ? limpo : null;
}

/**
 * Mesma projeção fechada no clique, na leitura do recibo e na estampa: só
 * atravessam `fbc` e `fbp` válidos; nunca espalha `query_raw`.
 */
export function normalizarCookiesDoPixel(carga: unknown): CookiesDoPixelMeta {
  if (!carga || typeof carga !== "object" || Array.isArray(carga)) return {};
  const entrada = Object.fromEntries(
    Object.entries(carga).map(([chave, valor]) => [chave.trim().toLowerCase(), valor]),
  );
  for (const chave of CHAVES_DE_COOKIES_DA_META) {
    if (Object.hasOwn(carga, chave)) entrada[chave] = (carga as Record<string, unknown>)[chave];
  }
  const resultado: CookiesDoPixelMeta = {};
  const fbc = fbcValido(entrada.fbc);
  if (fbc) resultado.fbc = fbc;
  const fbp = fbpValido(entrada.fbp);
  if (fbp) resultado.fbp = fbp;
  return resultado;
}

/** `fb.1.<instante em ms>.<clique>`. Quem chama responde pelo instante. */
export function fbcAPartirDoFbclid(fbclid: string, vistoEmMs: number): string {
  return `fb.1.${vistoEmMs}.${fbclid}`;
}

/**
 * O `fbc` de quem clicou num anúncio e chegou pela página — ou `null`.
 *
 * `vistoEm` é quando o servidor viu o `fbclid` pela primeira vez: o
 * `created_at` do clique gravado pelo link, ou a leitura do código na mensagem
 * quando não há clique gravado. Sem instante legível não há `fbc`: inventar
 * uma data seria atribuir o clique a um momento que ninguém mediu.
 */
export function fbcDoCliqueDaPagina(
  fbclid: unknown,
  vistoEm: string | null | undefined,
): string | null {
  const clique = fbclidInteiro(fbclid);
  if (!clique || clique.length === CORTE_ANTIGO_DO_FBCLID) return null;
  const vistoEmMs = Date.parse(vistoEm ?? "");
  if (Number.isNaN(vistoEmMs)) return null;
  return fbcAPartirDoFbclid(clique, vistoEmMs);
}
