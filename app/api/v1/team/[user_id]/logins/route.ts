import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { acessosRecentes } from "@/lib/auth/acessos-recentes";
import { RECUSA_DE_VER_ACESSOS, alcanceDoLogin } from "@/lib/auth/alcance-do-login";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ user_id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const { user_id: userId } = await ctx.params;
  const authz = await requireRole("admin", { requestId, resource: "team" });
  if (!authz.ok) return authz.response;
  const { user, org } = authz;
  const naoEncontrado = () =>
    fail("not_found", traduzir("Membro não encontrado.", user.idioma), 404, { requestId });
  if (!z.string().uuid().safeParse(userId).success) return naoEncontrado();

  const admin = createAdminClient();
  const { data: vinculo, error } = await admin
    .from("user_organizations")
    .select("created_at, accepted_at")
    .eq("organization_id", org.orgId)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) return fail("internal_error", error.message, 500, { requestId });
  if (!vinculo) return naoEncontrado();

  const naoCarregou = () =>
    fail("internal_error", traduzir("Não foi possível carregar os acessos agora.", user.idioma), 500, { requestId });
  const alcance = await alcanceDoLogin(user, org.orgId, userId);
  if (alcance === "falhou") return naoCarregou();
  if (alcance === "fora_do_alcance") {
    return fail("forbidden", traduzir(RECUSA_DE_VER_ACESSOS, user.idioma), 403, { requestId });
  }

  const { data: conta } = await admin.auth.admin.getUserById(userId);
  try {
    const acessos = await acessosRecentes(admin, {
      userId,
      email: conta?.user?.email ?? null,
      desde: vinculo.accepted_at ?? vinculo.created_at,
    });
    return ok(acessos, { requestId });
  } catch (e) {
    logger.error("acessos_recentes_nao_lidos", { requestId, message: e instanceof Error ? e.message : String(e) });
    return naoCarregou();
  }
}
