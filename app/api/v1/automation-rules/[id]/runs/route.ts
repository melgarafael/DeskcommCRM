/**
 * GET /api/v1/automation-rules/[id]/runs?limit=50 — histórico de execuções, desc.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { semExecucoesDePessoal } from "@/lib/automation/execucoes-sem-pessoal";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "automation_rules",
    role: "manager",
    scope: "config:read",
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "automation_rules_runs_da_regra", requestId);
  if (teto) return teto;

  const rawLimit = Number(req.nextUrl.searchParams.get("limit"));
  const limit = Math.min(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : DEFAULT_LIMIT, MAX_LIMIT);

  const supabase = authz.supabase;
  // #5278 — A LISTA ORDENA PELO BATIMENTO, NÃO PELO NASCIMENTO.
  //
  // Desde o #5099 a espera de uma regra para o mesmo evento é UMA linha:
  // `created_at` é desde quando ela espera e `retry_at` é a próxima
  // rechecagem. Ordenando por `created_at`, a espera longa e AINDA VIVA afunda
  // atrás de execuções novas, e a tela conta a história errada (parece parada
  // no tempo, quando foi rechecada há um minuto).
  //
  // `last_seen_at` desempata a favor de quem foi visto por último. `nullsFirst:
  // false` mantém a linha nula no FIM em vez de no topo (o `desc` do Postgres
  // põe NULL primeiro por padrão). Nulo só existe em linha que nenhum escritor
  // desta versão tocou (implantação escalonada com o motor antigo); o segundo
  // `order` é o fallback declarado: entre as nulos, vale o `created_at` de
  // sempre — e uma base SEM a coluna não é "toda nula", é consulta recusada
  // pelo PostgREST, por isso a migration tem de entrar antes do código.
  const { data, error } = await supabase
    .from("automation_rule_runs")
    .select("*")
    .eq("rule_id", id)
    .eq("organization_id", authz.organizationId)
    .order("last_seen_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return fail("internal_error", error.message, 500, { requestId });

  const execucoes = data ?? [];
  return ok(
    authz.via === "token" ? await semExecucoesDePessoal(authz.organizationId, execucoes) : execucoes,
    { requestId },
  );
}
