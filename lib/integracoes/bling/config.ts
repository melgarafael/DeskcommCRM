/**
 * Constantes do conector Bling (API v3) — issue #5217.
 *
 * ─── Por que o conector mora em `lib/integracoes/` e não no núcleo ───────────
 *
 * O núcleo do catálogo já tem a PORTA genérica: um feed JSON/CSV que o cron
 * `catalog-feed-sync` busca e entrega a `planejarRodada`/`aplicarPlano`. O ERP
 * da revenda é uma FONTE dessa mesma porta; o conector só traduz a resposta do
 * Bling para os campos do feed e guarda as credenciais cifradas. Nada aqui
 * conhece tela, agente ou tabela de conversa.
 *
 * ─── O id externo é prefixado ────────────────────────────────────────────────
 *
 * `catalog_products.id_externo` tem índice único por organização e é
 * compartilhado com o feed. O id do produto no Bling é um número pequeno, que
 * poderia colidir com o SKU de um feed (`8842`); o prefixo `bling:` mantém as
 * duas identidades separadas e deixa o casamento estável mesmo se a revenda
 * trocar o SKU na tela do ERP.
 */
import { PREFIXO_DO_ID_EXTERNO_DO_BLING } from "@/lib/catalogo/prefixos";

export const BLING_API_BASE = "https://api.bling.com.br/Api/v3";

/** Tela de autorização do aplicativo (OAuth 2.0, authorization code). */
export const BLING_AUTORIZACAO_URL = "https://www.bling.com.br/Api/v3/oauth/authorize";

/** Troca do `code` e renovação por `refresh_token` usam o mesmo endpoint. */
export const BLING_TOKEN_URL = `${BLING_API_BASE}/oauth/token`;

export const BLING_PRODUTOS_URL = `${BLING_API_BASE}/produtos`;

/** Prefixo do `id_externo` — ver comentário do topo e `lib/catalogo/prefixos.ts`. */
export const BLING_PREFIXO_DO_ID_EXTERNO = PREFIXO_DO_ID_EXTERNO_DO_BLING;

/**
 * O Bling devolve `expires_in: 21600` (6 h). O padrão só vale quando a resposta
 * vier sem o campo; um token de 6 h tratado como eterno só falharia na primeira
 * chamada depois de vencer, longe da causa.
 */
export const BLING_VALIDADE_PADRAO_DO_TOKEN_S = 21_600;

/** Renova um pouco antes de vencer para a chamada não sair com token vencido no caminho. */
export const BLING_MARGEM_DE_RENOVACAO_MS = 5 * 60_000;

export const BLING_LIMITE_DE_PRODUTOS_POR_PAGINA = 100;

/**
 * Teto de páginas por rodada (20 mil produtos com o limite padrão). Passar
 * disso é ERRO, não truncamento: a lista cortada faria o planejador achar que
 * o resto saiu do estoque e desativaria o catálogo inteiro.
 */
export const BLING_MAXIMO_DE_PAGINAS = 200;

/** O teto de conexões por batida — uma por organização. */
export const BLING_MAXIMO_DE_CONEXOES_POR_BATIDA = 200;

/**
 * Tipo mínimo do `fetch` que o conector usa — injetável no teste com API falsa,
 * sem depender de `vi.stubGlobal` para cada cenário.
 */
export type BuscaHttp = (url: string, init?: RequestInit) => Promise<Response>;

export const buscaHttpPadrao: BuscaHttp = (url, init) => fetch(url, init);

/** Mensagem curta de um erro desconhecido, para log e `ultimo_erro`. */
export function mensagemDeErro(erro: unknown): string {
  if (erro instanceof Error) return erro.message;
  return String(erro);
}
