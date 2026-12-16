import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateForecast } from "@/lib/cadence/forecast";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, { requestId, resource: "cadences", role: "admin", scope: "mcp:read" });
  if (!auth.ok) return auth.response;
  try {
    const url = new URL(req.url);
    const days = Math.min(Number(url.searchParams.get("days") || "30"), 90);
    const admin = createAdminClient();
    const forecast = await generateForecast(admin, auth.organizationId, days);
    await audit({ action: "cadencia.forecast_generated", actor_type: "user", actor_id: auth.userId, organization_id: auth.organizationId, metadata: { period_days: days, confidence: forecast.confidence } });
    return ok({ forecast }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return fail("internal", err instanceof Error ? err.message : "Erro ao gerar forecast", 500, requestId);
  }
}
