import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

const PROVIDER_NAMES = ["econodata", "apollo", "hunter", "lusha", "snov", "custom"] as const;

const createProviderSchema = z.object({
  provider: z.enum(PROVIDER_NAMES),
  api_key_encrypted: z.string().max(2000).nullable().optional(),
  priority: z.number().int().min(0).max(100).default(0),
  is_active: z.boolean().default(true),
  config: z.record(z.string(), z.unknown()).default({}),
});

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "enrichment",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const org = auth.organizationId;
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("enrichment_providers")
    .select("id, provider, priority, is_active, config, created_at, updated_at")
    .eq("organization_id", org)
    .order("priority", { ascending: true });

  if (error) return fail("internal", "Erro ao listar provedores de enriquecimento.", 500, { requestId, headers });

  return ok(data, { requestId, headers });
}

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

  const parsed = createProviderSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Dados invalidos para criar provedor de enriquecimento.", 422, {
      requestId,
      headers,
    });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("enrichment_providers")
    .insert({
      organization_id: org,
      ...parsed.data,
    })
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      return fail("conflict", "Provedor ja configurado para esta organizacao.", 409, { requestId, headers });
    }
    return fail("internal", "Erro ao criar provedor de enriquecimento.", 500, { requestId, headers });
  }

  await audit({
    action: "enrichment.provider_created",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "enrichment_provider",
    resourceId: data.id,
    metadata: { provider: data.provider, priority: data.priority },
    requestId,
  });

  return ok(data, { requestId, headers });
}
