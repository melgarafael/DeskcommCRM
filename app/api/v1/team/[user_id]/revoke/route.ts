import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/team/[user_id]/revoke — revoke a member.
 *
 * Guardrails:
 *  - Caller must be admin of the active org.
 *  - Cannot revoke self.
 *  - Cannot revoke the last admin.
 *  - The member's personal contacts in this org are left without an owner (database trigger).
 *  - The member's push subscriptions in this org are removed with the membership.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";

export const dynamic = "force-dynamic";

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ user_id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { user_id: targetUserId } = await ctx.params;

  const authz = await requireRole("admin", { requestId, resource: "team" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org: activeOrg } = authz;
  if (targetUserId === authUser.id) {
    return fail("state_conflict", t("Não é possível revogar o próprio acesso."), 409, { requestId });
  }

  const supabase = await createClient();

  const { data: target, error: fetchErr } = await supabase
    .from("user_organizations")
    .select("id, user_id, role, revoked_at")
    .eq("organization_id", activeOrg.orgId)
    .eq("user_id", targetUserId)
    .maybeSingle();
  if (fetchErr) return fail("internal_error", fetchErr.message, 500, { requestId });
  if (!target) return fail("not_found", t("Membro não encontrado."), 404, { requestId });
  if (target.revoked_at) {
    return ok({ user_id: targetUserId, already_revoked: true }, { requestId });
  }

  if (target.role === "admin") {
    const { count, error: countErr } = await supabase
      .from("user_organizations")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", activeOrg.orgId)
      .eq("role", "admin")
      .is("revoked_at", null);
    if (countErr) return fail("internal_error", countErr.message, 500, { requestId });
    if ((count ?? 0) <= 1) {
      return fail(
        "state_conflict",
        t("Não é possível revogar o último admin do tenant."),
        409,
        { requestId },
      );
    }
  }

  // Conversas abertas atribuídas a quem está saindo — o trigger do banco desatribui
  // para a fila e a rota grava a linha do tempo e o audit de liberação de cada uma (#1562).
  const { data: openConvs } = await supabase
    .from("conversations")
    .select("id, contact_id")
    .eq("organization_id", activeOrg.orgId)
    .eq("assigned_to_user_id", targetUserId)
    .in("status", ["open", "pending", "claimed", "ai_handling"]);

  // Os contatos pessoais de quem sai: o gatilho do banco os deixa sem dono, e depois disso não há
  // como contá-los. A sessão não lê o pessoal de outra pessoa, então a contagem (só o número) vai
  // pelo service role, presa à organização. Falhar aqui não impede a retirada.
  const admin = createAdminClient();
  const { count: pessoaisSemDono, error: pessoaisErr } = await admin
    .from("contacts")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", activeOrg.orgId)
    .eq("is_personal", true)
    .eq("personal_owner_user_id", targetUserId);
  if (pessoaisErr) {
    logger.warn("member_revoke_personal_contacts_count_failed", { detail: pessoaisErr.message });
  }

  // #3696: derrubar o snapshot ANTES da escrita fecha a janela em que uma tela
  // que atualiza "ao vivo" (evento → `router.refresh`) pede o valor velho no
  // meio do UPDATE e o guarda de novo. A invalidação de baixo, depois do
  // commit, cobre o intervalo que sobra.
  invalidarUsuario(targetUserId);

  const nowIso = new Date().toISOString();
  const { error: updErr } = await supabase
    .from("user_organizations")
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq("id", target.id);
  if (updErr) return fail("internal_error", updErr.message, 500, { requestId });

  // #3696: acesso REVOGADO não pode sobreviver ao cache curto. A próxima
  // requisição da pessoa já nega — é o caso que
  // `tests/unit/acesso-revogado-nao-espera-o-cache.test.ts` trava.
  invalidarUsuario(targetUserId);

  // A inscrição é do membro, e a RLS de `push_subscriptions` só deixa cada um
  // tocar a própria: a remoção vai pelo service role, presa à organização.
  // Falhar aqui não desfaz a revogação — o envio já exige vínculo ativo.
  const { count: pushRemovidos, error: pushErr } = await admin
    .from("push_subscriptions")
    .delete({ count: "exact" })
    .eq("organization_id", activeOrg.orgId)
    .eq("user_id", targetUserId);
  if (pushErr) {
    logger.warn("member_revoke_push_cleanup_failed", { detail: pushErr.message });
  }

  if (openConvs && openConvs.length > 0) {
    for (const conv of openConvs) {
      await audit({
        action: "conversation.released",
        actorUserId: authUser.id,
        organizationId: activeOrg.orgId,
        resourceType: "conversation",
        resourceId: conv.id,
        requestId,
        metadata: { reason: "member_revoked", target_user_id: targetUserId },
      });

      await registrarTrocaDeComando({
        supabase,
        organizationId: activeOrg.orgId,
        conversationId: conv.id,
        contactId: conv.contact_id,
        tipo: "conversation_released",
        actor: { type: "user", id: authUser.id, role: authz.org.role },
        motivo: "Atendente revogado da organização",
      });
    }
  }

  await audit({
    action: "member.revoked",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "membership",
    resourceId: target.id,
    requestId,
    metadata: {
      target_user_id: targetUserId,
      revoked_role: target.role,
      released_conversations_count: openConvs?.length ?? 0,
      removed_push_subscriptions_count: pushErr ? null : (pushRemovidos ?? 0),
      unowned_personal_contacts_count: pessoaisErr ? null : (pessoaisSemDono ?? 0),
    },
  });

  return ok({ user_id: targetUserId, revoked_at: nowIso }, { requestId });
}
