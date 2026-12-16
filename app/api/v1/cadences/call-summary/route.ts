import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { summarizeCall, getCallSummary } from "@/lib/cadence/call-summary";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(req.url);
    const activityId = url.searchParams.get("activity_id");
    if (!activityId) return fail("validation", "activity_id obrigatorio", 400, requestId);

    const admin = createAdminClient();
    const summary = await getCallSummary(admin, auth.organizationId, activityId);

    if (!summary) return fail("not_found", "Resumo nao encontrado", 404, requestId);
    return ok({ summary });
  } catch (err) {
    return fail("internal", err instanceof Error ? err.message : "Erro", 500, requestId);
  }
}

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
    const { activity_id, transcription, duration_seconds } = body;

    if (!activity_id) return fail("validation", "activity_id obrigatorio", 400, requestId);
    if (!transcription) return fail("validation", "transcription obrigatoria", 400, requestId);

    const admin = createAdminClient();
    const summary = await summarizeCall(
      admin,
      auth.organizationId,
      activity_id,
      transcription,
      duration_seconds ?? 0,
    );

    await audit({
      action: "cadencia.call_summarized",
      actor_type: "user",
      actor_id: auth.userId,
      organization_id: auth.organizationId,
      metadata: { activity_id, sentiment: summary.sentiment },
    });

    return ok({ summary }, { status: 201 });
  } catch (err) {
    return fail(
      "internal",
      err instanceof Error ? err.message : "Erro ao resumir ligacao",
      500,
      requestId,
    );
  }
}
