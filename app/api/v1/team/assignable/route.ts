/**
 * GET /api/v1/team/assignable — destinos válidos de transferência de conversa
 * (G3-01, ReassignDialog): membros ativos agent+ da org ativa.
 *
 * Exceção deliberada e MÍNIMA à matriz spec 13 §4 (team read = manager+): um
 * agent precisa escolher o destino pra transferir (decisão G1-06d). Exposto o
 * mínimo — user_id, nome e role. Sem e-mail, sem last_sign_in (LGPD/PII).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { createAdminClient } from "@/lib/supabase/admin";
import { isServiceRoleConfigured } from "@/lib/audit";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

export const dynamic = "force-dynamic";

interface AssignableMember {
  user_id: string;
  role: string;
  full_name: string | null;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "team",
    role: "agent",
    scope: "config:read",
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "team_assignable", requestId);
  if (teto) return teto;
  const orgId = authz.organizationId; // fonte confiável (token ou cookie validado)

  // A RLS de user_organizations só mostra o próprio membership a um agent —
  // admin client filtrado manualmente pela org resolvida acima (doutrina:
  // service role + filtro explícito de organization_id de fonte confiável).
  // Sem service role, o client da sessão lê o próprio vínculo e os nomes vêm
  // nulos (degradação declarada, como antes).
  const admin = isServiceRoleConfigured() ? createAdminClient() : null;
  const client = admin ?? authz.supabase;
  const { data: rows, error } = await client
    .from("user_organizations")
    .select("user_id, role")
    .eq("organization_id", orgId)
    .is("revoked_at", null)
    // Convite ainda não aceito não é membro ativo: não recebe conversa, tarefa nem carteira.
    // Mesma régua da função `fn_definir_carteira_do_cliente` e de `/team/[user_id]/interface`.
    .not("accepted_at", "is", null)
    .neq("role", "viewer")
    .order("created_at", { ascending: true });

  if (error) return fail("internal_error", error.message, 500, { requestId });

  const memberships = (rows ?? []) as Array<{ user_id: string; role: string }>;

  if (!admin || memberships.length === 0) {
    const degraded: AssignableMember[] = memberships.map((m) => ({ ...m, full_name: null }));
    return ok(degraded, { requestId });
  }

  // #4326 (item 3): o nome sai de UMA consulta a `fn_nomes_dos_membros`, não de
  // um `auth.admin.getUserById` por pessoa — o seletor de responsável do funil e
  // do Inbox custava N idas ao GoTrue para montar N strings que o banco já tem.
  const nomes = await nomesDosAtendentesCom(admin, orgId, memberships.map((m) => m.user_id));
  const members: AssignableMember[] = memberships.map((m) => ({
    ...m,
    full_name: nomes.get(m.user_id) ?? null,
  }));
  return ok(members, { requestId });
}
