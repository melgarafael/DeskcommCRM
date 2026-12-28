/**
 * POST /api/v1/webhooks/nuvemshop/store-redact
 *
 * Receives Nuvemshop `store/redact` LGPD webhook, emitted after a merchant
 * uninstalls the app. Asks us to delete what the app received FROM THE STORE
 * (D+15 SLA per BR business days): the worker anonymizes the store's Nuvemshop
 * orders and drops the integration token. Contacts, other stores' orders and
 * the organization itself are not touched (doc 564).
 *
 * Flow (Spec 06 §5.6, CLAUDE.md LGPD rules L-01..L-06):
 *
 *  1. Read raw body for HMAC verification.
 *  2. Parse JSON and extract store_id.
 *  3. Resolve organization_id from tenant_integrations (NOT from body).
 *  4. Decrypt and verify HMAC SHA256 (timingSafeEqual).
 *  5. Idempotency: pointer on webhook_events_log (unique index 9763) —
 *     `processed` inside the re-delivery window (72h) acks 200 without
 *     redoing work; `received` fresh (< 2min, previous delivery still in
 *     flight) or a lost claim answers 503 so Nuvemshop keeps retrying (a 2xx
 *     would stop it, and the in-flight delivery may still fail); outside the
 *     window / stale / `error` re-opens a cycle on the SAME row via a
 *     conditional claim (see ../ponteiro-lgpd.ts).
 *  6. Count the store's orders not yet anonymized → expected_orders_count.
 *  7. Insert lgpd_requests (emergency=true, scope='tenant', SLA=15 BR biz days).
 *  8. Emit lgpd.redact_received with tenant-scope payload.
 *  9. Audit log (no PII — store_id + counts only).
 * 10. Return 200 within <5s.
 *
 * NOTE: organizations.status is NOT touched here nor by the worker: the
 * organization keeps operating. Deleting it is a person's act (platform admin).
 */

import type { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";

import { lerCorpoComTeto, TETO_DO_AVISO } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  lojaEmMaisDeUmaEmpresa,
  recusarLojaEmMaisDeUmaEmpresa,
} from "@/lib/nuvemshop/loja-em-varias-empresas";
import { createLgpdRequest } from "@/lib/lgpd/repository";
import {
  abrirCicloLgpd,
  fecharPonteiroLgpd,
  gravarPonteiroLgpd,
  type LinhaDoPonteiro,
} from "../ponteiro-lgpd";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface NuvemshopStoreRedactPayload {
  store_id?: number | string;
  store_name?: string | null;
  /** Optional event id for deduplication. */
  event_id?: string;
  /** Launch timestamp of the event, when the platform sends it. */
  event_launch_ts?: number | string;
  /** App version or identifier. */
  app_version?: string | null;
  [k: string]: unknown;
}

