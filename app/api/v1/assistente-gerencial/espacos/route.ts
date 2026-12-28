import { resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { audit } from "@/lib/audit";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ok } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { espacoStudioSchema } from "@/lib/assistente-gerencial/studio/espaco-salvo";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (
    req.headers.get("X-Editor-Org") !== auth.org.orgId ||
    req.headers.get("X-Editor-User") !== auth.user.id
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const corpo = await lerCorpoComTeto(req, 750_000, { requestId, idioma: auth.user.idioma });
  if (!corpo.ok) return corpo.response;
  const parsed = espacoStudioSchema.safeParse(await corpo.corpo.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Espaço inválido.", 422, { requestId });
  const db = createAdminClient();
  const { data, error } = await db
    .from("studio_spaces")
    .insert({
      ...parsed.data,
      organization_id: auth.org.orgId,
      created_by: auth.user.id,
    })
    .select("id,name,created_at,updated_at")
    .single();
  if (!error && data)
    void audit({
      action: "studio.space_created",
      actorUserId: auth.user.id,
      organizationId: auth.org.orgId,
      resourceType: "studio_spaces",
      resourceId: data.id,
      requestId,
    });
  return error || !data
    ? fail("studio_save_failed", "Não foi possível salvar o espaço.", 503, { requestId })
    : ok(data, { requestId, status: 201, meta: resultadoSimples("aceito") });
}
