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

interface FichaDoContato {
  id: string;
  is_merged_into: string | null;
  is_anonymized: boolean | null;
}

const COLUNAS_DA_FICHA = "id, is_merged_into, is_anonymized";
/** Quantas vezes seguir `is_merged_into`: a cadeia real é curta (mesmo teto de `lib/contacts/dispensar-par.ts`). */
const SALTOS_DE_FUSAO = 5;

/**
 * A ficha VIVA do cliente da Yampi na organização. Uma ficha fundida em outra
 * guarda o id da Yampi, mas o atendimento mora na sobrevivente: o ponteiro
 * `is_merged_into` é seguido, sempre dentro da mesma organização. Cadeia
 * quebrada ou longa demais devolve `null`, e a busca segue por telefone/e-mail.
 * Falha de leitura LANÇA: o dreno reagenda o aviso em vez de criar um contato
 * duplicado por engano.
 */
async function contatoPeloIdDaYampi(
  admin: SupabaseClient,
  organizationId: string,
  yampiCustomerId: string,
): Promise<FichaDoContato | null> {
  const { data, error } = await admin
    .from("contacts")
    .select(COLUNAS_DA_FICHA)
    .eq("organization_id", organizationId)
    .eq("source", YAMPI_PROVIDER)
    .eq("source_metadata->>yampi_customer_id", yampiCustomerId)
    .order("is_merged_into", { ascending: true, nullsFirst: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`yampi_contato_por_id: ${error.message}`);

  let ficha = (data ?? null) as FichaDoContato | null;
  for (let salto = 0; ficha?.is_merged_into && salto < SALTOS_DE_FUSAO; salto++) {
    const { data: destino, error: erroDestino } = await admin
      .from("contacts")
      .select(COLUNAS_DA_FICHA)
      .eq("organization_id", organizationId)
      .eq("id", ficha.is_merged_into)
      .maybeSingle();
    if (erroDestino) throw new Error(`yampi_contato_por_id: ${erroDestino.message}`);
    ficha = (destino ?? null) as FichaDoContato | null;
  }
  return ficha && !ficha.is_merged_into ? ficha : null;
}

interface ContatoDoAviso {
  id: string | null;
  /** O titular já foi anonimizado (LGPD): nada pessoal volta para ele. */
  anonimizado: boolean;
}

async function resolveOrCreateYampiContact(
  admin: SupabaseClient,
  organizationId: string,
  customer: YampiCustomerInfo,
): Promise<ContatoDoAviso> {
  if (customer.externalId) {
    const ficha = await contatoPeloIdDaYampi(admin, organizationId, customer.externalId);
    if (ficha) {
      return ficha.is_anonymized === true
        ? { id: null, anonimizado: true }
        : { id: ficha.id, anonimizado: false };
    }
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
  return { id, anonimizado: false };
}

interface PedidoGravado {
  contact_id: string | null;
  status: string;
  tracking_code: string | null;
  ordered_at: string | null;
  is_anonymized: boolean | null;
}

/** A linha que já existe para o pedido, lida ANTES de resolver o contato. */
async function pedidoGravado(
  admin: SupabaseClient,
  organizationId: string,
  externalId: string,
): Promise<{ pedido: PedidoGravado | null; erro?: string }> {
  const { data, error } = await admin
    .from("orders")
    .select("contact_id, status, tracking_code, ordered_at, is_anonymized")
    .eq("organization_id", organizationId)
    .eq("external_provider", YAMPI_PROVIDER)
    .eq("external_id", externalId)
    .maybeSingle();
  if (error) return { pedido: null, erro: error.message };
  return { pedido: (data ?? null) as PedidoGravado | null };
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
): Promise<{ corpo: Record<string, unknown> | null; recebidoEm?: string | null; erro?: string }> {
  const id = asText(asObject(row.payload)?.webhook_event_id);
  if (!id) return { corpo: null };
  const { data, error } = await admin
    .from("webhook_events_log")
    .select("payload_parsed, received_at")
    .eq("id", id)
    .eq("organization_id", row.organization_id)
    .eq("provider", YAMPI_PROVIDER)
    .maybeSingle();
  if (error) return { corpo: null, erro: error.message };
  const linha = data as { payload_parsed?: unknown; received_at?: string | null } | null;
  const bruto = asObject(linha?.payload_parsed);
  return {
    corpo: bruto ? projectYampiWebhookForEventLog(bruto) : null,
    recebidoEm: linha?.received_at ?? null,
  };
}

/**
 * Houve anonimização na organização DEPOIS de `referencia`? A cascata da LGPD
 * apaga o id da Yampi, o telefone e o e-mail do contato, então um aviso antigo
 * (reentrega, replay, fila atrasada) ou o aviso de um pedido feito antes da
 * anonimização não acha mais a ficha e criaria um contato NOVO com os dados da
 * pessoa. Depois da cascata não há como saber de quem era o aviso: a régua
 * vale para a organização inteira e falha fechada — sem referência, qualquer
 * anonimização conta.
 * ponytail: régua por organização; um aviso antigo de outro cliente também
 * fica sem contato. Afinar exige guardar o que a cascata apaga (supressão).
 */
async function anonimizacaoDepoisDe(
  admin: SupabaseClient,
  organizationId: string,
  referencia: string | null,
): Promise<{ anterior: boolean; erro?: string }> {
  let consulta = admin
    .from("contacts")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("is_anonymized", true);
  if (referencia) consulta = consulta.gte("anonymized_at", referencia);
  const { data, error } = await consulta.limit(1).maybeSingle();
  if (error) return { anterior: true, erro: error.message };
  return { anterior: Boolean(data) };
}

/**
 * A referência de um aviso de pedido: a MAIS ANTIGA entre a chegada do aviso e
 * a criação do pedido. `null` (falha fechada) quando uma das duas é desconhecida.
 */
function referenciaDoAviso(recebidoEm: string | null, criadoEm: string | null): string | null {
  if (!recebidoEm || !criadoEm) return null;
  return Date.parse(criadoEm) < Date.parse(recebidoEm) ? criadoEm : recebidoEm;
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
  const recebidoEm = aviso.recebidoEm ?? null;

  if (row.event_type === "yampi.transaction_payment_refused") {
    const refused = parseYampiPaymentRefused(body);
    if (!refused) {
      return { consumer_key, status: "skipped", detail: "transacao_sem_id" };
    }
    // Mesma régua do pedido: o titular anonimizado não ganha contato novo nem
    // mensagem de cobrança.
    let criadoEm: string | null = null;
    if (refused.orderExternalId) {
      const lido = await pedidoGravado(admin, row.organization_id, refused.orderExternalId);
      if (lido.erro) return { consumer_key, status: "error", detail: lido.erro };
      if (lido.pedido?.is_anonymized === true) {
        return { consumer_key, status: "ok", detail: "pagamento_recusado_titular_anonimizado" };
      }
      criadoEm = lido.pedido?.ordered_at ?? null;
    }
    // Pedido que ainda não está gravado não tem data de criação: falha fechada.
    const referencia = referenciaDoAviso(recebidoEm, criadoEm);
    const antes = await anonimizacaoDepoisDe(admin, row.organization_id, referencia);
    if (antes.erro) return { consumer_key, status: "error", detail: antes.erro };
    if (antes.anterior) {
      return { consumer_key, status: "ok", detail: "aviso_anterior_a_anonimizacao" };
    }
    const contato = await resolveOrCreateYampiContact(admin, row.organization_id, refused.customer);
    if (contato.anonimizado) {
      return { consumer_key, status: "ok", detail: "pagamento_recusado_titular_anonimizado" };
    }
    // De novo, logo antes da cobrança: a anonimização pode ter corrido no meio.
    const depois = await anonimizacaoDepoisDe(admin, row.organization_id, referencia);
    if (depois.erro) return { consumer_key, status: "error", detail: depois.erro };
    if (depois.anterior) {
      return { consumer_key, status: "ok", detail: "aviso_anterior_a_anonimizacao" };
    }
    const contactId = contato.id;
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
    const antes = await anonimizacaoDepoisDe(admin, row.organization_id, recebidoEm);
    if (antes.erro) return { consumer_key, status: "error", detail: antes.erro };
    if (antes.anterior) {
      return { consumer_key, status: "ok", detail: "aviso_anterior_a_anonimizacao" };
    }
    const { id: contactId } = await resolveOrCreateYampiContact(
      admin,
      row.organization_id,
      cart.customer,
    );
    const depois = await anonimizacaoDepoisDe(admin, row.organization_id, recebidoEm);
    if (depois.erro) return { consumer_key, status: "error", detail: depois.erro };
    if (depois.anterior) {
      return { consumer_key, status: "ok", detail: "aviso_anterior_a_anonimizacao" };
    }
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

  // A linha existente é lida ANTES de resolver o contato: o pedido já
  // anonimizado (LGPD) não pode ganhar contato novo numa reentrega.
  const lido = await pedidoGravado(admin, row.organization_id, order.externalId);
  if (lido.erro) {
    return { consumer_key, status: "error", detail: lido.erro };
  }
  const previous = lido.pedido;

  // Criação do pedido: a gravada; senão a da Yampi; senão, no `order.created`,
  // a própria chegada. Evento de pedido que nunca foi visto e sem data de
  // criação fica sem referência: falha fechada.
  const criadoEm =
    previous?.ordered_at ??
    order.createdAtRemote ??
    (row.event_type === "yampi.order_created" ? recebidoEm : null);
  const referencia = referenciaDoAviso(recebidoEm, criadoEm);

  let semDadosPessoais = previous?.is_anonymized === true;
  let contato: ContatoDoAviso = { id: null, anonimizado: semDadosPessoais };
  if (!semDadosPessoais) {
    // Conferida logo antes de resolver (e talvez criar) o contato.
    const antes = await anonimizacaoDepoisDe(admin, row.organization_id, referencia);
    if (antes.erro) return { consumer_key, status: "error", detail: antes.erro };
    semDadosPessoais = antes.anterior;
  }
  if (!semDadosPessoais) {
    contato = await resolveOrCreateYampiContact(admin, row.organization_id, order.customer);
    semDadosPessoais = contato.anonimizado;
  }
  if (!semDadosPessoais) {
    // E de novo logo antes de gravar: a anonimização pode ter corrido no meio.
    const depois = await anonimizacaoDepoisDe(admin, row.organization_id, referencia);
    if (depois.erro) return { consumer_key, status: "error", detail: depois.erro };
    semDadosPessoais = depois.anterior;
  }

  const finalContactId = contato.id ?? previous?.contact_id ?? null;
  const finalStatus = statusSemVoltar(previous?.status ?? null, order.status);
  const finalTrackingCode = order.trackingCode ?? previous?.tracking_code ?? null;

  // Mesma régua do worker da Loja Integrada: depois da anonimização o
  // operacional (status, total) continua sendo atualizado, mas contato, id do
  // cliente, `payload` e `tracking_code` não entram na escrita.
  const operacional = {
    status: finalStatus,
    total_cents: order.totalCents,
    currency: order.currency,
    payment_method: order.paymentMethod,
    fulfillment_status: order.fulfillmentStatus,
    // A criação é a referência da régua acima: não é trocada por "agora" quando
    // um aviso posterior vem sem `created_at`.
    ordered_at: order.createdAtRemote ?? criadoEm ?? order.orderedAt,
    updated_at_remote: order.updatedAtRemote,
    updated_at: new Date().toISOString(),
  };
  const pessoal = {
    customer_external_id: order.customer.externalId,
    contact_id: finalContactId,
    payload: order.payload ?? {},
    tracking_code: finalTrackingCode,
  };
  // A supressão fica GRAVADA no pedido sem contato vivo: os próximos avisos do
  // mesmo pedido batem no portão de `is_anonymized` lá em cima. Pedido ligado
  // a outro contato vivo não é marcado.
  const suprimir: { is_anonymized?: boolean } =
    semDadosPessoais && !previous?.contact_id ? { is_anonymized: true } : {};

  let escrita: { error: { message: string } | null };
  if (!previous) {
    // Insert, nunca upsert: um pedido gravado (e anonimizado) entre a leitura
    // e aqui dá 23505, e o dreno reprocessa pelo caminho do update.
    escrita = await admin.from("orders").insert({
      organization_id: row.organization_id,
      external_provider: YAMPI_PROVIDER,
      external_id: order.externalId,
      ...operacional,
      ...(semDadosPessoais ? suprimir : pessoal),
    });
  } else if (semDadosPessoais) {
    escrita = await admin
      .from("orders")
      .update({ ...operacional, ...suprimir })
      .eq("organization_id", row.organization_id)
      .eq("external_provider", YAMPI_PROVIDER)
      .eq("external_id", order.externalId);
  } else {
    // Colunas pessoais só voltam numa linha que continua NÃO anonimizada.
    const { data: gravadas, error } = await admin
      .from("orders")
      .update({ ...operacional, ...pessoal })
      .eq("organization_id", row.organization_id)
      .eq("external_provider", YAMPI_PROVIDER)
      .eq("external_id", order.externalId)
      .eq("is_anonymized", false)
      .select("id");
    escrita = { error };
    if (!error && (gravadas ?? []).length === 0) {
      semDadosPessoais = true;
      escrita = await admin
        .from("orders")
        .update(operacional)
        .eq("organization_id", row.organization_id)
        .eq("external_provider", YAMPI_PROVIDER)
        .eq("external_id", order.externalId);
    }
  }

  if (escrita.error) {
    return { consumer_key, status: "error", detail: escrita.error.message };
  }

  if (semDadosPessoais) {
    return { consumer_key, status: "ok", detail: "pedido_de_titular_anonimizado" };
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
