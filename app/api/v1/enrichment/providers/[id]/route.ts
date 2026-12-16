import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Params) {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "enrichment_providers",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body) return fail("validation_failed", "Body vazio.", 422, { requestId, headers });

  const allowed = ["provider", "api_key_encrypted", "priority", "is_active", "config"];
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const key of allowed) {
    if (body[key] !== undefined) updates[key] = body[key];
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("enrichment_providers")
    .update(updates)
    .eq("id", id)
    .eq("organization_id", org)
    .select()
    .single();

  if (error) return fail("not_found", "Provider nao encontrado.", 404, { requestId, headers });

  await audit({
    action: "enriquecimento.provider_atualizado",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "enrichment_provider",
    resourceId: id,
    metadata: updates,
    requestId,
  });

  return ok(data, { requestId, headers });
}

export async function DELETE(req: NextRequest, ctx: Params) {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "enrichment_providers",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const admin = createAdminClient();
  const { error } = await admin
    .from("enrichment_providers")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", org);

  if (error) return fail("not_found", "Provider nao encontrado.", 404, { requestId, headers });

  await audit({
    action: "enriquecimento.provider_removido",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "enrichment_provider",
    resourceId: id,
    metadata: {},
    requestId,
  });

  return ok({ deleted: true }, { requestId, headers });
}
