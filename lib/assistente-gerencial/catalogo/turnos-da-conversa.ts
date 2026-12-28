import "server-only";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { Impedimento, type ContextoPlano } from "./preparar-plano";
const codigo = z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/i);
const chamada = z.object({
  nome: codigo,
  estado: z.enum(["ok", "falhou", "bloqueada"]),
  codigo: codigo.optional(),
});
// Somente após resolver a conversa individual visível. Não correlacionar uma
// execução com uma mensagem ou entrega por proximidade de horário.
export async function turnosDaConversa(c: ContextoPlano, conversa: string, contato: string) {
  const a = await requireRole("admin", { requestId: c.requestId, resource: "ai_runs" });
  if (!a.ok || a.org.orgId !== c.org || a.user.id !== c.usuario)
    throw new Impedimento("Consulte os registros de execução com um administrador.");
  const { data } = await c.db
    .from("agent_turn_traces")
    .select(
      "created_at,status,abort_reason,error_code,messages_sent,ferramentas,ferramentas_truncadas,latency_ms",
    )
    .eq("organization_id", c.org)
    .eq("conversation_id", conversa)
    .eq("contact_id", contato)
    .eq("is_dry_run", false)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(6)
    .throwOnError();
  return {
    parcial: data.length > 5,
    escopo:
      "Turnos recentes da conversa. Não demonstram entrega e não identificam isoladamente a entrada que os originou.",
    turnos: data.slice(0, 5).map((t) => {
      const lista = Array.isArray(t.ferramentas) ? t.ferramentas : [];
      const ferramentas = lista.slice(0, 20).flatMap((v) => {
        const r = chamada.safeParse(v);
        return r.success ? [r.data] : [];
      });
      return {
        em: t.created_at,
        situacao: t.status,
        interrupcao: codigo.safeParse(t.abort_reason).data ?? null,
        erro: codigo.safeParse(t.error_code).data ?? null,
        envios_registrados: t.messages_sent,
        duracao_ms: t.latency_ms,
        ferramentas,
        ferramentas_parciais: t.ferramentas_truncadas || ferramentas.length !== lista.length,
      };
    }),
  };
}
