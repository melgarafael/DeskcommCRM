import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRequiredFieldsForWin, validateRequiredFields } from "@/lib/cadence/required-fields";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;

  const body = await req.json().catch(() => null);
  if (!body || typeof body.lead_id !== "string") {
    return fail("validation_failed", "Campo obrigatorio: lead_id.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();

  const fields = await getRequiredFieldsForWin(admin, org);
  if (fields.length === 0) {
    return ok({ valid: true, missing: [] }, { requestId, headers });
  }

  const { data: lead, error } = await admin
    .from("leads")
    .select("*")
    .eq("id", body.lead_id)
    .eq("organization_id", org)
    .single();

  if (error || !lead) {
    return fail("not_found", "Lead nao encontrado.", 404, { requestId, headers });
  }

  const leadData = lead as Record<string, unknown>;
  const result = validateRequiredFields(fields, leadData);

  return ok(result, { requestId, headers });
}
