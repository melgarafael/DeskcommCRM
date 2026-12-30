import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { currentExecutionAgentOperation, currentExecutionBoundary, currentExecutionJob } from "@/lib/atendimento/fronteira-server";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { ReservaPerdida } from "@/lib/api/idempotency";
import { efeitoComRecibo } from "../efeito-com-recibo";
import { MOTIVOS_DO_SERVICO } from "./consulta";
import { traduzErroResponsaveis } from "@/lib/agenda/responsaveis";
import { logger } from "@/lib/logger";

/** Origem interna. Não há um campo de ferramenta que permita fornecer esta autorização. */
export function execucaoDoServico() {
  const job = currentExecutionJob();
  const claim = job ? claimOfJob(job) : null;
  if (!job && !currentExecutionBoundary()) return null;
  return {
    boundary: currentExecutionBoundary(),
    job: job && claim ? { id: job.id, worker_id: claim.worker_id, acquired_at: claim.acquired_at } : null,
    agent_operation: currentExecutionAgentOperation(),
  };
}

// A linha inteira inclui notas, claims e corpos de escrita Google. Nenhum deles é resposta de tool.
const reciboSchema = z.object({
  id: z.uuid(), starts_at: z.string(), ends_at: z.string(), time_zone: z.string(),
  status: z.enum(["pending", "confirmed", "cancelled", "completed", "no_show"]),
  revision: z.coerce.number(), owner_user_id: z.uuid().nullable(),
  service_occurrence_id: z.uuid(), participant_name: z.string().nullable(),
  service_booking_mode: z.string(), service_capacity_rule: z.string(), service_capacity_limit: z.number().nullable(),
  service_rule_revision: z.coerce.number(), service_publication_mode: z.string(),
  service_requires_confirmation: z.boolean(),
  /** Lugar reservado e pessoas esperadas (issue #4029); nulos para serviço sem lugar. */
  service_space_id: z.uuid().nullable().default(null), service_party_size: z.number().int().nullable().default(null),
  meeting_state: z.string(), meeting_url: z.string().nullable(), deduplicated: z.boolean().optional(),
  /** Equipe adicional lida do banco pela reserva (fn_calendar_service_book); ausente nas linhas sem ela. */
  responsible_user_ids: z.array(z.string()).optional(),
});

export function reciboDoServico(raw: unknown) {
  const row = reciboSchema.parse(raw);
  const privateRow = z.object({
    google_event_id: z.string().nullable(), google_synced_local_revision: z.coerce.number(), google_local_revision: z.coerce.number(),
    google_conflict: z.unknown(), google_sync_error: z.string().nullable().optional(),
    service_confirmed_by_user_id: z.uuid().nullable().default(null), service_confirmed_at: z.string().nullable().default(null),
  }).parse(raw);
  const publication = row.service_publication_mode === "none" ? "not_configured"
    : privateRow.google_conflict ? "conflict"
    : privateRow.google_sync_error ? "failed"
    : privateRow.google_event_id && privateRow.google_synced_local_revision === privateRow.google_local_revision ? row.status === "cancelled" ? "removed" : "synced" : "pending";
  const human = !row.service_requires_confirmation ? "not_required" : row.status === "pending" ? "pending"
    : row.status !== "confirmed" ? "not_applicable" : privateRow.service_confirmed_by_user_id && privateRow.service_confirmed_at ? "confirmed" : "check_human_record";
  return { ...row, google_publication: publication, communication: "not_proven", human_confirmation: human,
    ...(human === "confirmed" ? { human_confirmed_at: privateRow.service_confirmed_at } : {}) };
}

/**
 * Só é recusa o que a regra de negócio ou o dado produzem: os códigos que as funções da
 * agenda levantam, valor inválido (22) e restrição da tabela (23). Conexão, prazo, trava,
 * deadlock e PostgREST fora do ar são falha: repetir pode dar certo, ou a função pode até
 * ter gravado. Falha não sai como 4xx, porque a chave de idempotência guardaria a recusa.
 */
export const falhaDoBanco = (code: string | undefined): boolean => !/^(2[23][0-9A-Z]{3}|40001|42501|P000[12]|PT4\d\d)$/.test(code ?? "");
/** O que a pessoa lê na falha; o texto do banco vai só para o log. */
export const FALHA_AO_GRAVAR = "Não foi possível gravar na agenda agora. Confira o compromisso antes de tentar de novo.";

export async function rpcDoServico(db: SupabaseClient, ctx: HandlerCtx, name: string, args: Record<string, unknown>, includeActor = true): Promise<unknown> {
  try {
    const { data, error } = await efeitoComRecibo(db, ctx, name, { ...(includeActor ? { p_actor: { ...ctx.actor, ...(ctx.sourceJobId ? { native_job: ctx.sourceJobId } : {}) } } : {}), ...args }, 201);
    if (error) throw error;
    return data;
  } catch (error) {
    if (error instanceof ApiError || error instanceof ReservaPerdida) throw error;
    const e = error as { message?: string; code?: string; details?: string | null };
    const nomeado = traduzErroResponsaveis(e, ctx.requestId);
    if (nomeado) throw nomeado;
    const reason = e.message ?? "";
    // O ID QUE A TELA MOSTRA SÓ LEVA À CAUSA SE A CAUSA FOR REGISTRADA (#5661).
    // Até aqui a recusa do banco era descartada: o operador lia
    // "…ID: <request id>" e nem ele nem quem administra a instalação tinha onde
    // procurar o motivo. O cru mora AQUI, no log — a tela recebe a frase.
    logger.error("[agenda.servicos] recusa do banco", {
      requestId: ctx.requestId, rpc: name, code: e.code ?? null, motivo: reason,
    });
    // Motivo desconhecido continua genérico, mas leva o CÓDIGO técnico junto:
    // é o que a pessoa consegue relatar. Texto de SQL não vai para a tela —
    // nome de constraint e de tabela não é linguagem de quem marca horário —,
    // então o que não é um código vira o SQLSTATE.
    if (falhaDoBanco(e.code)) throw new ApiError(500, "internal_error", undefined, ctx.requestId, FALHA_AO_GRAVAR);
    const tecnico = /^[a-z0-9_]{3,64}$/.test(reason) ? reason : (e.code ?? "desconhecido");
    throw new ApiError(e.code === "42501" ? 403 : e.code === "P0002" ? 404 : e.code === "PT409" || e.code === "40001" ? 409 : 422,
      e.code === "42501" ? "forbidden" : e.code === "P0002" ? "not_found" : "validation_failed", undefined, ctx.requestId,
      MOTIVOS_DO_SERVICO[reason] ?? `Não foi possível concluir a reserva. Confira o pedido e consulte os horários novamente. (motivo: ${tecnico})`);
  }
}
