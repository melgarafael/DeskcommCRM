/**
 * A receita `woocommerce-produtos` respondida pela API da loja.
 *
 * Mesma busca e mesmas colunas da versão em SQL (`receitas/woocommerce.ts`), para
 * o agente não precisar saber por onde a loja está ligada. A API traz a mais a
 * QUANTIDADE em estoque e as VARIAÇÕES (tamanho, cor), cada uma com o seu preço e
 * o seu estoque: num produto variável, o preço do produto é só o menor deles.
 */
import { VARIACOES_NAO_LIDAS, type PARAMETROS_DA_BUSCA_WOOCOMMERCE } from "../../receitas/woocommerce";
import type { z } from "zod";

import type { LeitorDaLoja } from "./cliente";

type Busca = z.output<typeof PARAMETROS_DA_BUSCA_WOOCOMMERCE>;

const CAMPOS_DO_PRODUTO = "id,parent_id,name,type,price,sku,stock_status,stock_quantity,permalink";
const CAMPOS_DA_VARIACAO = "id,sku,price,stock_status,stock_quantity,attributes";
const MAX_VARIACOES = 30;
/** O teto de itens por página da API do WooCommerce. */
const MAX_POR_PAGINA = 100;
/** Pedidos de variação ao mesmo tempo: hospedagem compartilhada derruba rajada. */
const VARIACOES_EM_PARALELO = 4;

const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const numero = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** "Camisetas" também acha "camiseta": o plural em `s` sai, como na receita em SQL. */
function termoDaApi(termo: string): string {
  return termo
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => (p.length > 3 && /s$/i.test(p) ? p.slice(0, -1) : p))
    .join(" ");
}

function descreverVariacao(v: Record<string, unknown>): string {
  const atributos = (Array.isArray(v.attributes) ? v.attributes : []) as Record<string, unknown>[];
  const nome =
    atributos.map((a) => `${texto(a?.name) ?? "?"}: ${texto(a?.option) ?? "qualquer"}`).join(", ") || `#${String(v.id)}`;
  const quantidade = numero(v.stock_quantity);
  return [
    nome,
    `preco=${texto(v.price) ?? "sem preço"}`,
    `estoque=${texto(v.stock_status) ?? "?"}`,
    ...(quantidade === null ? [] : [`quantidade=${quantidade}`]),
    ...(texto(v.sku) ? [`sku=${texto(v.sku)}`] : []),
  ].join(" | ");
}

async function variacoesDe(ler: LeitorDaLoja, id: unknown): Promise<string> {
  try {
    const { itens, total } = await ler(`products/${Number(id)}/variations`, {
      status: "publish",
      per_page: String(MAX_VARIACOES),
      _fields: CAMPOS_DA_VARIACAO,
    });
    const faltam = total - itens.length;
    return [...itens.map(descreverVariacao), ...(faltam > 0 ? [`e mais ${faltam}`] : [])].join("; ");
  } catch {
    // O produto continua valendo; o que não se sabe é dito, nunca omitido.
    return VARIACOES_NAO_LIDAS;
  }
}

export const COLUNAS_DO_PRODUTO = ["id", "titulo", "preco", "sku", "estoque", "quantidade", "variacoes", "link"];

export async function buscarProdutos(
  ler: LeitorDaLoja,
  busca: Busca,
  limite: number,
  idDoItem?: string,
): Promise<{ colunas: string[]; linhas: Record<string, unknown>[] }> {
  const termos = busca.termos ?? [];
  const colunas = termos.length > 0 ? [...COLUNAS_DO_PRODUTO, "termo"] : COLUNAS_DO_PRODUTO;
  if (idDoItem !== undefined && !/^\d{1,18}$/.test(idDoItem)) return { colunas, linhas: [] };

  const comum: Record<string, string> = {
    status: "publish",
    orderby: "id",
    order: busca.ordem === "recentes" ? "desc" : "asc",
    per_page: String(limite),
    _fields: CAMPOS_DO_PRODUTO,
    ...(idDoItem === undefined ? {} : { include: idDoItem }),
    ...(busca.preco_max === undefined ? {} : { max_price: String(busca.preco_max) }),
    ...(busca.so_em_estoque ? { stock_status: "instock" } : {}),
  };

  const ehVariacao = (p: Record<string, unknown>) => p.type === "variation";

  /**
   * Com `search_fields`, a loja devolve cada VARIAÇÃO como um item à parte: uma
   * camiseta de cinco tamanhos ocuparia o limite inteiro e esconderia os outros
   * produtos. A variação vira o produto dela, que já lista todas em `variacoes`.
   */
  const buscarSoProdutos = async (parametros: Record<string, string>): Promise<Record<string, unknown>[]> => {
    let { itens } = await ler("products", parametros);
    if (!itens.some(ehVariacao)) return itens;
    itens = (await ler("products", { ...parametros, per_page: String(MAX_POR_PAGINA) })).itens;
    const ids = [...new Set(itens.map((p) => Number(ehVariacao(p) ? p.parent_id : p.id)))].slice(0, limite);
    const porId = new Map(itens.filter((p) => !ehVariacao(p)).map((p) => [Number(p.id), p]));
    const faltam = ids.filter((id) => id > 0 && !porId.has(id));
    if (faltam.length > 0) {
      const pais = await ler("products", {
        status: "publish",
        include: faltam.join(","),
        per_page: String(faltam.length),
        _fields: CAMPOS_DO_PRODUTO,
      });
      for (const pai of pais.itens) porId.set(Number(pai.id), pai);
    }
    return ids.map((id) => porId.get(id)).filter((p) => p !== undefined);
  };

  const buscarTermo = async (termo: string) => {
    // Loja antiga ignora `search_fields` e procura em nome e textos; nela o SKU
    // só aparece pela busca exata, que é a segunda tentativa.
    const itens = await buscarSoProdutos({
      ...comum,
      search: termoDaApi(termo),
      search_fields: "name,sku,short_description",
    });
    return itens.length > 0 ? itens : buscarSoProdutos({ ...comum, sku: termo });
  };

  const blocos =
    termos.length > 0
      ? await Promise.all(termos.map(async (termo) => ({ termo, itens: await buscarTermo(termo) })))
      : [{ termo: undefined, itens: (await ler("products", comum)).itens }];

  const { preco_max: teto } = busca;
  const achados = blocos.flatMap(({ termo, itens }) =>
    itens
      // Produto sem preço não passa no filtro de preço, como na receita em SQL.
      .filter((p) => teto === undefined || (texto(p.price) !== null && Number(p.price) <= teto))
      .map((p) => ({ termo, p })),
  );
  // A conferência de um item só pergunta se ele existe: não paga pelas variações.
  const variaveis =
    idDoItem === undefined ? [...new Set(achados.filter(({ p }) => p.type === "variable").map(({ p }) => p.id))] : [];
  const variacoes = new Map<unknown, string>();
  for (let i = 0; i < variaveis.length; i += VARIACOES_EM_PARALELO) {
    await Promise.all(
      variaveis
        .slice(i, i + VARIACOES_EM_PARALELO)
        .map(async (id) => variacoes.set(id, await variacoesDe(ler, id))),
    );
  }

  return {
    colunas,
    linhas: achados.map(({ termo, p }) => ({
      id: p.id,
      titulo: texto(p.name),
      preco: texto(p.price),
      sku: texto(p.sku),
      estoque: texto(p.stock_status),
      quantidade: numero(p.stock_quantity),
      variacoes: variacoes.get(p.id) ?? null,
      link: texto(p.permalink),
      ...(termo === undefined ? {} : { termo }),
    })),
  };
}
