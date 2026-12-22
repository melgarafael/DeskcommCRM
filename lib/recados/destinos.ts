/**
 * A lista FECHADA de destinos de um recado (desenho: C3).
 *
 * Compilada no produto de propósito: um destino novo exige uma versão nova, e o
 * diff que o acrescenta fica no histórico do produto — não no arquivo assinado,
 * que quem tem a chave muda. O link de um recado fora desta lista derruba o
 * recado inteiro.
 *
 * Cada host daqui também é declarado em `tests/unit/branding.test.ts`
 * (`HOSTS_DECLARADOS`, numa categoria fechada por nome), então um destino novo é
 * diff visível em dois lugares.
 */

/** A única tela interna para onde um recado pode levar. */
export const TELA_DE_ATUALIZACAO = "/app/settings/atualizacao";

/**
 * O repositório oficial. A raiz dele NÃO é destino: ela mostra o link de
 * parceiro do README. Só as páginas de versão e de aviso de segurança.
 */
export const REPOSITORIO_DO_PRODUTO = "/melgarafael/DeskcommCRM";

const CAMINHOS_DO_REPOSITORIO: readonly RegExp[] = [
  new RegExp(`^${REPOSITORIO_DO_PRODUTO}/releases/tag/v\\d+\\.\\d+\\.\\d+$`),
  new RegExp(`^${REPOSITORIO_DO_PRODUTO}/security/advisories/GHSA-[a-z0-9-]+$`),
];

const HOST_DO_REPOSITORIO = "github.com";

/** Hostname EXATO + começo de caminho, por segmento. */
export interface DestinoDeOportunidade {
  readonly host: string;
  /** Sem barra no fim: casa o próprio caminho e o que vier depois de `/`. */
  readonly caminho: string;
}

/**
 * Vazia: o endereço do primeiro parceiro ainda não existe (decisão D8). Uma
 * oportunidade sem `acao` é aceita; com `acao`, é descartada. Nunca um
 * hospedeiro genérico de formulário — nele qualquer pessoa publica qualquer
 * formulário.
 */
export const DESTINOS_DE_OPORTUNIDADE: readonly DestinoDeOportunidade[] = [];

const CHAVES_UTM = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]);
const VALOR_UTM = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * A forma exigida de toda URL externa. A URL tem de ser idêntica à sua forma
 * normalizada: assim o que foi assinado, o que foi comparado e o que vai no
 * `href` são a mesma string (e o homógrafo, que vira `xn--`, cai aqui).
 */
function urlExterna(texto: string): URL | null {
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    return null;
  }
  if (url.href !== texto) return null;
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (texto.includes("#")) return null;
  if (/%|\.\.|\/\//.test(url.pathname)) return null;
  for (const [chave, valor] of url.searchParams) {
    if (!CHAVES_UTM.has(chave) || !VALOR_UTM.test(valor)) return null;
  }
  return url;
}

export type TipoDoRecado = "aviso" | "oportunidade";
export type Gravidade = "normal" | "critico";

/**
 * O destino de um link, se ele cabe na lista do tipo do recado — o hostname, ou
 * o caminho da tela interna. `null` = fora da lista: o recado inteiro sai.
 */
export function destinoPermitido(
  tipo: TipoDoRecado,
  gravidade: Gravidade | null,
  url: string,
  oportunidades: readonly DestinoDeOportunidade[] = DESTINOS_DE_OPORTUNIDADE,
): string | null {
  if (tipo === "aviso") {
    if (url === TELA_DE_ATUALIZACAO) return TELA_DE_ATUALIZACAO;
    // Aviso crítico só leva a tela deste sistema.
    if (gravidade === "critico") return null;
    const externa = urlExterna(url);
    if (!externa || externa.hostname !== HOST_DO_REPOSITORIO) return null;
    return CAMINHOS_DO_REPOSITORIO.some((padrao) => padrao.test(externa.pathname)) ? externa.hostname : null;
  }
  const externa = urlExterna(url);
  if (!externa) return null;
  const casa = oportunidades.some(
    (d) =>
      externa.hostname === d.host &&
      (externa.pathname === d.caminho || externa.pathname.startsWith(`${d.caminho}/`)),
  );
  return casa ? externa.hostname : null;
}
