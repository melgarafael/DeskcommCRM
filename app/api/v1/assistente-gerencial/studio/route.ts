import { resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { ok } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";
import { resumoDeOportunidades } from "@/lib/assistente-gerencial/metricas";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";

export const dynamic = "force-dynamic";
const querySchema = z.strictObject({
  tipo: z.enum(["indicadores", "oportunidades", "filtros"]),
  periodo: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])),
  status: z.enum(["open", "won", "lost"]).optional(),
  etapa_id: z.uuid().optional(),
  responsavel_id: z.uuid().optional(),
  sem_atualizacao_dias: z.coerce
    .number()
    .pipe(z.union([z.literal(7), z.literal(14), z.literal(30)]))
    .optional(),
});

/** Leitura limitada e tenant-scoped. Os blocos nunca recebem credenciais nem fazem escrita. */
export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const fail = falhaDoAssistente(authz.user.idioma);
  if (!(await assistenteHabilitado(authz.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  if (
    req.headers.get("X-Editor-Org") !== authz.org.orgId ||
    req.headers.get("X-Editor-User") !== authz.user.id
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success)
    return fail("validation_failed", "Filtros inválidos para o Studio.", 422, { requestId });
  const db = await createClient();
  const { tipo, periodo, status, etapa_id, responsavel_id, sem_atualizacao_dias } = parsed.data;
  try {
    if (tipo === "filtros") {
      const { data, error } = await db
        .from("crm_stages")
        .select("id,name,pipeline_id")
        .eq("organization_id", authz.org.orgId)
        .eq("is_archived", false)
        .order("position");
      if (error) throw error;
      return ok({ etapas: data ?? [] }, { requestId, meta: resultadoSimples("consulta") });
    }
    if (tipo === "indicadores") {
      const resumo = await resumoDeOportunidades(db, authz.org.orgId, new Date(), periodo);
      return ok(resumo, { requestId, meta: resultadoSimples("consulta") });
    }
    const desde = new Date(Date.now() - periodo * 86400000).toISOString();
    const consulta = db
      .from("crm_leads")
      .select("id,title,status,stage_id,owner_user_id,updated_at,contacts:contact_id!inner()")
      .eq("contacts.is_personal", false)
      .eq("organization_id", authz.org.orgId)
      .gte("created_at", desde)
      .order("updated_at", { ascending: false })
      .limit(8);
    if (status) consulta.eq("status", status);
    if (etapa_id) consulta.eq("stage_id", etapa_id);
    if (responsavel_id) consulta.eq("owner_user_id", responsavel_id);
    if (sem_atualizacao_dias)
      consulta.lt(
        "updated_at",
        new Date(Date.now() - sem_atualizacao_dias * 86400000).toISOString(),
      );
    const { data, error } = await consulta;
    if (error) throw error;
    return ok(
      {
        oportunidades: data ?? [],
        periodo,
        status: status ?? null,
        consultado_em: new Date().toISOString(),
      },
      { requestId, meta: resultadoSimples("consulta") },
    );
  } catch {
    return fail(
      "studio_data_unavailable",
      "Não foi possível consultar os dados do CRM agora.",
      503,
      { requestId },
    );
  }
}
