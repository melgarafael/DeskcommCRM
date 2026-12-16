import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createCadenceSchema } from "@/lib/cadence/types";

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
  const admin = createAdminClient();

  const { data: cadences, error } = await admin
    .from("cadences")
    .select("*")
    .eq("organization_id", org)
    .neq("status", "arquivada")
    .order("created_at", { ascending: false });

  if (error) return fail("internal", "Erro ao listar cadencias.", 500, { requestId, headers });

  const { data: counts } = await admin
    .from("cadence_enrollments")
    .select("cadence_id, status")
    .eq("organization_id", org)
    .in("status", ["waiting_start", "in_progress", "paused"]);

  const countMap = new Map<string, number>();
  for (const row of counts ?? []) {
    countMap.set(row.cadence_id, (countMap.get(row.cadence_id) ?? 0) + 1);
  }

  const result = cadences.map((c) => ({
    ...c,
    active_leads: countMap.get(c.id) ?? 0,
  }));

  return ok(result, { requestId, headers });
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
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const parsed = createCadenceSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos para criar cadencia.", 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("cadences")
    .insert({
      organization_id: org,
      created_by: actorUserId,
      ...parsed.data,
    })
    .select()
    .single();

  if (error) return fail("internal", "Erro ao criar cadencia.", 500, { requestId, headers });

  await audit({
    action: "cadencia.created",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence",
    resourceId: data.id,
    metadata: { name: data.name, type: data.type },
    requestId,
  });

  return ok(data, { requestId, headers });
}
