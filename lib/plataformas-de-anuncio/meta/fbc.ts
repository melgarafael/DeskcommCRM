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

/**
 * Até a #5190, o script do site e o servidor cortavam o `fbclid` em 200
 * caracteres, como se fosse um rótulo de campanha. Um `fbclid` com EXATAMENTE
 * este tamanho pode ser um corte — de dado antigo, ou de uma página que ainda
 * serve o script antigo em cache —, e de um corte não se monta `fbc`.
 */
export const CORTE_ANTIGO_DO_FBCLID = 200;

const RE_DO_FBCLID = new RegExp(`^[A-Za-z0-9._~-]{1,${TAMANHO_MAXIMO_DO_FBCLID}}$`);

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
