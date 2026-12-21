import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O CUSTO DO PRODUTO É LIDO PELO SERVIDOR, NÃO PELA SESSÃO.
 *
 * `catalog_products.custo_cents` não tem SELECT para `authenticated` (migration
 * 9764): a sessão não lê a coluna por rota nenhuma, nem pelo PostgREST direto.
 * Quem já passou pela checagem de papel (gestor ou acima — a régua da margem
 * da proposta) lê o custo por aqui, com o cliente de serviço e o filtro de
 * organização explícito.
 *
 * ⚠️ Não chame sem antes conferir o papel: o cliente de serviço não tem RLS.
 *
 * Devolve `null` quando a leitura falha — quem chama decide a resposta.
 */
export async function custosDoCatalogo(
  orgId: string,
  ids: readonly string[],
): Promise<Map<string, number | null> | null> {
  const custos = new Map<string, number | null>();
  const unicos = [...new Set(ids)];
  // ponytail: lotes de 100 ids mantêm a URL do PostgREST curta (a lista da rota chega a 500).
  for (let i = 0; i < unicos.length; i += 100) {
    const { data, error } = await createAdminClient()
      .from("catalog_products")
      .select("id, custo_cents")
      .eq("organization_id", orgId)
      .in("id", unicos.slice(i, i + 100));
    if (error) return null;
    for (const linha of (data ?? []) as Array<{ id: string; custo_cents: number | null }>) {
      custos.set(linha.id, linha.custo_cents);
    }
  }
  return custos;
}

/** Os produtos com o `custo_cents` de cada um; `null` quando a leitura falha. */
export async function comCustoDoCatalogo<T extends { id: string }>(
  orgId: string,
  produtos: readonly T[],
): Promise<Array<T & { custo_cents: number | null }> | null> {
  const custos = await custosDoCatalogo(
    orgId,
    produtos.map((p) => p.id),
  );
  if (!custos) return null;
  return produtos.map((p) => ({ ...p, custo_cents: custos.get(p.id) ?? null }));
}
