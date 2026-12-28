/**
 * POST /api/v1/webhooks/yampi/[token]
 *
 * Receptor nativo dos webhooks da Yampi:
 *  1. Recusa com 404 quando o módulo opcional `yampi` está desligado.
 *  2. Lê o corpo bruto (necessário para validar `X-Yampi-Hmac-SHA256`).
 *  3. Localiza `tenant_integrations` pelo `webhook_path_token` (provider = 'yampi').
 *  4. Decifra `webhook_secret_encrypted` e valida o HMAC-SHA256 em Base64.
 *  5. Insere em `webhook_events_log` protegido pelo índice único parcial
 *     `uniq_webhook_events_log_yampi` `(organization_id, external_id)`
 *     (`WHERE provider = 'yampi' AND external_id IS NOT NULL`). Se bater `23505`,
 *     devolve 200 idempotente SEM chamar `emit_event`.
 *  6. Só quando o INSERT tem sucesso, emite em `event_log` via `emit_event` um
 *     evento com SÓ identificadores (a linha do arquivo, o id externo e o tipo).
 *     O corpo, com os dados do cliente, fica no arquivo do webhook, que a
 *     retenção esvazia; o `event_log` não tem poda nem anonimização. O worker
 *     lê o corpo de lá.
 *  7. Responde 200 rápido para a Yampi não desativar o webhook.
 */

import { createHash } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { lerCorpoComTeto, TETO_DO_AVISO } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { isSupportedYampiEvent, YAMPI_PROVIDER, yampiEventToLogType } from "@/lib/yampi/config";
import { verifyYampiHmac } from "@/lib/yampi/hmac";
import { asObject, asText, unwrapData } from "@/lib/yampi/payload";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ token: string }>;
}

function externalIdFor(event: string, body: Record<string, unknown>, rawBody: string): string {
  const resource = unwrapData(body.resource) ?? unwrapData(body.data) ?? body;
  const resourceId = asText(resource?.id) ?? asText(resource?.token);
  if (resourceId) {
    const time = asText(body.time);
    if (event === "order.status.updated" && time) {
      return `${event}:${resourceId}:${time}`;
    }
    return `${event}:${resourceId}`;
  }
  const digest = createHash("sha256").update(rawBody, "utf8").digest("hex").slice(0, 16);
  return `${event}:hash:${digest}`;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<NextResponse> {
  const { token } = await ctx.params;
  if (!token || token.length < 16) {
    return fail("not_found", "invalid yampi webhook token", 404);
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "yampi"))) {
    return fail("not_found", "yampi_module_disabled", 404);
  }

  const lido = await lerCorpoComTeto(req, TETO_DO_AVISO, {});
  if (!lido.ok) return lido.response;
  const rawBody = await lido.corpo.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return fail("invalid_request", "invalid_json", 400);
  }

  const body = asObject(parsed);
  if (!body) {
    return fail("invalid_request", "invalid_payload", 400);
  }

  const event = asText(body.event);
  if (!event) {
    return fail("invalid_request", "missing_event", 400);
  }

  const { data: integration, error: lookupErr } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, status, webhook_secret_encrypted")
    .eq("provider", YAMPI_PROVIDER)
    .eq("webhook_path_token", token)
    .maybeSingle();

  if (lookupErr || !integration || integration.status === "disconnected") {
    return ok({ accepted: false, reason: "tenant_not_found" });
  }

  if (!(await moduloLigado(admin, "yampi", integration.organization_id))) {
    return fail("not_found", "yampi_module_disabled", 404);
  }

  const secret = await decryptWebhookSecret(admin, integration.webhook_secret_encrypted as string);
  if (!secret) {
    await audit({
      action: "yampi.webhook_invalid_signature",
      organizationId: integration.organization_id,
      metadata: { reason: "decrypt_failed", event },
    });
    return fail("internal_error", "decrypt_failed", 500);
  }

  const sigHeader =
    req.headers.get("x-yampi-hmac-sha256") ?? req.headers.get("X-Yampi-Hmac-SHA256");

  if (!verifyYampiHmac(rawBody, sigHeader, secret)) {
    await audit({
      action: "yampi.webhook_invalid_signature",
      organizationId: integration.organization_id,
      metadata: { event },
    });
    return fail("unauthenticated", "invalid_signature", 401);
  }

  if (!isSupportedYampiEvent(event)) {
    return ok({ accepted: true, ignored: true, event });
  }

  const externalId = externalIdFor(event, body, rawBody);

  const headersJson: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith("authorization") || lower === "cookie") return;
    headersJson[key] = value;
  });

  const { data: aviso, error: insertErr } = await admin
    .from("webhook_events_log")
    .insert({
      organization_id: integration.organization_id,
      provider: YAMPI_PROVIDER,
      http_method: "POST",
      headers: headersJson,
      raw_body: rawBody,
      payload_parsed: body,
      signature_header: sigHeader ?? null,
      valid_signature: true,
      event_type: event,
      external_id: externalId,
      status: "received",
      attempts: 0,
    })
    .select("id")
    .single();

  if (insertErr || !aviso) {
    if (insertErr?.code === "23505") {
      return ok({ accepted: true, idempotent: true });
    }
    console.error("[yampi.webhook] webhook_events_log insert failed", insertErr?.message);
    return fail("internal_error", "webhook_log_failed", 500);
  }

  const eventLogType = yampiEventToLogType(event);
  const merchant = asObject(body.merchant);

  const { error: emitErr } = await admin.rpc("emit_event", {
    p_event_type: eventLogType,
    p_entity_kind: "yampi_webhook",
    p_entity_id: aviso.id,
    p_payload: { webhook_event_id: aviso.id, external_id: externalId, yampi_event: event },
    p_metadata: {
      external_id: externalId,
      yampi_event: event,
      merchant_alias: asText(merchant?.alias),
    },
    p_organization_id: integration.organization_id,
  });

  if (emitErr) {
    console.error("[yampi.webhook] emit_event failed", emitErr.message);
  }

  await audit({
    action: "yampi.webhook_received",
    organizationId: integration.organization_id,
    resourceType: "yampi_webhook",
    resourceId: null,
    metadata: { event, external_id: externalId },
  });

  return ok({ accepted: true });
}
