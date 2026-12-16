import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateRecommendations } from "@/lib/cadence/guided-selling";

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
    const url = new URL(req.url);
    const limit = Math.min(Number(url.searchParams.get("limit") || "5"), 20);

    const recommendations = await generateRecommendations(
      admin,
      auth.organizationId,
      auth.userId,
      limit,
    );

    await audit({
      action: "cadencia.recommendations_generated",
      actor_type: "user",
      actor_id: auth.userId,
      organization_id: auth.organizationId,
      metadata: { count: recommendations.length, limit },
    });

    return ok({ recommendations }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return fail(
      "internal",
      err instanceof Error ? err.message : "Erro ao gerar recomendacoes",
      500,
      requestId,
    );
  }
}
