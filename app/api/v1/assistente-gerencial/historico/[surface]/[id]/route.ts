import { resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const recursoSchema = z.object({
  surface: z.enum(["followup", "automation", "studio"]),
  id: z.uuid(),
});

export async function GET(req: Request, ctx: { params: Promise<{ surface: string; id: string }> }) {
  const requestId = randomUUID();
  const entrada = recursoSchema.safeParse(await ctx.params);
  if (!entrada.success) return fail("validation_failed", "Histórico inválido.", 422, { requestId });
  const { surface, id } = entrada.data;
  const fluxo = surface === "followup";
  const auth = await requireRole("manager", {
    requestId,
    resource: surface === "studio" ? "metrics" : fluxo ? "followup_flows" : "automation_rules",
  });
  if (!auth.ok) return auth.response;
  const orgId = auth.org.orgId;
  if (
    req.headers.get("X-Editor-Org") !== orgId ||
    req.headers.get("X-Editor-User") !== auth.user.id
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  const ausente = () =>
    fail("not_found", "Histórico indisponível nesta empresa.", 404, { requestId });
  if (!(await assistenteHabilitado(orgId))) return ausente();
  const db = surface === "studio" ? createAdminClient() : await createClient();
  let query = db
    .from(
      surface === "studio"
        ? "studio_spaces"
        : fluxo
          ? "followup_flow_pointers"
          : "automation_rules",
    )
    .select("id")
    .eq("organization_id", orgId)
    .eq("id", id);
  if (fluxo) query = query.neq("surface", "atendimento");
  const recurso = await query.maybeSingle();
  if (recurso.error)
    return fail("unavailable", "Não foi possível verificar o recurso.", 503, { requestId });
  if (!recurso.data) return ausente();
  const { data, error } = await createAdminClient()
    .from("canvas_ai_histories")
    .select("messages,expires_at")
    .eq("organization_id", orgId)
    .eq("user_id", auth.user.id)
    .eq("surface", surface)
    .eq("resource_id", id)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error)
    return fail("unavailable", "Não foi possível carregar a conversa.", 503, { requestId });
  return ok(data ?? { messages: [], expires_at: null }, {
    requestId,
    meta: resultadoSimples("consulta"),
  });
}
