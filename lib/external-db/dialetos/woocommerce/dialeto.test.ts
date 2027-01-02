import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ fetch: vi.fn(), host: vi.fn() }));
vi.mock("@/lib/automation/outbound-fetch", () => ({ fetchNoEnderecoConferido: deps.fetch }));
vi.mock("../../guardas", () => ({ validarHostDeBanco: deps.host }));

import { executarReceitaPronta } from "../../receitas/executar";
import { RECEITA_WOOCOMMERCE_PRODUTOS, VARIACOES_NAO_LIDAS } from "../../receitas/woocommerce";
import type { ConexaoExterna } from "../../types";

import { criarDialetoDaLoja, testarLoja } from "./dialeto";
import { AVISO_LOJA_SEM_PRODUTOS, FRASE_DA_FALHA } from "./falhas";

const conexao = {
  host: "loja.exemplo",
  port: 443,
  database: "/shop",
  password: "ck_a:cs_b",
  maxResponseBytes: 30_000,
} as ConexaoExterna;

const camiseta = {
  id: 7,
  name: "Camiseta",
  type: "variable",
  price: "400",
  sku: "CAM",
  stock_status: "instock",
  stock_quantity: null,
  permalink: "https://loja.exemplo/camiseta",
};
const caneca = { ...camiseta, id: 8, name: "Caneca", type: "simple", price: "90", sku: "", stock_quantity: 3 };

type Resposta = { status?: number; corpo?: unknown; total?: number };
/** A loja de mentira: responde pela rota e guarda o que foi pedido. */
function loja(responder: (rota: string, q: URLSearchParams) => Resposta) {
  const pedidos: URL[] = [];
  deps.fetch.mockImplementation(async (bruta: string) => {
    const url = new URL(bruta);
    pedidos.push(url);
    const r = responder(url.pathname.split("/wc/v3/")[1]!, url.searchParams);
    return new Response(JSON.stringify(r.corpo ?? []), {
      status: r.status ?? 200,
      headers: r.total === undefined ? {} : { "x-wp-total": String(r.total) },
    });
  });
  return pedidos;
}

const consultar = (busca: unknown, extra: { limite?: number; limiteMax?: number; idDoItem?: string } = {}) =>
  executarReceitaPronta(criarDialetoDaLoja(conexao), RECEITA_WOOCOMMERCE_PRODUTOS, {
    fixos: {},
    busca: RECEITA_WOOCOMMERCE_PRODUTOS.parametrosDaBusca.parse(busca),
    limite: 5,
    limiteMax: 5,
    ...extra,
  });

beforeEach(() => {
  vi.clearAllMocks();
  deps.host.mockResolvedValue({ ok: true, enderecos: ["93.184.216.34"] });
});

