import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { getDefaultSlaConfig, type SlaConfig } from "@/lib/cadence/sla";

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
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const url = new URL(req.url);
  const periodStart = url.searchParams.get("period_start");
  const periodEnd = url.searchParams.get("period_end");

  if (!periodStart || !periodEnd) {
    return fail("validation_failed", "period_start e period_end sao obrigatorios.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();

  const { data: orgData } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org)
    .single();

  const settings = (orgData?.settings as Record<string, unknown>) ?? {};
  const config: SlaConfig = (settings.sla_config as SlaConfig) ?? getDefaultSlaConfig();

  const { data: leads, error } = await admin
    .from("leads")
    .select("id, created_at, first_contact_at, source")
    .eq("organization_id", org)
    .eq("source", "inbound")
    .gte("created_at", periodStart)
    .lte("created_at", periodEnd);

  if (error)
    return fail("internal", "Erro ao buscar leads inbound.", 500, { requestId, headers });

  const inboundLeads = leads ?? [];
  const totalInbound = inboundLeads.length;
  let breachedCount = 0;
  let totalFirstContactMinutes = 0;
  let leadsWithContact = 0;

  for (const lead of inboundLeads) {
    const firstContactAt = lead.first_contact_at as string | null;
    if (firstContactAt) {
      const created = new Date(lead.created_at as string);
      const contacted = new Date(firstContactAt);
      const minutes = Math.round((contacted.getTime() - created.getTime()) / 60000);
      totalFirstContactMinutes += minutes;
      leadsWithContact++;
      if (minutes > config.max_response_time_minutes) breachedCount++;
    } else {
      const created = new Date(lead.created_at as string);
      const elapsed = Math.round((Date.now() - created.getTime()) / 60000);
      if (elapsed > config.max_response_time_minutes) breachedCount++;
    }
  }

  const avgFirstContactMinutes =
    leadsWithContact > 0 ? Math.round(totalFirstContactMinutes / leadsWithContact) : null;
  const complianceRate =
    totalInbound > 0 ? Math.round(((totalInbound - breachedCount) / totalInbound) * 10000) / 100 : 100;

  await audit({
    action: "cadencia.sla_metrics_viewed",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "sla",
    resourceId: null,
    metadata: { period_start: periodStart, period_end: periodEnd },
    requestId,
  });

  return ok(
    {
      total_inbound: totalInbound,
      breached_count: breachedCount,
      avg_first_contact_minutes: avgFirstContactMinutes,
      compliance_rate: complianceRate,
      config,
    },
    { requestId, headers }
  );
}
