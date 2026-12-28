import { z } from "zod";
import { erroTecnicoConhecido } from "@/lib/automation/resultado-para-recibo";

export const envio = z.enum(["send_whatsapp_message", "send_ai_message", "request_satisfaction"]);
const motivo = z.union([
  z.enum(["service_channel_mismatch", "service_boundary_stale"]),
  z.string().refine(erroTecnicoConhecido),
]).nullable().catch(null);
// O recibo antigo pode conter texto livre, URLs e dados do cliente.
// Só saem daqui estados e motivos reconhecidos, nunca o objeto bruto.
const acao = z.object({
  type: z
    .union([envio, z.enum(["create_task", "add_tag", "create_or_move_lead", "start_message_flow"])])
    .nullable()
    .catch(null),
  status: z.enum(["success", "skipped", "failed", "postponed"]).nullable().catch(null),
  error: motivo,
  detail: z.object({ reason: motivo, error_code: motivo, code: motivo }).nullable().catch(null),
});
export function resumirAcao(resultado: unknown, indice: number) {
  const leitura = acao.safeParse(resultado);
  if (!leitura.success) return { ordem: indice + 1, estado: "desconhecido" };
  const { type, status, detail, error } = leitura.data;
  return {
    ordem: indice + 1,
    tipo: type,
    estado: status,
    motivo: detail?.reason ?? detail?.error_code ?? error ?? detail?.code ?? null,
  };
}
