import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateForecast } from "@/lib/cadence/forecast";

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
  const actorUserId = auth.actor.type === "user" ? auth.actor.id : null;

  const url = new URL(req.url);
  const now = new Date();
  const month = Number(url.searchParams.get("month") || (now.getMonth() + 1));
  const year = Number(url.searchParams.get("year") || now.getFullYear());

  if (month < 1 || month > 12 || year < 2020 || year > 2100) {
    return fail("validation_failed", "Mes (1-12) e ano (2020-2100) invalidos.", 422, {
      requestId,
      headers,
    });
  }

  const admin = createAdminClient();
  const result = await generateForecast(admin, org, month, year);

  if (!result.ok) {
    return fail("internal", result.error, 500, { requestId, headers });
  }

  await audit({
    action: "cadencia.forecast_gerado",
    organizationId: org,
    actorUserId,
    actorApiTokenId: auth.apiTokenId ?? null,
    resourceType: "cadence",
    resourceId: null,
    metadata: { month, year, predicted: result.data.predictedRevenue, deals: result.data.dealsCount },
    requestId,
  });

  return ok(result.data, { requestId, headers });
}
