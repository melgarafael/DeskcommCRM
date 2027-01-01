import type { SupabaseClient } from "@supabase/supabase-js";

import { MOTIVO_DA_TRANSFERENCIA } from "@/lib/leads/motivo-da-perda";
import { lerPaginado } from "@/lib/supabase/pagina";

export interface NegocioFechado {
  status: string;
  lost_reason?: string | null;
}

/**
 * A régua do Painel de vendas: ganhos ÷ (ganhos + perdidos) entre os FECHADOS na janela. A saída por
 * troca de funil não é perda. Sem nenhum fechado, a taxa é `null`, nunca zero.
 */
export function contarFechados(fechados: Iterable<NegocioFechado>): { ganhos: number; perdidos: number; taxa: number | null } {
  let ganhos = 0;
  let perdidos = 0;
  for (const n of fechados) {
    if (n.status === "won") ganhos++;
    else if (n.status === "lost" && n.lost_reason?.trim() !== MOTIVO_DA_TRANSFERENCIA) perdidos++;
  }
  return { ganhos, perdidos, taxa: ganhos + perdidos > 0 ? ganhos / (ganhos + perdidos) : null };
}

/** Fechados em `[de, ate)`. Filtra a empresa aqui: `supabase` pode ser o cliente de serviço. */
export function lerFechados(
  supabase: SupabaseClient,
  { orgId, de, ate, pipelineId }: { orgId: string; de: string; ate: string; pipelineId?: string | null },
) {
  return lerPaginado<NegocioFechado & { id: string }>((inicio, fim, contar) => {
    let consulta = supabase
      .from("crm_leads")
      .select("id, status, lost_reason", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId)
      .in("status", ["won", "lost"])
      .gte("closed_at", de)
      .lt("closed_at", ate);
    if (pipelineId) consulta = consulta.eq("pipeline_id", pipelineId);
    return consulta.order("closed_at", { ascending: false }).order("id", { ascending: true }).range(inicio, fim);
  });
}
