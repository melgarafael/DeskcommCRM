import { resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import "server-only";
import { ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export function respostaDoEditor(ctx: {
  orgId: string;
  userId: string;
  requestId: string;
  superficie: "followup" | "automation" | "studio";
  id: string | null;
  pergunta: string;
}) {
  return async <T>(resultado: { resposta: string; edicao: T }) => {
    let expiraEm: string | null = null;
    if (ctx.id) {
      try {
        const { data, error } = await createAdminClient().rpc("fn_anexar_conversa_editor", {
          p_org: ctx.orgId,
          p_user: ctx.userId,
          p_surface: ctx.superficie,
          p_id: ctx.id,
          p_pergunta: ctx.pergunta,
          p_resposta: resultado.resposta,
        });
        if (error || typeof data !== "string") throw new Error("historico_indisponivel");
        expiraEm = data;
        void audit({
          action: "assistant.history_saved",
          organizationId: ctx.orgId,
          actorUserId: ctx.userId,
          resourceType: "canvas_ai_histories",
          resourceId: ctx.id,
          requestId: ctx.requestId,
          metadata: { surface: ctx.superficie },
        });
      } catch {
        logger.warn("assistente.historico_indisponivel", {
          requestId: ctx.requestId,
          meta: resultadoSimples(resultado.edicao == null ? "orientacao" : "edicao_local"),
        });
      }
    }
    return ok({ ...resultado, expires_at: expiraEm }, { requestId: ctx.requestId });
  };
}
