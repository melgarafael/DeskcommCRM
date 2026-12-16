import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRequiredFieldsForWin, type RequiredFieldConfig } from "@/lib/cadence/required-fields";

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
  const admin = createAdminClient();

  const fields = await getRequiredFieldsForWin(admin, auth.organizationId);
  return ok(fields, { requestId, headers });
}

export async function PUT(req: NextRequest) {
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
  if (!body || !Array.isArray(body.fields)) {
    return fail("validation_failed", "Campo obrigatorio: fields (array).", 422, {
      requestId,
      headers,
    });
  }

  for (const f of body.fields as RequiredFieldConfig[]) {
    if (!f.field || !f.label || !f.type) {
      return fail("validation_failed", "Cada campo deve ter field, label e type.", 422, {
        requestId,
        headers,
      });
    }
  }

  const admin = createAdminClient();

  const { data: orgData } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org)
    .single();

  const currentSettings = (orgData?.settings as Record<string, unknown>) ?? {};
  const newSettings = {
    ...currentSettings,
    required_fields_for_win: body.fields,
  };

  const { error } = await admin
    .from("organizations")
    .update({ settings: newSettings })
    .eq("id", org);

  if (error)
    return fail("internal", "Erro ao atualizar campos obrigatorios.", 500, { requestId, headers });

  await audit({
    action: "cadencia.required_fields_updated",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "organization",
    resourceId: org,
    metadata: { fields_count: body.fields.length },
    requestId,
  });

  return ok(body.fields, { requestId, headers });
}
