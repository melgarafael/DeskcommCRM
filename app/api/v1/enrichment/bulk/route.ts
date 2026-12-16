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
  if (!body?.lead_ids || !Array.isArray(body.lead_ids) || body.lead_ids.length === 0)
    return fail("validation_failed", "Campo obrigatorio: lead_ids (array nao vazio).", 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const results: { leadId: string; ok: boolean; fieldsEnriched?: string[]; error?: string }[] = [];

  for (const leadId of body.lead_ids) {
    const result = await runWaterfall(admin, org, leadId);
    if (result.ok) {
      results.push({ leadId, ok: true, fieldsEnriched: result.fieldsEnriched });
    } else {
      results.push({ leadId, ok: false, error: result.error });
    }
  }

  await audit({
    action: "enriquecimento.bulk",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "crm_lead",
    resourceId: null,
    metadata: {
      total: body.lead_ids.length,
      succeeded: results.filter((r) => r.ok).length,
    },
    requestId,
  });

  return ok(results, { requestId, headers });
}
