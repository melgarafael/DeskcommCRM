import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

export const EVENTO_MANIFESTACAO_REGISTRADA = "ouvidoria.manifestacao_registrada";
export const ENTIDADE_DA_MANIFESTACAO = "ouvidoria_manifestacao";

export const STATUS_DO_AVISO = ["pendente", "enviando", "enviado", "falhou", "sem_servidor"] as const;
export type StatusDoAviso = (typeof STATUS_DO_AVISO)[number];

export type SituacaoDoAviso = "pendente" | "enviado" | "falhou" | "sem_servidor" | "sem_confirmacao";

export interface AvisoPorEmail {
  situacao: SituacaoDoAviso;
  em: string | null;
}

const ESPERA_MAXIMA_MS = 60 * 60 * 1000;

export function lerAvisoPorEmail(
  linha: { status: unknown; em: unknown; createdAt: string },
  agora: Date,
): AvisoPorEmail | null {
  const status = STATUS_DO_AVISO.find((s) => s === linha.status);
  if (!status) return null;
  const em = typeof linha.em === "string" ? linha.em : null;
  if (status !== "pendente" && status !== "enviando") return { situacao: status, em };
  const esperou = agora.getTime() - new Date(linha.createdAt).getTime() > ESPERA_MAXIMA_MS;
  return { situacao: esperou ? "sem_confirmacao" : "pendente", em: null };
}

export async function gravarResultadoDoAviso(
  supabase: SupabaseClient,
  organizationId: string,
  manifestacaoId: string,
  status: StatusDoAviso,
): Promise<void> {
  const { error } = await supabase
    .from("ouvidoria_manifestacoes")
    .update({ aviso_status: status, aviso_em: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .eq("id", manifestacaoId);
  if (error) {
    logger.error("[ouvidoria] o resultado do aviso por e-mail não foi gravado", {
      organization_id: organizationId,
      manifestacao_id: manifestacaoId,
      status,
      error: error.message.slice(0, 120),
    });
  }
}

export async function pedirAvisoPorEmail(
  supabase: SupabaseClient,
  organizationId: string,
  manifestacaoId: string,
): Promise<void> {
  try {
    const { error } = await supabase.rpc("emit_event", {
      p_event_type: EVENTO_MANIFESTACAO_REGISTRADA,
      p_entity_kind: ENTIDADE_DA_MANIFESTACAO,
      p_entity_id: manifestacaoId,
      p_payload: {},
      p_organization_id: organizationId,
    });
    if (error) throw new Error(error.message);
  } catch (erro) {
    logger.error("[ouvidoria] o aviso por e-mail não entrou na fila", {
      organization_id: organizationId,
      manifestacao_id: manifestacaoId,
      error: erro instanceof Error ? erro.message.slice(0, 120) : "desconhecido",
    });
    await gravarResultadoDoAviso(supabase, organizationId, manifestacaoId, "falhou").catch(() => undefined);
  }
}
