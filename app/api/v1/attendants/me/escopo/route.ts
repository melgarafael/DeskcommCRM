/**
 * GET /api/v1/attendants/me/escopo — os setores e os números de QUEM PERGUNTA.
 *
 * Serve à barra de filtros do inbox: o atendente num modo restrito
 * (`visibility_mode` ≠ `all`) só vê conversas dos setores de que é membro, e um
 * seletor que oferece todos os setores e números da organização promete filtros
 * que sempre devolvem vazio. Quem decide RESTRINGIR é a tela (papel + modo, como
 * a aba "Todas"); esta rota só responde "a que esta pessoa está ligada".
 *
 * Um número é da pessoa quando a fila de entrada dele (`channel_routing_policies.
 * sector_id`) é um setor dela, ou quando ela está entre os atendentes do número
 * (`channel_routing_responsibles`).
 *
 * Não é autorização: a RLS (`fn_can_view_conversation`) continua sendo quem
 * garante o escopo. A organização vem da sessão, nunca do pedido.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "attendant_sectors" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const userId = authz.user.id;

  const admin = createAdminClient();
  const [membros, responsavel] = await Promise.all([
    admin.from("attendant_sector_members").select("sector_id")
      .eq("organization_id", orgId).eq("user_id", userId),
    admin.from("channel_routing_responsibles").select("policy_id")
      .eq("organization_id", orgId).eq("user_id", userId),
  ]);
  if (membros.error) return fail("internal_error", membros.error.message, 500, { requestId });
  if (responsavel.error) return fail("internal_error", responsavel.error.message, 500, { requestId });

  const sectorIds = [...new Set((membros.data ?? []).map((m) => m.sector_id as string))];
  const policyIds = (responsavel.data ?? []).map((r) => r.policy_id as string);

  const canais = new Set<string>();
  if (sectorIds.length > 0) {
    const porSetor = await admin.from("channel_routing_policies").select("channel_session_id")
      .eq("organization_id", orgId).in("sector_id", sectorIds);
    if (porSetor.error) return fail("internal_error", porSetor.error.message, 500, { requestId });
    for (const p of porSetor.data ?? []) canais.add(p.channel_session_id as string);
  }
  if (policyIds.length > 0) {
    const porDono = await admin.from("channel_routing_policies").select("channel_session_id")
      .eq("organization_id", orgId).in("id", policyIds);
    if (porDono.error) return fail("internal_error", porDono.error.message, 500, { requestId });
    for (const p of porDono.data ?? []) canais.add(p.channel_session_id as string);
  }

  return ok({ sector_ids: sectorIds, channel_session_ids: [...canais] }, { requestId });
}
