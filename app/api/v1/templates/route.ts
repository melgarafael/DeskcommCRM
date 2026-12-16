import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createTemplateSchema } from "@/lib/cadence/types";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "templates",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const url = new URL(req.url);
  const activityType = url.searchParams.get("activity_type");
  const category = url.searchParams.get("category");

  let query = admin
    .from("activity_templates")
    .select("*")
    .eq("organization_id", org)
    .order("name");

  if (activityType) query = query.eq("activity_type", activityType);
  if (category) query = query.eq("category", category);

  const { data, error } = await query;

  if (error) return fail("internal", "Erro ao listar templates.", 500, { requestId, headers });

  return ok(data, { requestId, headers });
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "templates",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = createTemplateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos para criar template.", 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("activity_templates")
    .insert({
      organization_id: org,
      created_by: actorUserId,
      ...parsed.data,
    })
    .select()
    .single();

  if (error) return fail("internal", "Erro ao criar template.", 500, { requestId, headers });

  await audit({
    action: "template.created",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "activity_template",
    resourceId: data.id,
    metadata: { name: data.name, activity_type: data.activity_type },
    requestId,
  });

  return ok(data, { requestId, headers });
}
