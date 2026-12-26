/**
 * As leituras do painel de consultoria, num lugar só.
 *
 * O cliente é o de SESSÃO: a RLS decide o que cada pessoa vê (atendente vê os
 * próprios negócios, gestor vê a organização). `organizationId` vem da sessão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { apenasComerciais } from "@/lib/leads/elegibilidade-comercial";
import { saiuPorTrocaDeFunil } from "@/lib/leads/motivo-da-perda";
import { carregarPrevisao, type PrevisaoCarregada } from "@/lib/leads/previsao";
import {
  montarPainelDeConsultoria,
  resultadoDoMes,
  type EtapaDoPainel,
  type FechadoNoMes,
  type NegocioDoPainel,
  type PainelDeConsultoria,
  type ResultadoDoMes,
  type TarefaDoPainel,
} from "@/lib/metrics/painel-consultoria";
import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";

export interface PainelCarregado {
  painel: PainelDeConsultoria;
  mes: ResultadoDoMes;
  previsao: PrevisaoCarregada;
  /** `true` quando alguma leitura bateu no teto: os números são um recorte. */
  truncado: boolean;
}

export async function lerPainelDeConsultoria(
  supabase: SupabaseClient,
  entrada: {
    organizationId: string;
    pipelineId: string;
    requestId: string;
    agora: Date;
    /** Início do mês corrente no fuso da organização, em ISO. */
    inicioDoMes: string;
  },
): Promise<PainelCarregado> {
  const { organizationId, pipelineId, requestId, agora, inicioDoMes } = entrada;

  const [etapasRes, abertos, fechados, previsao] = await Promise.all([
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
    lerPaginado<FechadoNoMes & { nao_comercial_em: string | null }>((inicio, fim, contar) =>
      supabase
        .from("crm_leads")
        .select<string, FechadoNoMes & { nao_comercial_em: string | null }>(
          "id, status, lost_reason, value_cents, currency, nao_comercial_em, " +
            "levado_para:source_metadata->movido_para->>lead_id",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", organizationId)
        .eq("pipeline_id", pipelineId)
        .in("status", ["won", "lost"])
        .gte("closed_at", inicioDoMes)
        .order("id", { ascending: true })
        .range(inicio, fim),
    ),
    carregarPrevisao(supabase, { organizationId, pipelineId, requestId }),
  ]);

  if (etapasRes.error) throw new Error(etapasRes.error.message);
  if (abertos.erro) throw new Error(abertos.erro);
  if (fechados.erro) throw new Error(fechados.erro);

  const negocios = apenasComerciais(abertos.linhas);
  const tarefas = await lerPaginadoEmLotes<TarefaDoPainel>(
    negocios.map((n) => n.id),
    (lote, inicio, fim, contar) =>
      supabase
        .from("crm_tasks")
        .select<string, TarefaDoPainel>(
          "lead_id, title, due_date",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", organizationId)
        .in("lead_id", lote)
        .in("status", ["pending", "in_progress"])
        .order("id", { ascending: true })
        .range(inicio, fim),
  );
  if (tarefas.erro) throw new Error(tarefas.erro);

  return {
    painel: montarPainelDeConsultoria({
      etapas: (etapasRes.data ?? []) as EtapaDoPainel[],
      negocios,
      tarefas: tarefas.linhas,
      agora,
    }),
    mes: resultadoDoMes(apenasComerciais(fechados.linhas), (f) =>
      saiuPorTrocaDeFunil({ ...f, destino_e_troca: !!f.levado_para }),
    ),
    previsao,
    truncado:
      abertos.truncado || fechados.truncado || tarefas.truncado || previsao.truncado === true,
  };
}
