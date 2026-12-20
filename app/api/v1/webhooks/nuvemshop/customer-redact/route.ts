/**
 * POST /api/v1/webhooks/nuvemshop/customer-redact
 *
 * Receives Nuvemshop `customer/redact` LGPD webhook.
 * Flow (Spec 06 §5.6, CLAUDE.md LGPD rules L-01..L-06):
 *
 *  1. Read raw body (must not be re-stringified — needed for HMAC).
 *  2. Parse JSON and extract store_id.
 *  3. Resolve organization_id from tenant_integrations by store_id (NOT from body).
 *  4. Decrypt and verify HMAC SHA256 (timingSafeEqual).
 *  5. Idempotency: pointer on webhook_events_log (unique index 9763) —
 *     `processed` inside the re-delivery window (72h) acks 200 without
 *     redoing work; `received` fresh (< 2min, previous delivery still in
 *     flight) or a lost claim answers 503 so Nuvemshop keeps retrying (a 2xx
 *     would stop it, and the in-flight delivery may still fail); outside the
 *     window / stale / `error` re-opens a cycle on the SAME row via a
 *     conditional claim (see ../ponteiro-lgpd.ts).
 *  6. Resolve internal contact by Nuvemshop customer id (may be null — L-03).
 *  7. Insert lgpd_requests (due_at = now + 15 BR business days).
 *  8. Emit lgpd.redact_received on event_log for the async worker (S-08.05).
 *  9. Audit log (no raw PII — ids only).
 * 10. Return 200 within <5s.
 */

import type { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  lojaEmMaisDeUmaEmpresa,
  recusarLojaEmMaisDeUmaEmpresa,
} from "@/lib/nuvemshop/loja-em-varias-empresas";
import { createLgpdRequest, findContactByExternalId } from "@/lib/lgpd/repository";
import {
  abrirCicloLgpd,
  fecharPonteiroLgpd,
  gravarPonteiroLgpd,
  type LinhaDoPonteiro,
} from "../ponteiro-lgpd";
import { abrirPedidosDerivados } from "../pedido-derivado";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface NuvemshopCustomerRedactPayload {
  store_id?: number | string;
  /** Optional event id for deduplication. */
  event_id?: string;
  /** Launch timestamp of the event, when the platform sends it. */
  event_launch_ts?: number | string;
  customer?: {
    id?: number | string;
    email?: string | null;
    phone?: string | null;
    [k: string]: unknown;
  };
  /** Pedidos do titular, como a Nuvemshop documenta o `customers/redact`. */
  orders_to_redact?: Array<number | string>;
  [k: string]: unknown;
}

// ---------------------------------------------------------------------------
// HMAC verification (inline — wraps verifyHmac from oauth.ts for clarity)
// ---------------------------------------------------------------------------

