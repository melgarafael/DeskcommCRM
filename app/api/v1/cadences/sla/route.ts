import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { calculateSlaStatus, getDefaultSlaConfig, type SlaConfig } from "@/lib/cadence/sla";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

async function getSlaConfig(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string
): Promise<SlaConfig> {
  const { data } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .single();

  if (!data?.settings) return getDefaultSlaConfig();
  const settings = data.settings as Record<string, unknown>;
  return (settings.sla_config as SlaConfig) ?? getDefaultSlaConfig();
}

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

  const url = new URL(req.url);
  const leadId = url.searchParams.get("lead_id");

  const admin = createAdminClient();
  const config = await getSlaConfig(admin, org);

  if (!leadId) {
    return ok({ config }, { requestId, headers });
  }

  const { data: lead, error } = await admin
    .from("leads")
    .select("id, created_at, first_contact_at")
    .eq("id", leadId)
    .eq("organization_id", org)
    .single();

  if (error || !lead) {
    return fail("not_found", "Lead nao encontrado.", 404, { requestId, headers });
  }

  const status = calculateSlaStatus(
    lead.created_at,
    lead.first_contact_at ?? null,
    config
  );

  return ok({ config, lead_id: lead.id, ...status }, { requestId, headers });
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
  if (
    !body ||
    typeof body.max_response_time_minutes !== "number" ||
    typeof body.warning_threshold_minutes !== "number"
  ) {
    return fail(
      "validation_failed",
      "Campos obrigatorios: max_response_time_minutes, warning_threshold_minutes.",
      422,
      { requestId, headers }
    );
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
    sla_config: {
      max_response_time_minutes: body.max_response_time_minutes,
      warning_threshold_minutes: body.warning_threshold_minutes,
    },
  };

  const { error } = await admin
    .from("organizations")
    .update({ settings: newSettings })
    .eq("id", org);

  if (error)
    return fail("internal", "Erro ao atualizar config de SLA.", 500, { requestId, headers });

  await audit({
    action: "cadencia.sla_config_updated",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "organization",
    resourceId: org,
    metadata: {
      max_response_time_minutes: body.max_response_time_minutes,
      warning_threshold_minutes: body.warning_threshold_minutes,
    },
    requestId,
  });

  return ok(newSettings.sla_config, { requestId, headers });
}
