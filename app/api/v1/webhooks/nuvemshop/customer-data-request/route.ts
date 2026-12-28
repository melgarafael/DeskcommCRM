/**
 * POST /api/v1/webhooks/nuvemshop/customer-data-request
 *
 * Receives Nuvemshop `customer/data_request` LGPD webhook.
 * Flow (Spec 06 §5.6, CLAUDE.md LGPD rules L-01..L-06, Story S-08.02):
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
 *  7. Insert lgpd_requests (due_at = now + 7 BR business days, per L-02).
 *  8. Audit log (no raw PII — ids only).
 *  9. Return 200 within <5s.
 *
 * O pedido NÃO dispara a exportação (doc 134, opção A): ele fica `received` até
 * um admin clicar "Aprovar export" na tela do pedido, vendo o nome do titular —
 * é a rota de aprovação que emite `lgpd.data_request_received` para o worker.
 * O dado vai para o e-mail que veio no payload, e o CRM não confere esse e-mail
 * nem o casamento do cliente da loja com o contato; quem confere é uma pessoa.
 * O prazo de D+7 segue cobrado pelo `cron/lgpd-sla-watcher`.
 */

import type { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";

import { lerCorpoComTeto, TETO_DO_AVISO } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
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
import { abrirPedidosDerivados, registrarFalhaDoDerivado } from "../pedido-derivado";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface NuvemshopCustomerDataRequestPayload {
  store_id?: number | string;
  /** Optional event id for deduplication. */
  event_id?: string;
  /** Launch timestamp of the event, when the platform sends it. */
  event_launch_ts?: number | string;
  /** Nuvemshop docs: the created data request, when the platform sends it. */
  data_request?: {
    id?: number | string;
    [k: string]: unknown;
  };
  customer?: {
    id?: number | string;
    email?: string | null;
    phone?: string | null;
    [k: string]: unknown;
  };
  orders_requested?: Array<number | string>;
  [k: string]: unknown;
}

interface DeliveryInfo {
  method: "email";
  address: string | null;
}

// ---------------------------------------------------------------------------
// HMAC verification (mirrors customer-redact pattern)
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
  let body: NuvemshopCustomerDataRequestPayload;
  try {
    body = JSON.parse(rawBody) as NuvemshopCustomerDataRequestPayload;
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
      "customer/data_request",
    );
  }
  if (lookupErr || !integration) {
    console.warn(`[lgpd-customer-data-request] tenant not found for store_id=${storeId}`);
    return fail("not_found", "integration_not_found", 404);
  }

  const orgId: string = integration.organization_id;

  // 4. Decrypt webhook secret and verify HMAC
  const dec = await admin.rpc("fn_decrypt_oauth", {
    ciphertext: integration.webhook_secret_encrypted,
  });

  if (dec.error || !dec.data) {
    console.error(
      `[lgpd-customer-data-request] decrypt failed for org=${orgId}: ${dec.error?.message}`,
    );
    await audit({
      action: "webhook.hmac_invalid",
      organizationId: orgId,
      metadata: {
        reason: "decrypt_failed",
        event: "customer/data_request",
        store_id: storeId,
      },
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
      metadata: { event: "customer/data_request", store_id: storeId },
    });
    console.warn(
      `[lgpd-customer-data-request] HMAC invalid for org=${orgId} store_id=${storeId}`,
    );
    return fail("unauthenticated", "invalid_signature", 401);
  }

  // 5. Idempotency — use webhook_events_log unique key (org, provider, event_type, external_id)
  //    Prefer the platform's identifiers: data_request.id identifies the actual
  //    LGPD request, event_launch_ts the launch of the event. A key derived
  //    only from store_id + customer_id repeats for a NEW legitimate request,
  //    which then relies on the re-delivery window to get through (issue #6446).
  const dataRequestId = body.data_request?.id;
  const launchTs = body.event_launch_ts;
  const externalEventId =
    body.event_id ??
    (dataRequestId !== undefined && dataRequestId !== null
      ? `customer/data_request:${storeId}:${String(dataRequestId)}`
      : launchTs !== undefined && launchTs !== null
        ? `customer/data_request:${storeId}:${String(body.customer?.id ?? "unknown")}:${String(launchTs)}`
        : // Stable fallback: hash of store_id + customer_id (older bodies carry
          // neither event_id nor a data_request object)
          (() => {
            const raw = `customer/data_request:${storeId}:${String(body.customer?.id ?? "unknown")}`;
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
    event_type: "customer/data_request",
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

  // 7. Build delivery object (method=email; address from payload; null if absent)
  //    Operator resolves via UI if null.
  const delivery: DeliveryInfo | null =
    customerEmail !== null
      ? { method: "email", address: customerEmail }
      : null;

  // 8. Insert lgpd_requests (SLA = 7 BR business days — LGPD Art. 19, L-02)
  const now = new Date();
  let requestId: string;
  let dueAt: string;

  try {
    const result = await createLgpdRequest({
      organizationId: orgId,
      requestType: "data_request",
      source: "nuvemshop",
      contactId,
      externalCustomerId: customerId,
      receivedAt: now,
      slaDays: 7,
      payload: {
        // Store customer object for worker — PII stays here, not in audit log
        customer: body.customer ?? null,
        store_id: storeId,
        orders_requested: body.orders_requested ?? [],
        webhook_log_id: webhookLogId,
        delivery,
        // Non-sensitive headers for traceability
        x_request_id: req.headers.get("x-request-id") ?? null,
      },
    });
    requestId = result.id;
    dueAt = result.due_at;
  } catch (err) {
    console.error(
      `[lgpd-customer-data-request] createLgpdRequest failed: ${(err as Error).message}`,
    );
    if (webhookLogId) {
      // Linha `error`: a próxima reentrega reprocessa em vez de ack falso.
      await fecharPonteiroLgpd(admin, orgId, webhookLogId, {
        ok: false,
        motivo: "lgpd_request_create_failed",
      });
    }
    return fail("internal_error", "lgpd_request_create_failed", 500);
  }

  // 9. Audit log — ids only, no raw PII
  await audit({
    action: "lgpd.data_request_received",
    organizationId: orgId,
    resourceType: "lgpd_request",
    resourceId: requestId,
    metadata: {
      source: "nuvemshop",
      store_id: storeId,
      external_customer_id: customerId,
      contact_id: contactId,
      delivery_method: delivery?.method ?? null,
      due_at: dueAt,
      webhook_log_id: webhookLogId,
    },
  });

  // 9b. Organizações que já tiveram a loja e ainda guardam pedidos deste
  //     cliente recebem um pedido derivado só com o id do cliente na loja
  //     (issue #6680). Como todo pedido de dados, nasce `received` e espera
  //     uma pessoa da organização de destino aprovar (ou recusar).
  //     O pedido principal já nasceu; falha na entrega secundária não derruba
  //     o ack. A criação fica neste arquivo de propósito: o gate
  //     `so-a-nuvemshop-cria-pedido-de-titular` só admite os 3 webhooks.
  try {
    const alvos = await abrirPedidosDerivados({
      admin,
      orgAtual: orgId,
      storeId,
      customerId,
      eventType: "customer/data_request",
      externalEventId,
    });
    const derivados: string[] = [];
    for (const alvo of alvos) {
      try {
        const derivado = await createLgpdRequest({
          organizationId: alvo.organizationId,
          requestType: "data_request",
          source: "nuvemshop",
          contactId: alvo.contactId,
          externalCustomerId: customerId,
          receivedAt: new Date(),
          slaDays: 7,
          payload: alvo.payload,
        });
        derivados.push(derivado.id);

        await audit({
          action: "lgpd.data_request_received",
          organizationId: alvo.organizationId,
          resourceType: "lgpd_request",
          resourceId: derivado.id,
          metadata: {
            source: "nuvemshop",
            store_id: storeId,
            external_customer_id: customerId,
            contact_id: alvo.contactId,
            due_at: derivado.due_at,
            webhook_log_id: alvo.webhookLogId,
            derivado: true,
          },
        });

        if (alvo.webhookLogId) {
          await fecharPonteiroLgpd(admin, alvo.organizationId, alvo.webhookLogId, { ok: true });
        }
      } catch (err) {
        await registrarFalhaDoDerivado(admin, alvo, {
          storeId,
          customerId,
          eventType: "customer/data_request",
          erro: err,
        });
      }
    }
    if (derivados.length > 0) {
      // A correlação fica no nível da plataforma, sem organização: o destino
      // não recebe o id da origem, e a origem não vê os ids dos derivados.
      await audit({
        action: "lgpd.derived_requests_created",
        resourceType: "lgpd_request",
        resourceId: requestId,
        metadata: { source: "nuvemshop", pedidos_derivados: derivados },
      });
    }
  } catch (err) {
    logger.error("[lgpd-customer-data-request] pedido derivado falhou", {
      organization_id: orgId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Fecha o ponteiro ANTES do ack: o pedido nasceu — a reentrega do Nuvemshop
  // passa a reconhecer (`processed`) em vez de duplicar o pedido do titular.
  if (webhookLogId) {
    await fecharPonteiroLgpd(admin, orgId, webhookLogId, { ok: true });
  }

  // 10. Return 200 (Nuvemshop requires 200 within 5s or retries)
  return ok({ received: true, request_id: requestId });
}