// ---------------------------------------------------------------------------
// HMAC verification (same pattern as Wave 1 customer-redact)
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
  const lido = await lerCorpoComTeto(req, TETO_DO_AVISO, {});
  if (!lido.ok) return lido.response;
  const rawBody = await lido.corpo.text();

  // 2. Parse JSON
  let body: NuvemshopStoreRedactPayload;
  try {
    body = JSON.parse(rawBody) as NuvemshopStoreRedactPayload;
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const storeId = body.store_id !== undefined ? String(body.store_id) : "";
  if (!storeId) {
    return fail("invalid_request", "missing store_id", 400);
  }

  const admin = createAdminClient();

  // 3. Resolve organization_id from trusted source (DB lookup by store_id),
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
      "store/redact",
    );
  }
  if (lookupErr || !integration) {
    console.warn(`[lgpd-store-redact] tenant not found for store_id=${storeId}`);
    return fail("not_found", "integration_not_found", 404);
  }

  const orgId: string = integration.organization_id;

  // 4. Decrypt webhook secret and verify HMAC
  const dec = await admin.rpc("fn_decrypt_oauth", {
    ciphertext: integration.webhook_secret_encrypted,
  });

  if (dec.error || !dec.data) {
    console.error(`[lgpd-store-redact] decrypt failed for org=${orgId}: ${dec.error?.message}`);
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: orgId,
      metadata: { reason: "decrypt_failed", event: "store/redact", store_id: storeId },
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
      metadata: { event: "store/redact", store_id: storeId },
    });
    console.warn(`[lgpd-store-redact] HMAC invalid for org=${orgId} store_id=${storeId}`);
    return fail("unauthenticated", "invalid_signature", 401);
  }

  // 5. Idempotency — webhook_events_log unique (org, provider, event_type, external_id)
  //    Prefer the platform's event_id or event_launch_ts; the HMAC fallback is
  //    stable per store and relies on the re-delivery window (issue #6446).
  const launchTs = body.event_launch_ts;
  const externalEventId =
    body.event_id ??
    (launchTs !== undefined && launchTs !== null
      ? `store/redact:${storeId}:${String(launchTs)}`
      : (() => {
          const raw = `store/redact:${storeId}`;
          return createHmac("sha256", clientSecret).update(raw).digest("hex").slice(0, 32);
        })());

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
    event_type: "store/redact",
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

  // 6. Count the store's orders not yet anonymized — stored for audit. Só os
  //    da Nuvemshop: é o que o worker apaga (contatos e outras lojas ficam).
  const { count: storeOrdersCount, error: countErr } = await admin
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId) // programmatic tenant filter — service role bypasses RLS
    .eq("external_provider", "nuvemshop")
    .eq("is_anonymized", false);

  if (countErr) {
    console.warn(`[lgpd-store-redact] orders count error for org=${orgId}: ${countErr.message}`);
  }

  const expectedOrdersCount = storeOrdersCount ?? 0;

  // 7. Insert lgpd_requests (emergency=true, scope='tenant', SLA=15 BR biz days)
  const now = new Date();
  let requestId: string;
  let dueAt: string;

  try {
    const result = await createLgpdRequest({
      organizationId: orgId,
      requestType: "store_redact",
      source: "nuvemshop",
      contactId: null,
      externalCustomerId: null,
      receivedAt: now,
      slaDays: 15,
      emergency: true,
      scope: "tenant",
      payload: {
        store_id: storeId,
        store_name: body.store_name ?? null,
        expected_orders_count: expectedOrdersCount,
        app_version: body.app_version ?? null,
        webhook_log_id: webhookLogId,
        x_request_id: req.headers.get("x-request-id") ?? null,
      },
    });
    requestId = result.id;
    dueAt = result.due_at;
  } catch (err) {
    console.error(`[lgpd-store-redact] createLgpdRequest failed: ${(err as Error).message}`);
    if (webhookLogId) {
      // Linha `error`: a próxima reentrega reprocessa em vez de ack falso.
      await fecharPonteiroLgpd(admin, orgId, webhookLogId, {
        ok: false,
        motivo: "lgpd_request_create_failed",
      });
    }
    return fail("internal_error", "lgpd_request_create_failed", 500);
  }

  // 8. Emit lgpd.redact_received for async worker (S-08.05)
  const { error: emitErr } = await admin.rpc("emit_event", {
    p_event_type: "lgpd.redact_received",
    p_entity_kind: "lgpd_request",
    p_entity_id: requestId,
    p_payload: {
      request_id: requestId,
      organization_id: orgId,
      scope: "tenant",
      emergency: true,
      expected_orders_count: expectedOrdersCount,
    } as unknown as Record<string, unknown>,
    p_metadata: { store_id: storeId, due_at: dueAt },
    p_organization_id: orgId,
  });

  if (emitErr) {
    console.error(`[lgpd-store-redact] emit_event failed: ${emitErr.message}`);
    // Non-blocking — worker can be re-triggered via cron recovery
  }

  // 9. Audit log — no PII; store_id + counts only
  await audit({
    action: "lgpd.store_redact_received",
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: requestId,
    metadata: {
      source: "nuvemshop",
      store_id: storeId,
      expected_orders_count: expectedOrdersCount,
      due_at: dueAt,
      webhook_log_id: webhookLogId,
    },
  });

  // Fecha o ponteiro ANTES do ack: o pedido nasceu e o sinal foi emitido —
  // a reentrega do Nuvemshop passa a reconhecer (`processed`) em vez de
  // duplicar o pedido de exclusão da loja.
  if (webhookLogId) {
    await fecharPonteiroLgpd(admin, orgId, webhookLogId, { ok: true });
  }

  // 10. Return 200 (Nuvemshop requires 200 within 5s or retries)
  return ok({ received: true, request_id: requestId });
}
