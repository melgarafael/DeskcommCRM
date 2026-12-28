import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { Impedimento, type ContextoPlano } from "./preparar-plano";

// Chamar somente depois de comprovar o acesso ao destino. Nunca recuperar por proximidade de horário.
export async function reciboDaOperacao(
  c: ContextoPlano,
  operacao: string,
  recurso:
    | "crm_stage"
    | "ai_agent"
    | "cron_job"
    | "followup_enrollment"
    | "calendar_appointment"
    | "agent_case"
    | "conversation"
    | "channel_session"
    | "message_template"
    | "webhook_source"
    | "crm_lead"
    | "crm_tasks"
    | "contact"
    | "lead",
  acao: string,
  id?: string,
) {
  // A gravação nativa dispara a auditoria em segundo plano. Espere só a leitura
  // da mesma chave, sem repetir o efeito nem aproximar pelo horário.
  const db = createAdminClient();
  for (const espera of [0, 100, 300, 700]) {
    if (espera) await new Promise((resolve) => setTimeout(resolve, espera));
    let q = db
      .from("api_audit_log")
      .select("resource_id,created_at")
      .eq("organization_id", c.org)
      .eq("actor_user_id", c.usuario)
      .eq("resource_type", recurso)
      .eq("request_id", operacao)
      .eq("action", acao);
    if (id) q = q.eq("resource_id", id);
    const { data } = await q.maybeSingle().throwOnError();
    if (data?.resource_id) return { id: data.resource_id, versao: data.created_at };
  }
  throw new Impedimento(
    "Não encontrei o comprovante desta operação. Confira o histórico antes de repetir.",
  );
}
