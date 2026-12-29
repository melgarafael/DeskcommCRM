/**
 * As leituras da seção «Prazos do funil».
 *
 * O cliente é o de SESSÃO: a RLS decide o que cada pessoa vê (atendente vê os
 * próprios negócios, gestor vê a organização). `organizationId` vem da sessão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { apenasComerciais } from "@/lib/leads/elegibilidade-comercial";
import {
  montarPrazosDoFunil,
  type EtapaDoPainel,
  type NegocioDoPainel,
  type PrazosDoFunil,
  type TarefaDoPainel,
} from "@/lib/metrics/prazos-do-funil";
import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";

export async function lerPrazosDoFunil(
  supabase: SupabaseClient,
  entrada: { organizationId: string; pipelineId: string; agora: Date },
): Promise<PrazosDoFunil & { truncado: boolean }> {
  const { organizationId, pipelineId, agora } = entrada;

  const [etapasRes, abertos] = await Promise.all([
    supabase
      .from("crm_stages")
      .select("id, name, expected_duration_hours")
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId)
      .eq("is_archived", false)
      .eq("is_won", false)
      .eq("is_lost", false)
      .order("position", { ascending: true }),
    lerPaginado<NegocioDoPainel & { nao_comercial_em: string | null }>((inicio, fim, contar) =>
      supabase
        .from("crm_leads")
        .select<string, NegocioDoPainel & { nao_comercial_em: string | null }>(
          "id, title, stage_id, stage_changed_at, created_at, value_cents, currency, owner_user_id, nao_comercial_em",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", organizationId)
        .eq("pipeline_id", pipelineId)
        .eq("status", "open")
        .order("id", { ascending: true })
        .range(inicio, fim),
    ),
  ]);

  if (etapasRes.error) throw new Error(etapasRes.error.message);
  if (abertos.erro) throw new Error(abertos.erro);

  const negocios = apenasComerciais(abertos.linhas);
  const tarefas = await lerPaginadoEmLotes<TarefaDoPainel>(
    negocios.map((n) => n.id),
    (lote, inicio, fim, contar) =>
      supabase
        .from("crm_tasks")
        .select<string, TarefaDoPainel>("lead_id, due_date", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("lead_id", lote)
        .in("status", ["pending", "in_progress"])
        .order("id", { ascending: true })
        .range(inicio, fim),
  );
  if (tarefas.erro) throw new Error(tarefas.erro);

  return {
    ...montarPrazosDoFunil({
      etapas: (etapasRes.data ?? []) as EtapaDoPainel[],
      negocios,
      tarefas: tarefas.linhas,
      agora,
    }),
    truncado: abertos.truncado || tarefas.truncado,
  };
}
