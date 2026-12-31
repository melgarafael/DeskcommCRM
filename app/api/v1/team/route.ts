import type { InterfaceSettings } from "@/lib/navigation/interface";
/**
 * GET /api/v1/team — list members of the active organization.
 *
 * Strategy: prefer the service-role admin client to enrich each membership
 * row with `auth.users` data (email, full_name, last_sign_in_at). When service
 * role is not configured (dev placeholder), degrade gracefully and return
 * memberships with `email = null` — the UI can still render role/status.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { loginsForaDoAlcance } from "@/lib/auth/alcance-do-login";
import { contasTrancadas } from "@/lib/auth/conta-trancada";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashEmail, isServiceRoleConfigured } from "@/lib/audit";

export const dynamic = "force-dynamic";

interface MembershipRow {
  interface_settings?: InterfaceSettings;
  user_id: string;
  role: string;
  invited_at: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

interface MemberDto extends MembershipRow {
  email: string | null;
  full_name: string | null;
  last_sign_in_at: string | null;
  login_locked: boolean;
  login_unlockable: boolean;
}

export async function GET(_req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // spec 13 §4: team read é manager+ (viewer/agent = none; nota 7).
  const authz = await requireRole("manager", { requestId, resource: "team" });
  if (!authz.ok) return authz.response;
  const { user, org: activeOrg } = authz;

  const supabase = await createClient();
  // O PostgREST limita cada resposta: percorremos as fatias para que o total
  // exibido na tabela represente todos os membros, inclusive os revogados.
  const members: MembershipRow[] = [];
  const tamanhoDaFatia = 1000;
  for (let inicio = 0; ;) {
    const { data, error } = await supabase
      .from("user_organizations")
      .select("user_id, role, interface_settings, invited_at, accepted_at, revoked_at, created_at")
      .eq("organization_id", activeOrg.orgId)
      .order("created_at", { ascending: true })
      .order("user_id", { ascending: true })
      .range(inicio, inicio + tamanhoDaFatia - 1);
    if (error) return fail("internal_error", error.message, 500, { requestId });
    const fatia = (data ?? []) as MembershipRow[];
    members.push(...fatia);
    if (fatia.length === 0) break;
    inicio += fatia.length;
  }

  if (!isServiceRoleConfigured() || members.length === 0) {
    const degraded: MemberDto[] = members.map((m) => ({
      ...m,
      email: null,
      full_name: null,
      last_sign_in_at: null,
      login_locked: false,
      login_unlockable: false,
    }));
    return ok(degraded, { requestId });
  }

  const admin = createAdminClient();
  // Enriquecer todos os membros ao mesmo tempo sobrecarrega o Auth em equipes
  // grandes. Limite a concorrência sem descartar entradas da lista.
  const enriched: MemberDto[] = [];
  for (let inicio = 0; inicio < members.length; inicio += 20) {
    const lote = await Promise.all(
      members.slice(inicio, inicio + 20).map(async (m) => {
        const { data: userRes } = await admin.auth.admin.getUserById(m.user_id);
        const u = userRes?.user;
        return {
          ...m,
          email: u?.email ?? null,
          full_name: (u?.user_metadata?.full_name as string | undefined) ?? null,
          last_sign_in_at: u?.last_sign_in_at ?? null,
        };
      }),
    );
    const trancadas = await contasTrancadas(lote.flatMap((m) => (m.email ? [m.email] : [])));
    const comTrava = lote.map((m) => ({ ...m, login_locked: !!m.email && trancadas.has(hashEmail(m.email)) }));
    const foraDoAlcance = await loginsForaDoAlcance(
      user,
      activeOrg.orgId,
      comTrava.filter((m) => m.login_locked).map((m) => m.user_id),
    );
    enriched.push(...comTrava.map((m) => ({ ...m, login_unlockable: m.login_locked && !foraDoAlcance.has(m.user_id) })));
  }

  return ok(enriched, { requestId });
}
