/**
 * Cliente da API de produtos do Bling (v3) + tradução para os registros do feed
 * do catálogo — issue #5217.
 *
 * Endpoint: `GET /Api/v3/produtos?pagina=N&limite=100`, `Authorization: Bearer`.
 * A resposta é `{ data: [...] }`; a paginação termina quando a página vem com
 * menos itens que o limite (ou vazia).
 *
 * ─── O que o conector aproveita do feed ────────────────────────────────────
 *
 * O Bling devolve `preco` (número), `estoque.saldoVirtualTotal` (saldo em
 * estoque, já considerando reservas) e `codigo` (SKU). O conector traduz para
 * as chaves que `planejarRodada` já entende: `id_externo` (prefixado `bling:`),
 * `nome`, `preco`, `descricao` e `quantidade`. A regra de casar, criar,
 * atualizar e desativar continua sendo a do feed — uma só, testada em outro
 * lugar.
 *
 * ─── Erro de token é ERRO, não lista vazia ──────────────────────────────────
 *
 * Um 401 devolvido como `{ produtos: [] }` faria a rodada de desativação
 * enxergar "a origem não tem mais nada" e desativar o catálogo inteiro. Por
 * isso `listarProdutosDoBling` separa `erroDeToken` e qualquer falha interrompe
 * a rodada antes de tocar no catálogo (`sincronizar.ts`).
 */
import {
  BLING_LIMITE_DE_PRODUTOS_POR_PAGINA,
  BLING_MAXIMO_DE_PAGINAS,
  BLING_PREFIXO_DO_ID_EXTERNO,
  BLING_PRODUTOS_URL,
  buscaHttpPadrao,
  mensagemDeErro,
  type BuscaHttp,
} from "./config";

export interface ProdutoDoBling {
  id?: number | string | null;
  codigo?: string | null;
  nome?: string | null;
  preco?: number | string | null;
  descricao?: string | null;
  estoque?: { saldoVirtualTotal?: number | string | null } | null;
}

export type ListaDoBling =
  | { ok: true; produtos: ProdutoDoBling[] }
  | { ok: false; erroDeToken: boolean; motivo: string; status?: number };

function textoDe(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  if (typeof valor === "object") return "";
  return String(valor).replace(/\s+/g, " ").trim();
}

/** Mensagem curta de erro do Bling (`{ error: { type, message } }`), sem corpo cru. */
function motivoDoCorpo(texto: string): string {
  if (texto.trim() === "") return "";
  try {
    const corpo = JSON.parse(texto) as Record<string, unknown>;
    const erro = corpo.error;
    if (erro !== null && typeof erro === "object" && !Array.isArray(erro)) {
      const obj = erro as Record<string, unknown>;
      return [textoDe(obj.type), textoDe(obj.message)].filter(Boolean).join(": ").slice(0, 200);
    }
    return textoDe(erro).slice(0, 200);
  } catch {
    return "";
  }
}

/**
 * A identidade do produto para o catálogo: sempre prefixada. Sem `id` (resposta
 * parcial), cai no SKU — ainda prefixado com `bling:sku:` para não disputar o
 * espaço de um feed que use o mesmo texto.
 */
export function idExternoDoProduto(produto: ProdutoDoBling): string | null {
  const id = textoDe(produto.id);
  if (id !== "") return `${BLING_PREFIXO_DO_ID_EXTERNO}${id}`;
  const sku = textoDe(produto.codigo);
  if (sku !== "") return `${BLING_PREFIXO_DO_ID_EXTERNO}sku:${sku}`;
  return null;
}

/** `preco` em texto que `precoParaCentavos` lê sem inventar centavos. */
function precoDoProduto(produto: ProdutoDoBling): string | null {
  if (typeof produto.preco === "number" && Number.isFinite(produto.preco)) {
    return produto.preco.toFixed(2);
  }
  const texto = textoDe(produto.preco);
  return texto === "" ? null : texto;
}

/**
 * `saldoVirtualTotal` é o saldo disponível para venda (físico menos reservado).
 * Saldo negativo (venda a descoberto no ERP) vira 0: o catálogo tem CHECK de
 * quantidade não negativa, e um número recusado deixaria o preço sem atualizar.
 * Ausente = `null`, e o planejador entende "a origem não falou do estoque".
 */
export function quantidadeDoEstoque(produto: ProdutoDoBling): number | null {
  const bruto = produto.estoque?.saldoVirtualTotal;
  if (typeof bruto === "number" && Number.isFinite(bruto)) {
    return Math.max(0, Math.trunc(bruto));
  }
  const texto = textoDe(bruto);
  if (texto === "") return null;
  const normalizado = texto.replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(normalizado)) return null;
  const numero = Number(normalizado);
  if (!Number.isFinite(numero)) return null;
  return Math.max(0, Math.trunc(numero));
}

