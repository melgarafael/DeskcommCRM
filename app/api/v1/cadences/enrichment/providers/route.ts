import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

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
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("enrichment_providers")
      .select("id, provider, priority, is_active, config, created_at, updated_at")
      .eq("organization_id", auth.organizationId)
      .order("priority", { ascending: true });

    if (error) return fail("internal", error.message, 500, requestId);
    return ok({ providers: data ?? [] });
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
    const { provider, api_key, priority, config } = body;
    if (!provider) return fail("validation", "provider obrigatorio", 400, requestId);

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("enrichment_providers")
      .upsert(
        {
          organization_id: auth.organizationId,
          provider,
          api_key_encrypted: api_key ?? null,
          priority: priority ?? 0,
          is_active: true,
          config: config ?? {},
          updated_at: new Date().toISOString(),
        },
        { onConflict: "organization_id,provider" },
      )
      .select()
      .single();

    if (error) return fail("internal", error.message, 500, requestId);

    await audit({
      action: "cadencia.enrichment_provider_saved",
      actor_type: "user",
      actor_id: auth.userId,
      organization_id: auth.organizationId,
      metadata: { provider, priority },
    });

    return ok(data, { status: 201 });
  } catch (err) {
    return fail("internal", err instanceof Error ? err.message : "Erro", 500, requestId);
  }
}
