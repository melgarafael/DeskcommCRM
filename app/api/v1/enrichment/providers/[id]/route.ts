import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

const updateProviderSchema = z.object({
  api_key_encrypted: z.string().max(2000).nullable().optional(),
  priority: z.number().int().min(0).max(100).optional(),
  is_active: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Params) {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "enrichment",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = updateProviderSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos para atualizar provedor.", 422, { requestId, headers });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("enrichment_providers")
    .update({ ...parsed.data, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", org)
    .select()
    .single();

  if (error || !data) return fail("not_found", "Provedor nao encontrado.", 404, { requestId, headers });

  await audit({
    action: "enrichment.provider_updated",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "enrichment_provider",
    resourceId: data.id,
    metadata: { provider: data.provider, changes: Object.keys(parsed.data) },
    requestId,
  });

  return ok(data, { requestId, headers });
}

export async function DELETE(req: NextRequest, ctx: Params) {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "enrichment",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("enrichment_providers")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", org)
    .select("id, provider")
    .single();

  if (error || !data) return fail("not_found", "Provedor nao encontrado.", 404, { requestId, headers });

  await audit({
    action: "enrichment.provider_deleted",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "enrichment_provider",
    resourceId: data.id,
    metadata: { provider: data.provider },
    requestId,
  });

  return ok({ deleted: true }, { requestId, headers });
}