/**
 * Traduz os produtos do Bling para os registros que `planejarRodada` lê.
 *
 * Fotos ficam de fora nesta fatia: `imagemURL` do Bling exigiria baixar e
 * guardar no bucket pelo mesmo caminho das fotos do feed, e misturar as duas
 * origens sem revisão mudaria o comportamento de quem já usa foto por URL.
 * Produto sem foto no Bling mantém a foto que a tela tiver gravado.
 */
export function registrosDoFeedBling(
  produtos: readonly ProdutoDoBling[],
): Record<string, unknown>[] {
  return produtos.map((produto) => {
    const registro: Record<string, unknown> = {};
    const idExterno = idExternoDoProduto(produto);
    if (idExterno !== null) registro.id_externo = idExterno;
    const nome = textoDe(produto.nome);
    if (nome !== "") registro.nome = nome;
    const preco = precoDoProduto(produto);
    if (preco !== null) registro.preco = preco;
    const descricao = textoDe(produto.descricao);
    if (descricao !== "") registro.descricao = descricao;
    const quantidade = quantidadeDoEstoque(produto);
    if (quantidade !== null) registro.quantidade = quantidade;
    return registro;
  });
}

export interface OpcoesDaListaDeProdutos {
  accessToken: string;
  fetchImpl?: BuscaHttp;
  limite?: number;
  maximoDePaginas?: number;
}

/**
 * Busca TODAS as páginas de produtos do Bling.
 *
 * Falhar fechado: se a paginação passar do teto, devolve erro em vez de lista
 * parcial — lista parcial pareceria "esses produtos saíram do estoque" e a
 * trava de desativação decidiria se o catálogo inteiro sobrevive.
 */
export async function listarProdutosDoBling(
  opcoes: OpcoesDaListaDeProdutos,
): Promise<ListaDoBling> {
  const accessToken = opcoes.accessToken.trim();
  if (accessToken === "") {
    return { ok: false, erroDeToken: true, motivo: "sem token de acesso do Bling" };
  }
  const fetchImpl = opcoes.fetchImpl ?? buscaHttpPadrao;
  const limite = opcoes.limite ?? BLING_LIMITE_DE_PRODUTOS_POR_PAGINA;
  const maximoDePaginas = opcoes.maximoDePaginas ?? BLING_MAXIMO_DE_PAGINAS;
  const produtos: ProdutoDoBling[] = [];

  for (let pagina = 1; pagina <= maximoDePaginas; pagina += 1) {
    const url = `${BLING_PRODUTOS_URL}?pagina=${pagina}&limite=${limite}`;
    let resposta: Response;
    try {
      resposta = await fetchImpl(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
        cache: "no-store",
      });
    } catch (erro) {
      return {
        ok: false,
        erroDeToken: false,
        motivo: `falha de rede ao ler os produtos do Bling: ${mensagemDeErro(erro).slice(0, 200)}`,
      };
    }

    const texto = await resposta.text().catch(() => "");
    if (resposta.status === 401) {
      return {
        ok: false,
        erroDeToken: true,
        status: 401,
        motivo: "o Bling recusou o token de acesso (401)",
      };
    }
    if (!resposta.ok) {
      const detalhe = motivoDoCorpo(texto);
      return {
        ok: false,
        erroDeToken: false,
        status: resposta.status,
        motivo: `API do Bling respondeu ${resposta.status}${detalhe ? `: ${detalhe}` : ""}`,
      };
    }

    let corpo: unknown;
    try {
      corpo = JSON.parse(texto);
    } catch {
      return {
        ok: false,
        erroDeToken: false,
        motivo: "a resposta de produtos do Bling não é JSON válido",
      };
    }
    const dados =
      corpo !== null && typeof corpo === "object" && !Array.isArray(corpo)
        ? (corpo as Record<string, unknown>).data
        : undefined;
    if (!Array.isArray(dados)) {
      return {
        ok: false,
        erroDeToken: false,
        motivo: "a resposta de produtos do Bling não trouxe a lista `data`",
      };
    }

    for (const item of dados) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        produtos.push(item as ProdutoDoBling);
      }
    }

    if (dados.length < limite) return { ok: true, produtos };
  }

  return {
    ok: false,
    erroDeToken: false,
    motivo:
      `a lista de produtos do Bling passou do teto de ${maximoDePaginas} páginas — ` +
      "a rodada foi recusada para não desativar o resto do catálogo",
  };
}
