import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/ai/followup-flows/:id/rollback  body: { version_id }
 * Aponta o pointer pra uma version já existente (manager+), sem criar uma
 * version nova.
 *
 * Linhagem (migration 0056): version precisa ter `pointer_id = este pointer`
 * — não basta ser da mesma org. Versions com pointer_id null (órfãs, nunca
 * promovidas a active por nenhum pointer) nunca são alvo de rollback.
 *
 * Só troca active_version_id — NÃO força status='active'. Se o fluxo estava
 * 'disabled', continua 'disabled' (rollback muda o QUE seria publicado, não
 * o estado de ativação do pointer).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { rollbackFollowupFlowSchema } from "@/lib/followup/api-schemas";
import { reverterFluxo } from "@/lib/followup/publicar-fluxo";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RouteCtx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;
  if (!UUID_RX.test(id)) {
    return fail("invalid_request", "id inválido.", 400, { requestId });
  }

  const authz = await requireRole("manager", { requestId, resource: "followup_flows" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org: activeOrg } = authz;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }

  const parsed = rollbackFollowupFlowSchema.safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  try {
    const updated = await reverterFluxo(
      await createClient(),
      { orgId: activeOrg.orgId, userId: user.id, requestId, t },
      { pointerId: id, versionId: parsed.data.version_id },
    );
    return ok(updated, { requestId });
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return fail(err.code, err.message, err.status, { requestId });
  }
}
