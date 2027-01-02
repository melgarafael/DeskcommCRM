import type { SupabaseClient } from "@supabase/supabase-js";

import type { ProdutoDoCatalogo } from "@/lib/catalogo/feed";
import { PREFIXO_DO_ID_EXTERNO_DO_BLING } from "@/lib/catalogo/prefixos";
import { TAMANHO_DA_PAGINA } from "@/lib/supabase/pagina";

const COLUNAS = "id,id_externo,nome,descricao,preco_cents,fotos,quantidade,controla_estoque,ativo";

type LeituraDoFeed =
  | { ok: true; produtos: ProdutoDoCatalogo[] }
  | { ok: false; erro: string };

export type OrigemDoCatalogo = "feed" | "bling";

/**
 * Lê os produtos que pertencem a UMA origem do catálogo.
 *
 * O feed e o Bling dividem `catalog_products`; sem separar por origem, cada
 * rodada via os produtos da outra e os tratava como "saíram da fonte",
 * desativando-os. O feed é tudo com `id_externo` não nulo que NÃO tem o prefixo
 * do Bling; o Bling é só o que tem o prefixo `bling:`. Produto manual
 * (`id_externo` nulo) fica de fora das duas rodadas, como sempre.
 */
export async function lerProdutosDoFeed(
  db: SupabaseClient,
  orgId: string,
  opcoes: { origem?: OrigemDoCatalogo } = {},
): Promise<LeituraDoFeed> {
  const origem = opcoes.origem ?? "feed";
  const produtos: ProdutoDoCatalogo[] = [];
  let depois: string | undefined;

  for (;;) {
    const base = db.from("catalog_products").select(COLUNAS).eq("organization_id", orgId);
    const filtrada =
      origem === "bling"
        ? base.like("id_externo", `${PREFIXO_DO_ID_EXTERNO_DO_BLING}%`)
        : base
            .not("id_externo", "is", null)
            .not("id_externo", "like", `${PREFIXO_DO_ID_EXTERNO_DO_BLING}%`);
    let consulta = filtrada.order("id", { ascending: true }).limit(TAMANHO_DA_PAGINA);
    if (depois) consulta = consulta.gt("id", depois);

    const { data, error } = await consulta;
    if (error) return { ok: false, erro: error.message };
    // PostgREST can cap successful responses below the requested page size.
    if (!data?.length) return { ok: true, produtos };
    const ultimoId = data[data.length - 1]!.id;
    if (depois && ultimoId <= depois) return { ok: false, erro: "catalog_feed_page_did_not_advance" };

    produtos.push(...data);
    depois = ultimoId;
  }
}
