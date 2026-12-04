import type { SupabaseClient } from "@supabase/supabase-js";

import type { ProdutoDoCatalogo } from "@/lib/catalogo/feed";
import { TAMANHO_DA_PAGINA } from "@/lib/supabase/pagina";

const COLUNAS = "id,id_externo,nome,descricao,preco_cents,fotos,quantidade,controla_estoque,ativo";

type LeituraDoFeed =
  | { ok: true; produtos: ProdutoDoCatalogo[] }
  | { ok: false; erro: string };

export async function lerProdutosDoFeed(
  db: SupabaseClient,
  orgId: string,
): Promise<LeituraDoFeed> {
  const produtos: ProdutoDoCatalogo[] = [];
  let depois: string | undefined;

  for (;;) {
    let consulta = db
      .from("catalog_products")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .not("id_externo", "is", null)
      .order("id", { ascending: true })
      .limit(TAMANHO_DA_PAGINA);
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
