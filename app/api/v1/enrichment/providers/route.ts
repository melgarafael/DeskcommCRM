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
    resource: "enrichment_providers",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("enrichment_providers")
    .select("*")
    .eq("organization_id", org)
    .eq("is_active", true)
    .order("priority", { ascending: true });

  if (error) return fail("internal", "Erro ao listar providers de enriquecimento.", 500, { requestId, headers });

  return ok(data, { requestId, headers });
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "enrichment_providers",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const body = await req.json().catch(() => null);
  if (!body?.provider)
    return fail("validation_failed", "Campo obrigatorio: provider.", 422, { requestId, headers });

  const validProviders = ["econodata", "apollo", "hunter", "lusha", "snov", "custom"];
  if (!validProviders.includes(body.provider))
    return fail("validation_failed", `Provider invalido. Use: ${validProviders.join(", ")}`, 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("enrichment_providers")
    .insert({
      organization_id: org,
      provider: body.provider,
      api_key_encrypted: body.api_key_encrypted ?? null,
      priority: body.priority ?? 1,
      config: body.config ?? {},
    })
    .select()
    .single();

  if (error) return fail("internal", "Erro ao criar provider de enriquecimento.", 500, { requestId, headers });

  await audit({
    action: "enriquecimento.provider_criado",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "enrichment_provider",
    resourceId: data.id,
    metadata: { provider: data.provider, priority: data.priority },
    requestId,
  });

  return ok(data, { status: 201, requestId, headers });
}