describe("a receita de produtos pela API da loja", () => {
  it("só GET, na pasta da loja, com a chave no cabeçalho e nunca na URL, no endereço conferido", async () => {
    const pedidos = loja(() => ({ corpo: [caneca] }));
    await consultar({});
    const [url, init, enderecos] = deps.fetch.mock.calls[0]!;
    expect(url).toMatch(/^https:\/\/loja\.exemplo\/shop\/wp-json\/wc\/v3\/products\?/);
    expect(url).not.toContain("cs_b");
    expect(init.method).toBe("GET");
    expect(init.headers.authorization).toBe(`Basic ${Buffer.from("ck_a:cs_b").toString("base64")}`);
    expect(enderecos).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(pedidos[0]!.searchParams.get("status")).toBe("publish");
  });

  it("produto variável traz preço e estoque de cada variação; o simples não paga o pedido a mais", async () => {
    const pedidos = loja((rota) =>
      rota === "products"
        ? { corpo: [camiseta, caneca] }
        : {
            total: 3,
            corpo: [
              { id: 71, price: "400", stock_status: "instock", stock_quantity: 2, sku: "M1", attributes: [{ name: "Tamanho", option: "M" }] },
              { id: 72, price: "450", stock_status: "outofstock", stock_quantity: 0, attributes: [{ name: "Tamanho", option: "G" }] },
            ],
          },
    );
    const r = await consultar({});
    expect(r.linhas[0]!.variacoes).toBe(
      "Tamanho: M | preco=400 | estoque=instock | quantidade=2 | sku=M1; " +
        "Tamanho: G | preco=450 | estoque=outofstock | quantidade=0; e mais 1",
    );
    expect(r.linhas[1]).toMatchObject({ id: 8, preco: "90", quantidade: 3, variacoes: null, sku: null });
    expect(pedidos).toHaveLength(2);
  });

  it("variação que não respondeu é dita, e o produto continua", async () => {
    loja((rota) => (rota === "products" ? { corpo: [camiseta] } : { status: 500 }));
    expect((await consultar({})).linhas[0]!.variacoes).toBe(VARIACOES_NAO_LIDAS);
  });

  it("cada termo é uma busca; o plural sai; sem resultado, tenta o SKU exato", async () => {
    const pedidos = loja((_r, q) => ({ corpo: q.get("search") === "caneca" || q.get("sku") ? [caneca] : [] }));
    const r = await consultar({ termos: ["canecas", "AB-9"] }, { limiteMax: 10 });
    expect(pedidos.map((u) => u.searchParams.get("search") ?? `sku:${u.searchParams.get("sku")}`).sort()).toEqual(
      ["AB-9", "caneca", "sku:AB-9"].sort(),
    );
    expect(r.linhas.map((l) => l.termo)).toEqual(["canecas", "AB-9"]);
  });

  it("variações achadas pela busca viram o produto delas e não ocupam o limite", async () => {
    const filha = (id: number) => ({ ...camiseta, id, type: "variation", parent_id: 7, name: `Camiseta - ${id}` });
    const pedidos = loja((rota, q) => {
      if (rota !== "products") return { corpo: [] };
      if (q.get("include")) return { corpo: [camiseta] };
      return { corpo: [filha(71), filha(72), caneca].slice(0, Number(q.get("per_page"))) };
    });
    const r = await consultar({ termos: ["cam"] }, { limite: 2, limiteMax: 2 });
    expect(r.linhas.map((l) => l.id)).toEqual([7, 8]);
    expect(pedidos.find((u) => u.searchParams.get("include"))!.searchParams.get("include")).toBe("7");
  });

  it("os filtros vão para a loja, e produto sem preço não passa no preço máximo", async () => {
    const pedidos = loja(() => ({ corpo: [caneca, { ...caneca, id: 9, price: "" }] }));
    const r = await consultar({ preco_max: 100, so_em_estoque: true, ordem: "recentes" });
    const q = pedidos[0]!.searchParams;
    expect([q.get("max_price"), q.get("stock_status"), q.get("order")]).toEqual(["100", "instock", "desc"]);
    expect(r.linhas.map((l) => l.id)).toEqual([8]);
  });

  it("conferir um item pergunta só por ele, e código que não é número nem sai daqui", async () => {
    const pedidos = loja(() => ({ corpo: [camiseta] }));
    expect((await consultar({}, { idDoItem: "7" })).linhas).toHaveLength(1);
    expect(pedidos.map((u) => u.searchParams.get("include"))).toEqual(["7"]);
    expect((await consultar({}, { idDoItem: "7,8" })).linhas).toHaveLength(0);
    expect(pedidos).toHaveLength(1);
  });
});

describe("testar a loja", () => {
  it.each([
    [401, "chave_recusada"],
    [404, "api_nao_encontrada"],
    [301, "endereco_redireciona"],
    [503, "loja_com_erro"],
  ] as const)("%i vira a frase de %s", async (status, falha) => {
    loja(() => ({ status }));
    expect(await testarLoja(conexao)).toEqual({ ok: false, erro: FRASE_DA_FALHA[falha] });
  });

  it("chave boa com a loja vazia passa com aviso", async () => {
    loja(() => ({ corpo: [] }));
    expect(await testarLoja(conexao)).toEqual({ ok: true, aviso: AVISO_LOJA_SEM_PRODUTOS });
  });

  it("endereço interno é recusado sem nenhum pedido", async () => {
    deps.host.mockResolvedValue({ ok: false, motivo: "ip_especial" });
    expect((await testarLoja(conexao)).ok).toBe(false);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
});
