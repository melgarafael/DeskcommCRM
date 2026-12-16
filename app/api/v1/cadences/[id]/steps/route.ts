import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createStepSchema, AUTOMATIC_ACTIVITY_TYPES } from "@/lib/cadence/types";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id } = await params;
  const admin = createAdminClient();

  const { data: cadence } = await admin
    .from("cadences")
    .select("id")
    .eq("id", id)
    .eq("organization_id", org)
    .single();

  if (!cadence)
    return fail("not_found", "Cadencia nao encontrada.", 404, { requestId, headers });

  const { data: steps, error } = await admin
    .from("cadence_steps")
    .select("*, activity_templates(id, name, activity_type, category)")
    .eq("cadence_id", id)
    .order("day_number")
    .order("step_order");

  if (error) return fail("internal", "Erro ao listar passos.", 500, { requestId, headers });

  return ok(steps, { requestId, headers });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = createStepSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos para criar passo.", 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();

  const { data: cadence } = await admin
    .from("cadences")
    .select("id")
    .eq("id", id)
    .eq("organization_id", org)
    .single();

  if (!cadence)
    return fail("not_found", "Cadencia nao encontrada.", 404, { requestId, headers });

  const stepData = { ...parsed.data };
  if (stepData.is_automatic === undefined) {
    stepData.is_automatic = AUTOMATIC_ACTIVITY_TYPES.has(stepData.activity_type);
  }

  const { data, error } = await admin
    .from("cadence_steps")
    .insert({ cadence_id: id, ...stepData })
    .select()
    .single();

  if (error) {
    if (error.code === "23505")
      return fail(
        "conflict",
        "Ja existe um passo neste dia e ordem.",
        409,
        { requestId, headers },
      );
    return fail("internal", "Erro ao criar passo.", 500, { requestId, headers });
  }

  await audit({
    action: "cadencia.step_created",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence_step",
    resourceId: data.id,
    metadata: { cadence_id: id, day_number: data.day_number, activity_type: data.activity_type },
    requestId,
  });

  return ok(data, { requestId, headers });
}
