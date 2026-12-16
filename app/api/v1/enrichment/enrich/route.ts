import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { runWaterfall } from "@/lib/cadence/enrichment";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "enrichment",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body?.lead_id)
    return fail("validation_failed", "Campo obrigatorio: lead_id.", 422, { requestId, headers });

  const admin = createAdminClient();
  const result = await runWaterfall(admin, org, body.lead_id, body.contact_id ?? null);

  if (!result.ok)
    return fail("internal", result.error, 500, { requestId, headers });

  await audit({
    action: "enriquecimento.executado",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "crm_lead",
    resourceId: body.lead_id,
    metadata: { fieldsEnriched: result.fieldsEnriched },
    requestId,
  });

  return ok(result, { requestId, headers });
}
