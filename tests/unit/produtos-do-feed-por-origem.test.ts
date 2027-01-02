/**
 * O FEED E O BLING DIVIDEM `catalog_products` — E CADA UM LÊ SÓ A SUA ORIGEM.
 *
 * O feed e o conector do Bling gravam na mesma tabela, separados pelo prefixo
 * do `id_externo` (`bling:<id>` no ERP). Se `lerProdutosDoFeed` devolver as
 * duas origens, cada rodada acha que os produtos da outra "saíram da fonte" e
 * os desativa. Aqui se mede o filtro nos dois sentidos, sem banco: o feed
 * ignora o prefixo do Bling; o Bling enxerga só o prefixo dele.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";

const ORG = "11111111-1111-4111-8111-111111111111";

const LINHAS = [
  { id: "p-1", organization_id: ORG, id_externo: "SKU-1", nome: "Feed", preco_cents: 1000, ativo: true },
  { id: "p-2", organization_id: ORG, id_externo: "bling:10", nome: "Bling", preco_cents: 2000, ativo: true },
  { id: "p-3", organization_id: ORG, id_externo: null, nome: "Manual", preco_cents: 3000, ativo: true },
];

function clienteFalso(): SupabaseClient {
  const from = () => {
    const filtros: Array<(linha: (typeof LINHAS)[number]) => boolean> = [];
    const passo: Record<string, unknown> = {};
    passo.select = () => passo;
    passo.eq = (coluna: string, valor: unknown) => {
      filtros.push((linha) => linha[coluna as keyof typeof linha] === valor);
      return passo;
    };
    passo.not = (coluna: string, op: string, valor: unknown) => {
      if (op === "is" && valor === null) {
        filtros.push((linha) => linha[coluna as keyof typeof linha] != null);
      }
      if (op === "like") {
        const prefixo = String(valor ?? "").replace(/%$/, "");
        filtros.push((linha) => {
          const atual = linha[coluna as keyof typeof linha];
          return !(typeof atual === "string" && atual.startsWith(prefixo));
        });
      }
      return passo;
    };
    passo.like = (coluna: string, valor: unknown) => {
      const prefixo = String(valor ?? "").replace(/%$/, "");
      filtros.push((linha) => {
        const atual = linha[coluna as keyof typeof linha];
        return typeof atual === "string" && atual.startsWith(prefixo);
      });
      return passo;
    };
    passo.order = () => passo;
    passo.limit = () => passo;
    passo.gt = (coluna: string, valor: unknown) => {
      filtros.push((linha) => String(linha[coluna as keyof typeof linha] ?? "") > String(valor ?? ""));
      return passo;
    };
    passo.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve({
        data: LINHAS.filter((linha) => filtros.every((filtro) => filtro(linha))),
        error: null,
      }).then(resolve);
    return passo;
  };
  return { from } as unknown as SupabaseClient;
}

describe("lerProdutosDoFeed separa feed e Bling pela origem", () => {
  it("a leitura padrão do feed exclui os produtos do Bling e o manual", async () => {
    const leitura = await lerProdutosDoFeed(clienteFalso(), ORG);
    expect(leitura.ok).toBe(true);
    if (leitura.ok) expect(leitura.produtos.map((p) => p.id_externo)).toEqual(["SKU-1"]);
  });

  it("a leitura da origem Bling devolve só os produtos com prefixo bling:", async () => {
    const leitura = await lerProdutosDoFeed(clienteFalso(), ORG, { origem: "bling" });
    expect(leitura.ok).toBe(true);
    if (leitura.ok) expect(leitura.produtos.map((p) => p.id_externo)).toEqual(["bling:10"]);
  });
});
