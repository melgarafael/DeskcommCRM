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
    resource: "fit_score_rules",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const { data: rules, error } = await admin
    .from("fit_score_rules")
    .select("*")
    .eq("organization_id", org)
    .eq("is_active", true)
    .order("created_at", { ascending: false });

  if (error) return fail("internal", "Erro ao listar regras de fit score.", 500, { requestId, headers });

  return ok(rules, { requestId, headers });
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "fit_score_rules",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body?.field || !body?.operator || body?.value === undefined || body?.points === undefined)
    return fail("validation_failed", "Campos obrigatorios: field, operator, value, points.", 422, {
      requestId,
      headers,
    });

  const validOperators = ["equals", "contains", "gt", "lt", "in"];
  if (!validOperators.includes(body.operator))
    return fail("validation_failed", `Operator invalido. Use: ${validOperators.join(", ")}`, 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("fit_score_rules")
    .insert({
      organization_id: org,
      field: body.field,
      operator: body.operator,
      value: String(body.value),
      points: Number(body.points),
    })
    .select()
    .single();

  if (error) return fail("internal", "Erro ao criar regra de fit score.", 500, { requestId, headers });

  await audit({
    action: "cadencia.fit_score_rule_created",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "fit_score_rule",
    resourceId: data.id,
    metadata: { field: data.field, operator: data.operator, points: data.points },
    requestId,
  });

  return ok(data, { requestId, headers });
}
