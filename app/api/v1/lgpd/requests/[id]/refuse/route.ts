import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/lgpd/requests/[id]/refuse
 *
 * Recusa um pedido LGPD que nada executou ainda (#6680): o pedido que não é
 * desta organização, ou que não procede, deixa de ter só a saída destrutiva
 * (aprovar) ou o alarme de prazo para sempre. Status → `refused`, terminal:
 * o aviso de prazo para e os workers o pulam.
 *
 * Quem pode recusar é quem pode aprovar (mesmo gate da rota de aprovação). A
 * organização vem da sessão; o corpo traz só o motivo, que vai para a
 * auditoria `lgpd.request_refused`.
 *
 * Só recusa o que `podeSerRecusado` aceita — `received` sem nenhuma passada
 * do worker (`attempts = 0`) e sem aprovação — nunca um pedido já executado,
 * nem em parte. Fora disso, 409.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import { podeSerRecusado, RECUSAVEL } from "@/lib/lgpd/types";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  refused_reason: z.string().trim().min(10).max(500),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  const authz = await requireRole("admin", {
    requestId,
    resource: "lgpd_requests",
    allowPlatformAdmin: true,
    permiteOrgSuspensa: true,
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }
  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", t("Parâmetros inválidos."), 422, {
      details: parsed.error.flatten(),
      requestId,
    });
  }
  const { refused_reason } = parsed.data;

  const { id } = await params;
  const admin = createAdminClient();

  const { data: pedido, error: leituraErr } = await admin
    .from("lgpd_requests")
    .select("id, request_type, status, attempts, request_payload")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (leituraErr) {
    return fail("internal_error", leituraErr.message, 500, { requestId });
  }
  if (!pedido) {
    return fail("not_found", t("Solicitação não encontrada."), 404, { requestId });
  }
  if (!podeSerRecusado(pedido)) {
    return fail("conflict", t("Esta solicitação já foi executada ou está em andamento e não pode ser recusada."), 409, {
      requestId,
    });
  }

  // O MESMO fato do `podeSerRecusado`, agora no banco: se o worker assumiu o
  // pedido nesse meio-tempo (o claim soma 1 a `attempts`), nenhuma linha casa.
  // A aprovação que corresse junto leva o pedido a `processing` (e o rollback
  // dela devolve o payload sem a marca), então o mesmo `where` a barra.
  const { data: recusado, error: gravacaoErr } = await admin
    .from("lgpd_requests")
    .update({ status: "refused", completed_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", id)
    .eq("status", RECUSAVEL.status)
    .eq("attempts", RECUSAVEL.attempts)
    .select("id");
  if (gravacaoErr) {
    return fail("internal_error", gravacaoErr.message, 500, { requestId });
  }
  if (!recusado?.length) {
    return fail("conflict", t("Solicitação mudou de status durante a recusa."), 409, { requestId });
  }

  void audit({
    action: "lgpd.request_refused",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: id,
    requestId,
    metadata: {
      refused_reason,
      request_type: pedido.request_type,
      status_anterior: pedido.status,
    },
  });

  return ok({ request_id: id, status: "refused" }, { requestId });
}
