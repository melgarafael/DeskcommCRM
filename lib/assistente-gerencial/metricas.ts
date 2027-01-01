import type { SupabaseClient } from "@supabase/supabase-js";

export interface ResumoGerencial {
  periodo: string;
  total: number;
  abertos: number;
  ganhos: number;
  perdidos: number;
  gerado_em: string;
}

/** Quatro agregados COUNT feitos pelo Postgres e sob RLS, sem expor contatos. */
export async function resumoDeOportunidades(
  db: SupabaseClient,
  organizationId: string,
  now: Date = new Date(),
  dias = 30,
): Promise<ResumoGerencial> {
  const from = new Date(now.getTime() - dias * 24 * 60 * 60 * 1000).toISOString();
  const base = () =>
    db
      .from("crm_leads")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      // Campo calculado (migration 9765): o `coalesce` mantém o negócio sem
      // contato, que um embed `!inner` descartaria (#6008).
      .eq("contato_pessoal", false)
      .gte("created_at", from)
      .lt("created_at", now.toISOString());
  const [total, abertos, ganhos, perdidos] = await Promise.all([
    base(),
    base().eq("status", "open"),
    base().eq("status", "won"),
    base().eq("status", "lost"),
  ]);
  for (const resultado of [total, abertos, ganhos, perdidos]) {
    if (resultado.error || resultado.count === null) {
      throw new Error("metricas_indisponiveis");
    }
  }
  return {
    periodo: `Oportunidades criadas nos últimos ${dias} dias (não é faturamento)`,
    total: total.count ?? 0,
    abertos: abertos.count ?? 0,
    ganhos: ganhos.count ?? 0,
    perdidos: perdidos.count ?? 0,
    gerado_em: now.toISOString(),
  };
}
