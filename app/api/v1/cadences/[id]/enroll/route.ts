import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { enrollLeadSchema, bulkEnrollSchema } from "@/lib/cadence/types";
import { enrollLead } from "@/lib/cadence/enroll";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id: cadenceId } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);

  const bulkParsed = bulkEnrollSchema.safeParse(body);
  if (bulkParsed.success) {
    const admin = createAdminClient();
    const results = [];
    for (const leadId of bulkParsed.data.lead_ids) {
      const result = await enrollLead({
        admin,
        organizationId: org,
        cadenceId,
        leadId,
        contactId: null,
        assignedTo: bulkParsed.data.assigned_to ?? actorUserId,
        enrolledBy: actorUserId,
      });
      results.push({ lead_id: leadId, ...result });
    }

    const enrolled = results.filter((r) => r.ok).length;
    await audit({
      action: "cadencia.bulk_enrolled",
      organizationId: org,
      actorUserId,
      actorApiTokenId: auth.apiTokenId ?? null,
      resourceType: "cadence",
      resourceId: cadenceId,
      metadata: { total: results.length, enrolled },
      requestId,
    });

    return ok({ results, enrolled, failed: results.length - enrolled }, { requestId, headers });
  }

  const parsed = enrollLeadSchema.safeParse(body);
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos para enrollment.", 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const result = await enrollLead({
    admin,
    organizationId: org,
    cadenceId,
    leadId: parsed.data.lead_id,
    contactId: parsed.data.contact_id ?? null,
    assignedTo: parsed.data.assigned_to ?? actorUserId,
    startDate: parsed.data.start_date,
    enrolledBy: actorUserId,
  });

  if (!result.ok) {
    const status = result.error === "lead_already_enrolled" ? 409 : 400;
    return fail(result.error, result.cadence_name ?? result.error, status, {
      requestId,
      headers,
    });
  }

  await audit({
    action: "cadencia.lead_inscrito",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence_enrollment",
    resourceId: result.enrollment_id,
    metadata: { cadence_id: cadenceId, lead_id: parsed.data.lead_id },
    requestId,
  });

  return ok(result, { requestId, headers });
}
