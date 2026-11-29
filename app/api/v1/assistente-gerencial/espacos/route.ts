import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { audit } from "@/lib/audit";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ok } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";
import { espacoStudioSchema } from "@/lib/assistente-gerencial/studio/espaco-salvo";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/studio/modulo";

export async function GET() {
  const requestId = randomUUID();
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const db = await createClient();
  const { data, error } = await db
    .from("studio_spaces")
    .select("id,name,created_at,updated_at")
    .eq("organization_id", auth.org.orgId)
    .order("updated_at", { ascending: false });
  return error
    ? fail("studio_unavailable", "Não foi possível abrir seus espaços.", 503, { requestId })
    : ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const parsed = espacoStudioSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Espaço inválido.", 422, { requestId });
  const db = await createClient();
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
    : ok(data, { requestId, status: 201 });
}
