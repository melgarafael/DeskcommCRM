/**
 * Consome eventos `yampi.*` do `event_log`. O evento só aponta a linha do
 * arquivo do webhook (`webhook_events_log`); o corpo da Yampi é lido de lá.
 *  1. Materializa pedidos em `orders` (`external_provider = 'yampi'`, sem PII no `payload`).
 *  2. Resolve (ou cria, se houver telefone E.164) o contato na mesma organização.
 *  3. Dispara eventos canônicos de CRM (`order.created`, `order.paid`,
 *     `order.payment_refused`, `order.tracking_updated`, `cart.abandoned`) com
 *     `entity_kind = 'contact'` para o motor de automação recuperar PIX pendente,
 *     recuperar carrinho abandonado e atualizar etapa/rastreio no WhatsApp.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { encontrarOuCriarContato } from "@/lib/contacts/encontrar-ou-criar";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { telefoneE164 } from "@/lib/lgpd/repository";
import type { GatilhoDeAutomacao } from "@/lib/schemas/webhooks";
import { createAdminClient } from "@/lib/supabase/admin";
import { YAMPI_PROVIDER } from "@/lib/yampi/config";
import {
  asObject,
  asText,
  formatBrlFromCents,
  parseYampiAbandonedCart,
  parseYampiOrder,
  parseYampiPaymentRefused,
  projectYampiWebhookForEventLog,
  type YampiCustomerInfo,
  type YampiOrderStatus,
} from "@/lib/yampi/payload";

export const YAMPI_ORDER_CONSUMER_KEY = "yampi-order.v1";

export const EVENTOS_YAMPI = [
  "yampi.order_created",
  "yampi.order_paid",
  "yampi.order_status_updated",
  "yampi.transaction_payment_refused",
  "yampi.cart_abandoned",
] as const;

const CHAVE_NATURAL = "organization_id,external_provider,external_id";

const POSTO_DO_STATUS: Record<YampiOrderStatus, number> = {
  pending: 0,
  paid: 1,
  fulfilled: 2,
  shipped: 3,
  delivered: 4,
  cancelled: 5,
  refunded: 5,
};

function statusSemVoltar(existente: string | null, novo: YampiOrderStatus): YampiOrderStatus {
  const atual = existente as YampiOrderStatus | null;
  if (!atual || !(atual in POSTO_DO_STATUS)) return novo;
  return POSTO_DO_STATUS[novo] >= POSTO_DO_STATUS[atual] ? novo : atual;
}

async function resolveOrCreateYampiContact(
  admin: SupabaseClient,
  organizationId: string,
  customer: YampiCustomerInfo,
): Promise<string | null> {
  if (customer.externalId) {
    const { data: byExt } = await admin
      .from("contacts")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("source", YAMPI_PROVIDER)
      .eq("source_metadata->>yampi_customer_id", customer.externalId)
      .maybeSingle();
    if (byExt?.id) return byExt.id as string;
  }

  // O resto é a régua da casa (`encontrarOuCriarContato`, a mesma da captação e
  // da hotelaria): procura pelo telefone (variantes e extras) e pelo e-mail, e
  // só cria com telefone ou e-mail. O insert dela grava apenas colunas
  // graváveis: `email_normalized` é GERADA e `phone_whatsapp` é a resposta
  // sim/nao/nao_sei, não um número — gravar as duas recusava o contato inteiro.
  const { id } = await encontrarOuCriarContato(admin, organizationId, {
    nome: customer.name,
    telefone: telefoneE164(customer.phone),
    email: customer.email ? customer.email.trim() : null,
    source: YAMPI_PROVIDER,
    sourceMetadata: customer.externalId ? { yampi_customer_id: customer.externalId } : {},
  });
  return id;
}

async function emitCrmTrigger(
  admin: SupabaseClient,
  organizationId: string,
  eventType: GatilhoDeAutomacao,
  contactId: string | null,
  payload: Record<string, unknown>,
): Promise<void> {
  if (!contactId) return;
  const { error } = await admin.from("event_log").insert({
    organization_id: organizationId,
    event_type: eventType,
    entity_kind: "contact",
    entity_id: contactId,
    payload: {
      ...payload,
      contact_id: contactId,
    },
  });
  if (error) {
    console.error(`[yampi.worker] failed to emit ${eventType}:`, error.message);
  }
}

/**
 * O corpo do aviso, lido do arquivo do webhook da MESMA organização. `null` quando
 * a linha não existe ou a retenção já esvaziou o corpo: aí não há o que gravar.
 */
