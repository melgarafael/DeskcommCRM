import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/ai/followup-flows/:id/publish — valida o draft_graph
 * (`lib/followup/publicar-fluxo.ts`, a mesma regra da proposta aprovada) e, se válido, publica atomicamente via
 * fn_publish_followup_flow_version (migration 0056): insert da version +
 * ativação do pointer (active_version_id + status='active') numa função só,
 * sem janela onde a version fica órfã. EXECUTE da função é só service_role
 * (revogado de authenticated) — por isso o client aqui é o admin, com
 * organization_id sempre filtrado explicitamente (nunca do body).
 *
 * 422 validation_failed com details.errors (mesmo shape de PublishValidationError)
 * se draft_graph ausente ou reprovado na validação estrutural/semântica.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { publicarFluxo } from "@/lib/followup/publicar-fluxo";
import { traduzir } from "@/lib/i18n/dicionario";
import { lerVersaoDoRascunho } from "@/lib/visual/versao-do-rascunho";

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

  const versao = lerVersaoDoRascunho(req.headers);
  if (!versao.success) return fail("invalid_request", t("Dados inválidos."), 422, { requestId });

  try {
    const { pointer, avisos } = await publicarFluxo(
      createAdminClient(),
      { orgId: activeOrg.orgId, userId: user.id, requestId, t },
      { pointerId: id, ...(versao.data ? { versaoEsperada: versao.data } : {}) },
    );
    // Os avisos viajam com o sucesso. Publicar é o momento em que a pessoa está
    // olhando, e um aviso guardado para depois é um aviso que ninguém lê.
    return ok({ ...pointer, avisos }, { requestId });
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return fail(err.code, err.message, err.status, { requestId, details: err.details });
  }
}
