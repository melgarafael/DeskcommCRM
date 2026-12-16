import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { resolveAuthDual } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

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

  const { searchParams } = new URL(req.url);
  const leadId = searchParams.get("lead_id");
  const provider = searchParams.get("provider");
  const limit = Math.min(parseInt(searchParams.get("limit") ?? "50", 10) || 50, 200);
  const offset = parseInt(searchParams.get("offset") ?? "0", 10) || 0;

  let query = admin
    .from("enrichment_logs")
    .select("*", { count: "exact" })
    .eq("organization_id", org)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (leadId) query = query.eq("lead_id", leadId);
  if (provider) query = query.eq("provider", provider);

  const { data, error, count } = await query;

  if (error) return fail("internal", "Erro ao listar logs de enriquecimento.", 500, { requestId, headers });

  return ok(data, { requestId, headers, meta: { total: count, has_more: (count ?? 0) > offset + limit } });
}
