import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const url = new URL(req.url);
  const monthParam = url.searchParams.get("month");
  const month = monthParam ?? new Date().toISOString().slice(0, 7) + "-01";

  const { data: goals, error } = await admin
    .from("sdr_goals")
    .select("*")
    .eq("organization_id", org)
    .eq("month", month)
    .order("created_at", { ascending: false });

  if (error) return fail("internal", "Erro ao listar metas.", 500, { requestId, headers });

  return ok(goals, { requestId, headers });
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (
    !body ||
    typeof body.user_id !== "string" ||
    typeof body.month !== "string" ||
    typeof body.opportunity_goal !== "number" ||
    typeof body.conversion_rate_goal !== "number"
  ) {
    return fail("validation_failed", "Campos obrigatorios: user_id, month, opportunity_goal, conversion_rate_goal.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("sdr_goals")
    .upsert(
      {
        organization_id: org,
        user_id: body.user_id,
        month: body.month,
        opportunity_goal: body.opportunity_goal,
        conversion_rate_goal: body.conversion_rate_goal,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,user_id,month" },
    )
    .select()
    .single();

  if (error) return fail("internal", "Erro ao salvar meta.", 500, { requestId, headers });

  await audit({
    action: "cadencia.goal_set",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "sdr_goal",
    resourceId: data.id,
    metadata: {
      user_id: body.user_id,
      month: body.month,
      opportunity_goal: body.opportunity_goal,
      conversion_rate_goal: body.conversion_rate_goal,
    },
    requestId,
  });

  return ok(data, { requestId, headers });
}
