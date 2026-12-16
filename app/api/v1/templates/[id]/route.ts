import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { updateTemplateSchema } from "@/lib/cadence/types";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "templates",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id } = await params;
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("activity_templates")
    .select("*")
    .eq("id", id)
    .eq("organization_id", org)
    .single();

  if (error || !data)
    return fail("not_found", "Template nao encontrado.", 404, { requestId, headers });

  return ok(data, { requestId, headers });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "templates",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = updateTemplateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos.", 422, { requestId, headers });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("activity_templates")
    .update({ ...parsed.data, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", org)
    .select()
    .single();

  if (error || !data)
    return fail("not_found", "Template nao encontrado.", 404, { requestId, headers });

  await audit({
    action: "template.updated",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "activity_template",
    resourceId: id,
    metadata: parsed.data,
    requestId,
  });

  return ok(data, { requestId, headers });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "templates",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const admin = createAdminClient();

  const { data: inUse } = await admin
    .from("cadence_steps")
    .select("id")
    .eq("template_id", id)
    .limit(1);

  if (inUse && inUse.length > 0) {
    return fail(
      "conflict",
      "Template em uso por cadencias. Remova dos passos antes de excluir.",
      409,
      { requestId, headers },
    );
  }

  const { error } = await admin
    .from("activity_templates")
    .delete()
    .eq("id", id)
    .eq("organization_id", org);

  if (error) return fail("internal", "Erro ao excluir template.", 500, { requestId, headers });

  await audit({
    action: "template.deleted",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "activity_template",
    resourceId: id,
    metadata: {},
    requestId,
  });

  return ok({ deleted: true }, { requestId, headers });
}
