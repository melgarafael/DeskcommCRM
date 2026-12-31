import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { RECUSA_DE_DESTRANCAR, alcanceDoLogin } from "@/lib/auth/alcance-do-login";
import { destrancarLogin } from "@/lib/auth/destrancar-login";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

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
  const { user: authUser, org: activeOrg } = authz;
  const t = (texto: string) => traduzir(texto, authUser.idioma);
  if (!z.string().uuid().safeParse(targetUserId).success) {
    return fail("not_found", t("Membro não encontrado."), 404, { requestId });
  }

  const supabase = await createClient();
  const { data: target, error: fetchErr } = await supabase
    .from("user_organizations")
    .select("id, revoked_at")
    .eq("organization_id", activeOrg.orgId)
    .eq("user_id", targetUserId)
    .maybeSingle();
  if (fetchErr) return fail("internal_error", fetchErr.message, 500, { requestId });
  if (!target || target.revoked_at) {
    return fail("not_found", t("Membro não encontrado."), 404, { requestId });
  }

  const alcance = await alcanceDoLogin(authUser, activeOrg.orgId, targetUserId);
  if (alcance === "falhou") {
    return fail("internal_error", t("Não foi possível destrancar agora. Tente de novo."), 500, { requestId });
  }
  if (alcance === "fora_do_alcance") return fail("forbidden", t(RECUSA_DE_DESTRANCAR), 403, { requestId });

  const { data: conta, error: contaErr } = await createAdminClient().auth.admin.getUserById(targetUserId);
  const email = conta?.user?.email;
  if (contaErr || !email) return fail("not_found", t("Membro não encontrado."), 404, { requestId });

  const desfecho = await destrancarLogin(targetUserId, email);
  if (desfecho === "falhou") {
    return fail("internal_error", t("Não foi possível destrancar agora. Tente de novo."), 500, { requestId });
  }
  if (desfecho === "ja_livre") {
    return ok({ user_id: targetUserId, already_unlocked: true }, { requestId });
  }

  await audit({
    action: "member.login_unlocked",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "membership",
    resourceId: target.id,
    requestId,
    metadata: { target_user_id: targetUserId },
  });

  return ok({ user_id: targetUserId, unlocked: true }, { requestId });
}
