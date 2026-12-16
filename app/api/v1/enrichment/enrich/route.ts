import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { enrichLead } from "@/lib/cadence/enrichment";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

const enrichSchema = z.union([
  z.object({ lead_id: z.string().uuid() }),
  z.object({ lead_ids: z.array(z.string().uuid()).min(1).max(50) }),
]);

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

  const parsed = enrichSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Envie lead_id ou lead_ids (max 50).", 422, { requestId, headers });

  const admin = createAdminClient();
  const input = parsed.data;
  const leadIds = "lead_ids" in input ? input.lead_ids : [input.lead_id];
  const isBulk = leadIds.length > 1;

  const results: Array<{
    lead_id: string;
    enriched_fields: string[];
    results: Record<string, unknown>;
  }> = [];

  for (const leadId of leadIds) {
    const r = await enrichLead(admin, org, leadId);
    results.push({ lead_id: leadId, ...r });
  }

  const totalEnriched = results.filter((r) => r.enriched_fields.length > 0).length;

  const auditAction = isBulk ? "enrichment.bulk_enriched" : "enrichment.lead_enriched";
  await audit({
    action: auditAction,
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "lead",
    resourceId: isBulk ? null : leadIds[0],
    metadata: {
      total_leads: leadIds.length,
      total_enriched: totalEnriched,
    },
    requestId,
  });

  return ok(results, { requestId, headers });
}
