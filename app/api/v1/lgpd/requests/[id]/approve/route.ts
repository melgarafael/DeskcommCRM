import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/lgpd/requests/[id]/approve
 *
 * Manually approves an LGPD request that is in 'received' status.
 * Emits the canonical event to event_log, writes audit lgpd.manually_approved,
 * and transitions status → 'processing'.
 *
 * Também REPROCESSA um pedido de exclusão em 'pending_review' (falha parcial
 * da loja, contato não achado): volta a 'processing' com as tentativas a zero,
 * e o worker refaz a passada inteira. Não aceita nenhum identificador do
 * corpo: o worker usa o mesmo `contact_id`/`external_customer_id` de antes.
 * Pedido de dados em revisão não entra (o export não melhora por repetição).
 *
 * Para o pedido de dados, esta rota é o ÚNICO gatilho da exportação (doc 134):
 * o webhook da Nuvemshop só cria o pedido, e o worker ignora evento sem
 * `manually_approved` + `approved_by` — a marca que só este emissor grava.
 *
 * Auth: cookie session, role >= admin.
 * Idempotency-Key header is REQUIRED. Returns 202 on success.
 */
import { randomUUID, createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { exclusaoForaDoBrasil } from "@/lib/lgpd/atestado-de-anonimizacao";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  approved_reason: z.string().min(10).max(500),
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
  const { user: authUser, org: activeOrg } = authz;

  // Idempotency-Key is required
  const idempotencyKey =
    req.headers.get("Idempotency-Key") ?? req.headers.get("idempotency-key");
  if (!idempotencyKey) {
    return fail(
      "missing_idempotency_key",
      t("Header Idempotency-Key é obrigatório."),
      422,
      { requestId },
    );
  }

  const { id } = await params;
  const orgId = activeOrg.orgId;
  const admin = createAdminClient();

  // Parse body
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

  const { approved_reason } = parsed.data;

  // Idempotency check — endpoint is /lgpd/requests/:id/approve
  const endpoint = `/api/v1/lgpd/requests/${id}/approve`;
  const requestHash = createHash("sha256")
    .update(JSON.stringify({ id, approved_reason }))
    .digest("hex");

  const { data: existingKey, error: keyLookupErr } = await admin
    .from("idempotency_keys")
    .select("id, response_body, status_code")
    .eq("organization_id", orgId)
    .eq("key", idempotencyKey)
    .eq("endpoint", endpoint)
    .maybeSingle();

  if (keyLookupErr) {
    console.error("[lgpd-approve] idempotency lookup error", keyLookupErr.message);
  }

  if (existingKey) {
    // Return cached result
    const body = existingKey.response_body as Record<string, unknown>;
    return ok(body, {
      requestId,
      status: existingKey.status_code === 202 ? 200 : 200,
    });
  }

  // Fetch the lgpd_request
  const { data: request, error: reqErr } = await admin
    .from("lgpd_requests")
    .select(
      "id, organization_id, request_type, status, attempts, error_message, contact_id, external_customer_id, due_at, request_payload",
    )
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();

  if (reqErr) {
    return fail("internal_error", reqErr.message, 500, { requestId });
  }
  if (!request) {
    return fail("not_found", t("Solicitação não encontrada."), 404, { requestId });
  }

  const reprocessar = request.status === "pending_review" && request.request_type !== "data_request";
  if (request.status !== "received" && !reprocessar) {
    return fail(
      "conflict",
      `Solicitação está em status '${request.status}' — apenas 'received' (ou exclusão em 'pending_review') pode ser aprovada.`,
      409,
      { requestId },
    );
  }

  // Determine event type based on request_type
  const eventType =
    request.request_type === "data_request"
      ? "lgpd.data_request_received"
      : "lgpd.redact_received";

  // ─── A EVIDÊNCIA DO ATO, para o atestado do pedido ───────────────────────
  //
  // O atestado tem de declarar QUEM executou, de QUAL IP e QUANDO, e esta rota
  // é o único ponto que vê os três: o worker roda depois, noutro processo e sem
  // requisição. A evidência vai no `request_payload` do pedido — o mesmo lugar
  // onde o produto guarda o contexto, e o que o worker lê —, e NÃO na trilha de
  // auditoria: a auditoria segue sem PII, e IP de quem opera é dado de pessoa
  // identificável.
  //
  // E SÓ quando ela vai virar papel: pedido de exclusão fora do Brasil, a mesma
  // regra (`exclusaoForaDoBrasil`) que o worker usa para emitir o atestado. No
  // Brasil e em pedido de dados ninguém a lê, e dado de quem opera sem leitor
  // não fica guardado. (Levar o IP para o `actor_ip` da auditoria de
  // `lgpd.manually_approved` é dívida anotada no PR #3321.)
  const perfil = await perfilDaOrganizacao(admin, orgId);
  const geraAtestado = exclusaoForaDoBrasil(request.request_type, perfil.codigo);
  const evidenciaDaExecucao = {
    origem: "aprovacao_manual" as const,
    executor: {
      user_id: authUser.id,
      // `full_name` pode não existir (conta criada por convite sem nome): o
      // documento imprime o endereço, que é o que identifica quem executou.
      nome: authUser.full_name ?? authUser.email,
      email: authUser.email,
      papel:
        typeof (activeOrg as { role?: unknown } | null)?.role === "string"
          ? String((activeOrg as { role?: unknown }).role)
          : "administrador",
    },
    ip: ipDoCliente(req.headers),
    em: new Date().toISOString(),
  };

  // Transition status → processing, sob guarda do estado lido: um pedido que
  // fechou (ou foi aprovado por outra aba) nesse meio-tempo não é reaberto.
  const { data: transicionou, error: updateErr } = await admin
    .from("lgpd_requests")
    .update({
      status: "processing",
      updated_at: new Date().toISOString(),
      // O motivo da revisão é do estado que a aprovação encerra: um motivo velho
      // (a trava da reinstalação recente) faria o pedido aprovado parecer
      // recusável quando voltasse à revisão (#6680).
      error_message: null,
      // As 3 tentativas automáticas já foram gastas; quem reprocessa é a pessoa.
      ...(reprocessar ? { attempts: 0 } : {}),
      // Na exclusão, a marca da aprovação manual mora no PEDIDO, gravada junto
      // da transição: o worker a lê de lá, e nem um evento automático antigo
      // nem uma queda no meio da última tentativa levam o pedido a `failed`.
      ...(request.request_type !== "data_request"
        ? {
            request_payload: {
              ...(typeof request.request_payload === "object" && request.request_payload !== null
                ? (request.request_payload as Record<string, unknown>)
                : {}),
              aprovacao_manual: true,
              ...(geraAtestado ? { execucao: evidenciaDaExecucao } : {}),
            },
          }
        : {}),
    })
    .eq("organization_id", orgId)
    .eq("id", id)
    .eq("status", request.status)
    .select("id");

  if (updateErr) {
    return fail("internal_error", updateErr.message, 500, { requestId });
  }
  if (!transicionou?.length) {
    return fail("conflict", "Solicitação mudou de status durante a aprovação.", 409, { requestId });
  }

  // Emit event to event_log (triggers async worker)
  const { error: emitErr } = await admin.rpc("emit_event", {
    p_event_type: eventType,
    p_entity_kind: "lgpd_request",
    p_entity_id: id,
    p_payload: {
      request_id: id,
      organization_id: orgId,
      manually_approved: true,
      approved_by: authUser.id,
      approved_reason,
      contact_id: request.contact_id,
      external_customer_id: request.external_customer_id,
      due_at: request.due_at,
    } as unknown as Record<string, unknown>,
    p_metadata: {
      manually_approved: true,
      idempotency_key: idempotencyKey,
    },
    p_organization_id: orgId,
  });

  if (emitErr) {
    // Sem evento, nada leva o pedido adiante (não há varredura de 'processing'
    // parado): ele volta ao estado e às tentativas de antes, e quem aprovou vê o
    // erro. Sem auditoria de aprovação e sem idempotência — a nova tentativa é
    // uma aprovação nova.
    logger.error("[lgpd-approve] emit_event failed", { request_id: id, error: emitErr.message });
    const { error: voltaErr } = await admin
      .from("lgpd_requests")
      .update({
        status: request.status,
        attempts: request.attempts,
        error_message: request.error_message,
        // A marca `aprovacao_manual` sai junto: sem ela gravada, o pedido não
        // foi aprovado — e com ela, a recusa ficaria barrada e o evento
        // automático pularia a trava da reinstalação recente (#6680).
        ...(request.request_type !== "data_request" ? { request_payload: request.request_payload } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", orgId)
      .eq("id", id)
      .eq("status", "processing")
      // As tentativas que ESTA aprovação gravou: se o worker já assumiu o pedido
      // (pelo evento antigo), ele não é puxado de volta no meio da passada.
      .eq("attempts", reprocessar ? 0 : request.attempts);
    if (voltaErr) {
      logger.error("[lgpd-approve] revert after emit failure failed", { request_id: id, error: voltaErr.message });
    }
    return fail("internal_error", "Não foi possível enfileirar o processamento. Tente de novo.", 503, {
      requestId,
    });
  }

  // Audit — fire-and-forget
  void audit({
    action: "lgpd.manually_approved",
    actorUserId: authUser.id,
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: id,
    requestId,
    metadata: {
      approved_reason,
      idempotency_key: idempotencyKey,
      request_type: request.request_type,
      status_anterior: request.status,
    },
  });

  const responseBody = { request_id: id, status: "processing" };

  // Store idempotency result
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await admin
    .from("idempotency_keys")
    .insert({
      organization_id: orgId,
      key: idempotencyKey,
      endpoint,
      request_hash: requestHash,
      response_body: responseBody as unknown as Record<string, unknown>,
      status_code: 202,
      expires_at: expiresAt,
    })
    .select("id")
    .single();

  return ok(responseBody, { requestId, status: 200 });
}
