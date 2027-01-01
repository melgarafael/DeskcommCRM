import type { EventHandler } from "@/lib/event-log/dispatcher";
import { encerrarInscricaoRecusada } from "@/lib/opt-out/recusa-no-fluxo";
import { createAdminClient } from "@/lib/supabase/admin";

export const followupGatilhoPresencaHandler: EventHandler = {
  key: "followup-gatilho-presenca.v1",
  naOrgParada: "pula",
  events: ["appointment.outcome_confirmed"],
  async handle(row) {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("fn_appointment_recover", {
      p_org: row.organization_id,
      p_event: row.id,
    });
    if (error) {
      return { consumer_key: this.key, status: "error", detail: `Recuperação indisponível: ${error.message}` };
    }
    const recibo = data as { result?: unknown; enrollment_id?: string | null } | null;
    // #6433: a inscrição nasce dentro do banco, que não lê a recusa de ofertas. No
    // reprocesso o banco devolve o mesmo recibo, e a conferência roda de novo.
    if (recibo?.result === "started" && recibo.enrollment_id) {
      try {
        if (await encerrarInscricaoRecusada(admin, row.organization_id, recibo.enrollment_id)) {
          return { consumer_key: this.key, status: "ok", detail: "recusou_ofertas" };
        }
      } catch (err) {
        const motivo = err instanceof Error ? err.message : String(err);
        return { consumer_key: this.key, status: "error", detail: `Recusa de ofertas não conferida: ${motivo}` };
      }
    }
    return { consumer_key: this.key, status: "ok", detail: String(recibo?.result) };
  },
};
