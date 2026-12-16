import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { enrichLead } from "@/lib/cadence/enrichment";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const leadId = body.lead_id as string;
    if (!leadId) return fail("validation", "lead_id obrigatorio", 400, requestId);

    const admin = createAdminClient();
    const result = await enrichLead(admin, auth.organizationId, leadId);

    await audit({
      action: "cadencia.lead_enriched",
      actor_type: "user",
      actor_id: auth.userId,
      organization_id: auth.organizationId,
      metadata: { lead_id: leadId, fields: result.enriched_fields },
    });

    return ok(result);
  } catch (err) {
    return fail(
      "internal",
      err instanceof Error ? err.message : "Erro ao enriquecer lead",
      500,
      requestId,
    );
  }
}