async function corpoDoAviso(
  admin: SupabaseClient,
  row: EventRow,
): Promise<{ corpo: Record<string, unknown> | null; erro?: string }> {
  const id = asText(asObject(row.payload)?.webhook_event_id);
  if (!id) return { corpo: null };
  const { data, error } = await admin
    .from("webhook_events_log")
    .select("payload_parsed")
    .eq("id", id)
    .eq("organization_id", row.organization_id)
    .eq("provider", YAMPI_PROVIDER)
    .maybeSingle();
  if (error) return { corpo: null, erro: error.message };
  const bruto = asObject((data as { payload_parsed?: unknown } | null)?.payload_parsed);
  return { corpo: bruto ? projectYampiWebhookForEventLog(bruto) : null };
}

export async function processYampiEvent(row: EventRow): Promise<HandlerResult> {
  const consumer_key = YAMPI_ORDER_CONSUMER_KEY;
  if (!(EVENTOS_YAMPI as readonly string[]).includes(row.event_type)) {
    return { consumer_key, status: "skipped", detail: "evento_nao_consumido" };
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "yampi", row.organization_id))) {
    return { consumer_key, status: "skipped", detail: "modulo_desligado" };
  }
  const aviso = await corpoDoAviso(admin, row);
  if (aviso.erro) {
    return { consumer_key, status: "error", detail: aviso.erro };
  }
  if (!aviso.corpo) {
    return { consumer_key, status: "skipped", detail: "corpo_do_aviso_indisponivel" };
  }
  const body = aviso.corpo;

  if (row.event_type === "yampi.transaction_payment_refused") {
    const refused = parseYampiPaymentRefused(body);
    if (!refused) {
      return { consumer_key, status: "skipped", detail: "transacao_sem_id" };
    }
    const contactId = await resolveOrCreateYampiContact(
      admin,
      row.organization_id,
      refused.customer,
    );
    await emitCrmTrigger(admin, row.organization_id, "order.payment_refused", contactId, {
      provider: YAMPI_PROVIDER,
      order_id: refused.orderExternalId,
      order_number: refused.orderNumber,
      transaction_id: refused.transactionId,
      payment_method: refused.paymentMethod,
      refused_reason: refused.refusedReason,
      retry_url: refused.retryUrl,
      total_cents: refused.totalCents,
      total_formatted: formatBrlFromCents(refused.totalCents),
      currency: refused.currency,
    });
    return {
      consumer_key,
      status: "ok",
      detail: contactId ? "pagamento_recusado_emitido" : "pagamento_recusado_sem_contato",
    };
  }

  if (row.event_type === "yampi.cart_abandoned") {
    const cart = parseYampiAbandonedCart(body);
    if (!cart) {
      return { consumer_key, status: "skipped", detail: "carrinho_sem_id" };
    }
    const contactId = await resolveOrCreateYampiContact(admin, row.organization_id, cart.customer);
    await emitCrmTrigger(admin, row.organization_id, "cart.abandoned", contactId, {
      provider: YAMPI_PROVIDER,
      cart_id: cart.cartExternalId,
      checkout_url: cart.checkoutUrl,
      items_summary: cart.itemsSummary,
      total_cents: cart.totalCents,
      total_formatted: formatBrlFromCents(cart.totalCents),
      currency: cart.currency,
    });
    return {
      consumer_key,
      status: "ok",
      detail: contactId ? "carrinho_abandonado_emitido" : "carrinho_abandonado_sem_contato",
    };
  }

  const order = parseYampiOrder(body, row.event_type);
  if (!order) {
    return { consumer_key, status: "skipped", detail: "pedido_sem_id_externo" };
  }

  const contactId = await resolveOrCreateYampiContact(admin, row.organization_id, order.customer);

  const { data: existing, error: readErr } = await admin
    .from("orders")
    .select("id, contact_id, status, tracking_code")
    .eq("organization_id", row.organization_id)
    .eq("external_provider", YAMPI_PROVIDER)
    .eq("external_id", order.externalId)
    .maybeSingle();

  if (readErr) {
    return { consumer_key, status: "error", detail: readErr.message };
  }

  const previous = (existing ?? null) as {
    contact_id: string | null;
    status: string;
    tracking_code: string | null;
  } | null;

  const finalContactId = contactId ?? previous?.contact_id ?? null;
  const finalStatus = statusSemVoltar(previous?.status ?? null, order.status);
  const finalTrackingCode = order.trackingCode ?? previous?.tracking_code ?? null;

  const { error: upsertErr } = await admin.from("orders").upsert(
    {
      organization_id: row.organization_id,
      external_id: order.externalId,
      external_provider: YAMPI_PROVIDER,
      customer_external_id: order.customer.externalId,
      contact_id: finalContactId,
      status: finalStatus,
      total_cents: order.totalCents,
      currency: order.currency,
      payment_method: order.paymentMethod,
      fulfillment_status: order.fulfillmentStatus,
      tracking_code: finalTrackingCode,
      payload: order.payload,
      ordered_at: order.orderedAt,
      updated_at_remote: order.updatedAtRemote,
      updated_at: new Date().toISOString(),
    },
    { onConflict: CHAVE_NATURAL },
  );

  if (upsertErr) {
    return { consumer_key, status: "error", detail: upsertErr.message };
  }

  const commonPayload: Record<string, unknown> = {
    provider: YAMPI_PROVIDER,
    order_id: order.externalId,
    order_number: order.orderNumber,
    status: finalStatus,
    payment_method: order.paymentMethod,
    is_pix_pending: order.isPixPending,
    pix_code: order.pixCode,
    pix_qr_code_url: order.pixQrCodeUrl,
    payment_url: order.paymentUrl,
    tracking_code: finalTrackingCode,
    tracking_url: order.trackingUrl,
    total_cents: order.totalCents,
    total_formatted: formatBrlFromCents(order.totalCents),
    currency: order.currency,
  };

  if (row.event_type === "yampi.order_created") {
    await emitCrmTrigger(
      admin,
      row.organization_id,
      "order.created",
      finalContactId,
      commonPayload,
    );
    if (finalStatus === "paid") {
      await emitCrmTrigger(admin, row.organization_id, "order.paid", finalContactId, commonPayload);
    }
  } else if (row.event_type === "yampi.order_paid") {
    await emitCrmTrigger(admin, row.organization_id, "order.paid", finalContactId, commonPayload);
  } else if (row.event_type === "yampi.order_status_updated") {
    if (previous?.status === "pending" && finalStatus === "paid") {
      await emitCrmTrigger(admin, row.organization_id, "order.paid", finalContactId, commonPayload);
    }
    const trackingChanged =
      Boolean(order.trackingCode) && order.trackingCode !== previous?.tracking_code;
    if (trackingChanged || finalStatus === "shipped" || finalStatus === "delivered") {
      await emitCrmTrigger(
        admin,
        row.organization_id,
        "order.tracking_updated",
        finalContactId,
        commonPayload,
      );
    }
  }

  return {
    consumer_key,
    status: "ok",
    detail: previous ? "pedido_atualizado" : "pedido_gravado",
  };
}