function verifyHmacSha256(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  let received: Buffer;
  try {
    received = Buffer.from(signatureHeader.trim(), "hex");
  } catch {
    return false;
  }
  if (received.length !== expected.length) return false;
  try {
    return timingSafeEqual(received, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function POST(req: NextRequest): Promise<NextResponse> {
  // 1. Read raw body for HMAC
  const rawBody = await req.text();

  // 2. Parse JSON
  let body: NuvemshopCustomerRedactPayload;
  try {
    body = JSON.parse(rawBody) as NuvemshopCustomerRedactPayload;
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const storeId = body.store_id !== undefined ? String(body.store_id) : "";
  if (!storeId) {
    return fail("invalid_request", "missing store_id", 400);
  }

  const admin = createAdminClient();

  // 3. Resolve organization from tenant_integrations
  //    organization_id is resolved from a trusted source (the store_id lookup on DB),
  //    never from the request body.
  const { data: integration, error: lookupErr } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, webhook_secret_encrypted")
    .eq("provider", "nuvemshop")
    .eq("store_metadata->>store_id", storeId)
    .maybeSingle();

  if (lojaEmMaisDeUmaEmpresa(lookupErr)) {
    return recusarLojaEmMaisDeUmaEmpresa(
      rawBody,
      req.headers.get("x-linkedstore-hmac-sha256"),
      storeId,
      "customer/redact",
    );
  }
  if (lookupErr || !integration) {
    console.warn(`[lgpd-customer-redact] tenant not found for store_id=${storeId}`);
    // Intentional 404 — this is a LGPD endpoint; fail-open would be wrong.
    return fail("not_found", "integration_not_found", 404);
  }

  const orgId: string = integration.organization_id;

  // 4. Decrypt webhook secret and verify HMAC
  const dec = await admin.rpc("fn_decrypt_oauth", {
    ciphertext: integration.webhook_secret_encrypted,
  });

  if (dec.error || !dec.data) {
    console.error(`[lgpd-customer-redact] decrypt failed for org=${orgId}: ${dec.error?.message}`);
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: orgId,
      metadata: { reason: "decrypt_failed", event: "customer/redact", store_id: storeId },
    });
    return fail("internal_error", "decrypt_failed", 500);
  }

  const clientSecret = dec.data as string;
  const sigHeader =
    req.headers.get("x-linkedstore-hmac-sha256") ??
    req.headers.get("X-Linkedstore-Hmac-Sha256");

  if (!verifyHmacSha256(rawBody, sigHeader, clientSecret)) {
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: orgId,
      metadata: { event: "customer/redact", store_id: storeId },
    });
    console.warn(`[lgpd-customer-redact] HMAC invalid for org=${orgId} store_id=${storeId}`);
    return fail("unauthenticated", "invalid_signature", 401);
  }

  // 5. Idempotency — use webhook_events_log unique key (org, provider, event_type, external_id)
  //    Prefer the platform's event_id or event_launch_ts: a key derived only
  //    from store_id + customer_id repeats for a NEW legitimate request, which
  //    then relies on the re-delivery window to get through (issue #6446).
  const launchTs = body.event_launch_ts;
  const externalEventId =
    body.event_id ??
    (launchTs !== undefined && launchTs !== null
      ? `customer/redact:${storeId}:${String(body.customer?.id ?? "unknown")}:${String(launchTs)}`
      : // Stable fallback: hash of store_id + customer_id (no event id in all
        // Nuvemshop versions)
        (() => {
          const raw = `customer/redact:${storeId}:${String(body.customer?.id ?? "unknown")}`;
          return createHmac("sha256", clientSecret).update(raw).digest("hex").slice(0, 32);
        })());

  // Collect safe headers (strip sensitive ones) for the log
  const safeHeaders: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    const k = key.toLowerCase();
    if (k === "authorization" || k === "cookie") return;
    safeHeaders[key] = value;
  });

  const linha: LinhaDoPonteiro = {
    organization_id: orgId,
    provider: "nuvemshop",
    http_method: "POST",
    headers: safeHeaders,
    raw_body: rawBody,
    payload_parsed: body as unknown as Record<string, unknown>,
    signature_header: sigHeader ?? null,
    valid_signature: true,
    event_type: "customer/redact",
    external_id: externalEventId,
    status: "received",
    attempts: 0,
  };

  // Linha `processed` dentro da janela: ack sem refazer. `received` em
  // andamento: 503 sem refazer. Fora da janela, passada a graça ou `error`:
  // ciclo novo na MESMA linha (o contrato em ../ponteiro-lgpd.ts explica a
  // janela e a graça).
  const ciclo = await abrirCicloLgpd(admin, linha, await gravarPonteiroLgpd(admin, linha));
  if (ciclo.tipo === "idempotente") {
    return ok({ received: true, idempotent: true });
  }
  if (ciclo.tipo === "em_andamento") {
    // Outra entrega desta chave está em curso e ainda pode falhar: 503 pede
    // nova tentativa em vez de encerrar as do Nuvemshop com um 200.
    return fail("unavailable", "lgpd_delivery_in_progress", 503);
  }

  const webhookLogId: string | null = ciclo.id;

  // 6. Resolve internal contact (L-03: null is valid if contact not in CRM)
  const customerId =
    body.customer?.id !== undefined ? String(body.customer.id) : null;
  const customerEmail =
    typeof body.customer?.email === "string" ? body.customer.email : null;

  let contactId: string | null = null;
  if (customerId) {
    const contact = await findContactByExternalId(orgId, customerId, customerEmail);
    contactId = contact?.id ?? null;
  }

  // 7. Insert lgpd_requests (SLA = 15 BR business days per L-04)
  const now = new Date();
  let requestId: string;
  let dueAt: string;

  try {
    const result = await createLgpdRequest({
      organizationId: orgId,
      requestType: "redact",
      source: "nuvemshop",
      contactId,
      externalCustomerId: customerId,
      receivedAt: now,
      slaDays: 15,
      payload: {
        // Minimização: só o id na loja. O worker acha o contato por `contact_id`
        // e `external_customer_id` e não lê e-mail, telefone nem documento;
        // o e-mail serve só à busca acima, em memória (migration 9768 limpa os antigos).
        customer: customerId !== null ? { id: body.customer?.id } : null,
        store_id: storeId,
        orders_to_redact: body.orders_to_redact ?? [],
        webhook_log_id: webhookLogId,
        // Non-sensitive headers for traceability
        x_request_id: req.headers.get("x-request-id") ?? null,
      },
    });
    requestId = result.id;
    dueAt = result.due_at;
  } catch (err) {
    console.error(`[lgpd-customer-redact] createLgpdRequest failed: ${(err as Error).message}`);
    if (webhookLogId) {
      // Linha `error`: a próxima reentrega reprocessa em vez de ack falso.
      await fecharPonteiroLgpd(admin, orgId, webhookLogId, {
        ok: false,
        motivo: "lgpd_request_create_failed",
      });
    }
    return fail("internal_error", "lgpd_request_create_failed", 500);
  }

  // 8. Emit lgpd.redact_received on event_log for async worker (S-08.05)
  const { error: emitErr } = await admin.rpc("emit_event", {
    p_event_type: "lgpd.redact_received",
    p_entity_kind: "lgpd_request",
    p_entity_id: requestId,
    p_payload: {
      request_id: requestId,
      organization_id: orgId,
      scope: "contact",
      emergency: false,
      external_customer_id: customerId,
      contact_id: contactId,
    } as unknown as Record<string, unknown>,
    p_metadata: { store_id: storeId, due_at: dueAt },
    p_organization_id: orgId,
  });

  if (emitErr) {
    console.error(`[lgpd-customer-redact] emit_event failed: ${emitErr.message}`);
    // Non-blocking — worker can be re-triggered via cron recovery
  }

  // 9. Audit log — ids only, no raw PII
  await audit({
    action: "lgpd.redact_received",
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: requestId,
    metadata: {
      source: "nuvemshop",
      store_id: storeId,
      external_customer_id: customerId,
      contact_id: contactId,
      due_at: dueAt,
      webhook_log_id: webhookLogId,
    },
  });

  // 9b. Organizações que já tiveram a loja e ainda guardam pedidos deste
  //     cliente recebem um pedido derivado só com ids (issue #6680). O pedido
  //     principal já nasceu; falha na entrega secundária não derruba o ack.
  //     A criação fica neste arquivo de propósito: o gate
  //     `so-a-nuvemshop-cria-pedido-de-titular` só admite os 3 webhooks.
  try {
    const alvos = await abrirPedidosDerivados({
      admin,
      orgAtual: orgId,
      storeId,
      customerId,
      eventType: "customer/redact",
      externalEventId,
      origemRequestId: requestId,
    });
    for (const alvo of alvos) {
      try {
        const derivado = await createLgpdRequest({
          organizationId: alvo.organizationId,
          requestType: "redact",
          source: "nuvemshop",
          // O worker resolve a ficha pelo id externo, como já faz no fluxo normal.
          contactId: null,
          externalCustomerId: customerId,
          receivedAt: new Date(),
          slaDays: 15,
          payload: alvo.payload,
        });

        const { error: emitErr } = await admin.rpc("emit_event", {
          p_event_type: "lgpd.redact_received",
          p_entity_kind: "lgpd_request",
          p_entity_id: derivado.id,
          p_payload: {
            request_id: derivado.id,
            organization_id: alvo.organizationId,
            scope: "contact",
            emergency: false,
            external_customer_id: customerId,
            contact_id: null,
            pedido_origem_id: requestId,
          } as unknown as Record<string, unknown>,
          p_metadata: { store_id: storeId, due_at: derivado.due_at },
          p_organization_id: alvo.organizationId,
        });
        if (emitErr) {
          console.error(`[lgpd-pedido-derivado] emit_event failed: ${emitErr.message}`);
        }

        await audit({
          action: "lgpd.redact_received",
          organizationId: alvo.organizationId,
          resourceType: "lgpd_request",
          resourceId: derivado.id,
          metadata: {
            source: "nuvemshop",
            store_id: storeId,
            external_customer_id: customerId,
            contact_id: null,
            due_at: derivado.due_at,
            pedido_origem_id: requestId,
            webhook_log_id: alvo.webhookLogId,
            derivado: true,
          },
        });

        if (alvo.webhookLogId) {
          await fecharPonteiroLgpd(admin, alvo.organizationId, alvo.webhookLogId, { ok: true });
        }
      } catch (err) {
        console.error(
          `[lgpd-pedido-derivado] createLgpdRequest failed for org=${alvo.organizationId}: ${(err as Error).message}`,
        );
        if (alvo.webhookLogId) {
          await fecharPonteiroLgpd(admin, alvo.organizationId, alvo.webhookLogId, {
            ok: false,
            motivo: "lgpd_request_create_failed",
          });
        }
      }
    }
  } catch (err) {
    console.error(
      `[lgpd-customer-redact] pedido derivado falhou: ${(err as Error).message}`,
    );
  }

  // Fecha o ponteiro ANTES do ack: o pedido nasceu e o sinal foi emitido —
  // a reentrega do Nuvemshop passa a reconhecer (`processed`) em vez de
  // duplicar o pedido.
  if (webhookLogId) {
    await fecharPonteiroLgpd(admin, orgId, webhookLogId, { ok: true });
  }

  // 10. Return 200 (Nuvemshop requires 200 within 5s or retries)
  return ok({ received: true, request_id: requestId });
}
