import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { completeCall } from "@/lib/cadence/voice-call";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function PATCH(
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
  const { id: callId } = await params;
  const admin = createAdminClient();

  const body = await req.json().catch(() => null);
  if (!body?.status)
    return fail("validation_failed", "Campo status obrigatorio.", 422, { requestId, headers });

  const result = await completeCall(admin, org, callId, {
    status: body.status,
    durationSeconds: body.duration_seconds,
    recordingUrl: body.recording_url,
    transcript: body.transcript,
  });

  if (!result.ok)
    return fail("internal", result.error, 500, { requestId, headers });

  await audit({
    action: "voz.ligacao_completada",
    organizationId: org,
    actorUserId: auth.actor.type === "user" ? auth.actor.id : null,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "voice_call",
    resourceId: callId,
    metadata: { status: body.status },
    requestId,
  });

  return ok({ updated: true }, { requestId, headers });
}
