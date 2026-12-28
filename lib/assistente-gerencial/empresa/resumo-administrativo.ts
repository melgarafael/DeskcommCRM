import "server-only";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import type { Sessao } from "./acesso";
import { resumoRestrito } from "./resumos-restritos";
// Sistemas com colunas ausentes podem falhar na tela inteira. Não prosseguir
// em recusas de acesso. A Prospecção usa o mesmo pool da rota após conferir a sessão.
export async function resumoAdministrativo(c: Sessao, area: "tokens" | "prospeccao") {
  const auth = await requireRole("admin", {
    requestId: c.requestId,
    resource: area === "tokens" ? "api_tokens" : "prospecting",
  });
  if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario) return null;
  const db = await createClient();
  const base = { area, estado: "parcial", consulta_nativa: "indisponivel" };
  if (area === "tokens") {
    const { data, error, count } = await db
      .from("api_tokens")
      .select("scopes,expires_at,revoked_at", { count: "exact" })
      .eq("organization_id", c.org)
      .order("created_at", { ascending: false })
      .limit(12);
    if (error || !data || count === null) return null;
    return { ...base, total: count, ...resumoRestrito("tokens", data) };
  }
  // A migração 0369 restringe as duas tabelas ao servidor.
  const { getRequestPool } = await import("@/lib/agent-engine/db/request-pool");
  const { rows } = await getRequestPool().query<{ campanhas: number; candidatos: number }>(
    "select (select count(*)::int from prospecting_campaigns where organization_id=$1) campanhas, (select count(*)::int from prospecting_candidates where organization_id=$1) candidatos",
    [auth.org.orgId],
  );
  return rows[0] ? { ...base, campanhas: rows[0].campanhas, candidatos: rows[0].candidatos } : null;
}
