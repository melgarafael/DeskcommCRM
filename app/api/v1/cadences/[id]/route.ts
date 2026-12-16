import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { updateCadenceSchema } from "@/lib/cadence/types";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "cadences",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const { id } = await params;
  const admin = createAdminClient();

  const { data: cadence, error } = await admin
    .from("cadences")
    .select("*")
    .eq("id", id)
    .eq("organization_id", org)
    .single();

  if (error || !cadence)
    return fail("not_found", "Cadencia nao encontrada.", 404, { requestId, headers });

  const [stepsRes, enrollRes] = await Promise.all([
    admin
      .from("cadence_steps")
      .select("*")
      .eq("cadence_id", id)
      .order("day_number")
      .order("step_order"),
    admin
      .from("cadence_enrollments")
      .select("id, status")
      .eq("cadence_id", id)
      .eq("organization_id", org),
  ]);

  const enrollments = enrollRes.data ?? [];
  const summary = {
    total: enrollments.length,
    waiting_start: enrollments.filter((e) => e.status === "waiting_start").length,
    in_progress: enrollments.filter((e) => e.status === "in_progress").length,
    finished: enrollments.filter((e) => e.status === "finished").length,
    won: enrollments.filter((e) => e.status === "won").length,
    lost: enrollments.filter((e) => e.status === "lost").length,
    paused: enrollments.filter((e) => e.status === "paused").length,
  };

  return ok(
    { ...cadence, steps: stepsRes.data ?? [], enrollment_summary: summary },
    { requestId, headers },
  );
}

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
  const { id } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = updateCadenceSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos.", 422, { requestId, headers });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("cadences")
    .update({ ...parsed.data, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", org)
    .select()
    .single();

  if (error || !data)
    return fail("not_found", "Cadencia nao encontrada.", 404, { requestId, headers });

  await audit({
    action: "cadencia.updated",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence",
    resourceId: id,
    metadata: parsed.data,
    requestId,
  });

  return ok(data, { requestId, headers });
}

export async function DELETE(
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
  const { id } = await params;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("cadences")
    .update({ status: "arquivada", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", org)
    .select("id, name")
    .single();

  if (error || !data)
    return fail("not_found", "Cadencia nao encontrada.", 404, { requestId, headers });

  await audit({
    action: "cadencia.deleted",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence",
    resourceId: id,
    metadata: { name: data.name },
    requestId,
  });

  return ok({ archived: true }, { requestId, headers });
}
