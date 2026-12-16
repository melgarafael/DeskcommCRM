import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "voice_agent_scripts",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("voice_agent_scripts")
    .select("*")
    .eq("organization_id", org)
    .order("created_at", { ascending: false });

  if (error) return fail("internal", "Erro ao listar scripts.", 500, { requestId, headers });

  return ok(data, { requestId, headers });
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "voice_agent_scripts",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body?.name || !body?.methodology)
    return fail("validation_failed", "Campos obrigatorios: name, methodology.", 422, { requestId, headers });

  const validMethods = ["bant", "spin", "custom"];
  if (!validMethods.includes(body.methodology))
    return fail("validation_failed", `Metodologia invalida. Use: ${validMethods.join(", ")}`, 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("voice_agent_scripts")
    .insert({
      organization_id: org,
      name: body.name,
      methodology: body.methodology,
      opening: body.opening ?? "",
      questions: body.questions ?? [],
      objection_handlers: body.objection_handlers ?? [],
      closing_qualified: body.closing_qualified ?? "",
      closing_not_qualified: body.closing_not_qualified ?? "",
      voice_id: body.voice_id ?? null,
      language: body.language ?? "pt-BR",
    })
    .select()
    .single();

  if (error) return fail("internal", "Erro ao criar script.", 500, { requestId, headers });

  await audit({
    action: "voz_ia.script_criado",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "voice_agent_script",
    resourceId: data.id,
    metadata: { name: data.name, methodology: data.methodology },
    requestId,
  });

  return ok(data, { status: 201, requestId, headers });
}
