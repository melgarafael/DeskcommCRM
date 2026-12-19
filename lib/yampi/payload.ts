import type { Json } from "@/lib/database.types";

/**
 * Extratores e normalizadores puros para payloads de webhook da Yampi.
 *
 * A Yampi encapsula objetos aninhados no formato Fractal (`{ data: ... }`) ou
 * planos dependendo da versão/evento. Todos os leitores abaixo desembrulham
 * `.data` de forma transparente e nunca gravam PII em `orders.payload`.
 */

export type YampiOrderStatus =
  | "pending"
  | "paid"
  | "cancelled"
  | "fulfilled"
  | "shipped"
  | "delivered"
  | "refunded";

export type YampiFulfillmentStatus = "unpacked" | "packed" | "shipped" | "delivered";

export interface YampiCustomerInfo {
  externalId: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface YampiParsedOrder {
  externalId: string;
  orderNumber: string | null;
  customer: YampiCustomerInfo;
  status: YampiOrderStatus;
  fulfillmentStatus: YampiFulfillmentStatus | null;
  trackingCode: string | null;
  trackingUrl: string | null;
  paymentMethod: string | null;
  isPixPending: boolean;
  pixCode: string | null;
  pixQrCodeUrl: string | null;
  paymentUrl: string | null;
  totalCents: number;
  currency: string;
  orderedAt: string;
  updatedAtRemote: string | null;
  /** `created_at` da Yampi no fuso dela; `null` quando não veio ou não se lê (o `orderedAt` cai em "agora"). */
  createdAtRemote: string | null;
  payload: Json;
}

export interface YampiParsedPaymentRefused {
  orderExternalId: string | null;
  transactionId: string | null;
  orderNumber: string | null;
  customer: YampiCustomerInfo;
  paymentMethod: string | null;
  refusedReason: string | null;
  retryUrl: string | null;
  totalCents: number;
  currency: string;
  /** `created_at` do PEDIDO, quando o aviso o traz; `null` senão. */
  createdAtRemote: string | null;
}

export interface YampiParsedAbandonedCart {
  cartExternalId: string;
  /** `created_at` da Yampi; `null` quando não veio. */
  createdAtRemote: string | null;
  customer: YampiCustomerInfo;
  checkoutUrl: string | null;
  totalCents: number;
  currency: string;
  itemsSummary: string | null;
}

export function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Desembrulha `{ data: ... }` do padrão Fractal usado pela API da Yampi. */
export function unwrapData(value: unknown): Record<string, unknown> | null {
  const obj = asObject(value);
  if (!obj) return null;
  const inner = asObject(obj.data);
  return inner ?? obj;
}

export function unwrapDataArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.map(asObject).filter((v): v is Record<string, unknown> => v !== null);
  }
  const obj = asObject(value);
  if (obj && Array.isArray(obj.data)) {
    return obj.data.map(asObject).filter((v): v is Record<string, unknown> => v !== null);
  }
  return [];
}

export function asText(value: unknown): string | null {
  if (typeof value === "string") {
    const clean = value.trim();
    return clean.length > 0 ? clean : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

export function toCents(value: unknown): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return 0;
    return Math.round(value * 100);
  }
  if (typeof value === "string") {
    const normalized = value.replace(",", ".").trim();
    const parsed = Number.parseFloat(normalized);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.round(parsed * 100);
  }
  return 0;
}

export function formatBrlFromCents(cents: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}

/** Deslocamento do fuso `fuso` (IANA) no instante `instante`, em ms; `null` se o nome não é um fuso. */
function deslocamentoDoFuso(fuso: string, instante: number): number | null {
  let partes: Intl.DateTimeFormatPart[];
  try {
    partes = new Intl.DateTimeFormat("en-US", {
      timeZone: fuso,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(instante));
  } catch {
    return null;
  }
  const n = (tipo: string) => Number(partes.find((p) => p.type === tipo)?.value);
  const parede = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return parede - Math.floor(instante / 1000) * 1000;
}

/**
 * A data da Yampi como veio, no fuso que veio junto (`{ date, timezone }`), em
 * ISO UTC. `null` quando falta, quando não se lê ou quando o fuso é desconhecido:
 * quem usa a data para decidir (a régua da LGPD no worker) falha fechado, em vez
 * de trocar a data que faltou por "agora" ou pela hora do servidor.
 */
export function dataDaYampi(value: unknown): string | null {
  const obj = asObject(value);
  const bruto = asText(obj?.date) ?? asText(value);
  if (!bruto) return null;
  const texto = bruto.trim().replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(texto)) {
    const absoluto = Date.parse(texto);
    return Number.isNaN(absoluto) ? null : new Date(absoluto).toISOString();
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(texto);
  const fuso = asText(obj?.timezone);
  if (!m || !fuso) return null;
  const parede = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] ?? 0),
    Number((m[7] ?? "0").padEnd(3, "0")),
  );
  const fixo = /^([+-])(\d{2}):?(\d{2})$/.exec(fuso);
  if (fixo) {
    const minutos = Number(fixo[2]) * 60 + Number(fixo[3]);
    return new Date(parede - (fixo[1] === "-" ? -1 : 1) * minutos * 60_000).toISOString();
  }
  // Duas passadas: o deslocamento é o do instante real, não o da hora de parede.
  const primeiro = deslocamentoDoFuso(fuso, parede);
  if (primeiro === null) return null;
  const segundo = deslocamentoDoFuso(fuso, parede - primeiro);
  if (segundo === null) return null;
  return new Date(parede - segundo).toISOString();
}

/**
 * O telefone do cliente em E.164 do Brasil. O `ddd+number` da Yampi chega sem
 * o 55: número de 10 ou 11 dígitos sem `+` é brasileiro. A MESMA regra de
 * `fn_lgpd_telefone_da_marca`, que grava e compara a marca de apagamento.
 */
export function telefoneDoClienteYampi(bruto: string | null): string | null {
  if (!bruto) return null;
  const comMais = bruto.trim().startsWith("+");
  let digitos = bruto.replace(/\D/g, "");
  if (!comMais) digitos = digitos.replace(/^0+/, "");
  if (!comMais && /^[1-9][1-9]\d{8,9}$/.test(digitos)) digitos = `55${digitos}`;
  return digitos.length >= 10 && digitos.length <= 15 ? `+${digitos}` : null;
}

function parseYampiDate(value: unknown, fallbackIso: string): string {
  const obj = asObject(value);
  const raw = asText(obj?.date) ?? asText(value);
  if (!raw) return fallbackIso;
  const date = new Date(raw.includes("T") ? raw : raw.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? fallbackIso : date.toISOString();
}

export function extractCustomer(
  resource: Record<string, unknown>,
  fallbackResource?: Record<string, unknown> | null,
): YampiCustomerInfo {
  const cust =
    unwrapData(resource.customer) ??
    unwrapData(fallbackResource?.customer) ??
    null;

  const phoneObj = asObject(cust?.phone) ?? asObject(resource.phone);
  const rawPhone =
    asText(phoneObj?.full_number) ??
    asText(phoneObj?.formated_number) ??
    (asText(phoneObj?.ddd) && asText(phoneObj?.number)
      ? `${asText(phoneObj?.ddd)}${asText(phoneObj?.number)}`
      : null) ??
    asText(cust?.phone) ??
    asText(resource.customer_phone) ??
    asText(resource.phone);

  const firstName = asText(cust?.first_name);
  const lastName = asText(cust?.last_name);
  const fullName =
    asText(cust?.name) ??
    (firstName && lastName ? `${firstName} ${lastName}` : firstName) ??
    asText(resource.customer_name) ??
    asText(resource.name);

  return {
    externalId: asText(cust?.id) ?? asText(resource.customer_id),
    name: fullName,
    email: asText(cust?.email) ?? asText(resource.customer_email) ?? asText(resource.email),
    phone: rawPhone,
  };
}

function mapYampiStatus(
  statusAlias: string | null,
  eventType: string,
): { status: YampiOrderStatus; fulfillment: YampiFulfillmentStatus | null } {
  const alias = statusAlias?.toLowerCase() ?? "";

  if (eventType === "yampi.order_paid") {
    return { status: "paid", fulfillment: null };
  }

  if (alias.includes("refund") || alias === "estornado" || alias === "reembolsado") {
    return { status: "refunded", fulfillment: null };
  }
  if (alias.includes("cancel") || alias === "cancelado" || alias === "voided") {
    return { status: "cancelled", fulfillment: null };
  }
  if (alias.includes("deliver") || alias === "entregue") {
    return { status: "delivered", fulfillment: "delivered" };
  }
  if (
    alias.includes("ship") ||
    alias === "sent" ||
    alias === "enviado" ||
    alias === "in_transit" ||
    alias === "on_delivery"
  ) {
    return { status: "shipped", fulfillment: "shipped" };
  }
  if (
    alias === "in_production" ||
    alias === "in_separation" ||
    alias === "ready_for_shipping" ||
    alias === "invoiced" ||
    alias === "fulfilled" ||
    alias === "separado"
  ) {
    return { status: "fulfilled", fulfillment: "packed" };
  }
  if (
    alias === "paid" ||
    alias === "approved" ||
    alias === "authorized" ||
    alias === "pago"
  ) {
    return { status: "paid", fulfillment: "unpacked" };
  }
  return { status: "pending", fulfillment: null };
}

function extractTransactionDetails(resource: Record<string, unknown>): {
  paymentMethod: string | null;
  pixCode: string | null;
  pixQrCodeUrl: string | null;
  paymentUrl: string | null;
  refusedReason: string | null;
} {
  const txList = unwrapDataArray(resource.transactions);
  const tx = txList[0] ?? resource;
  const paymentObj = unwrapData(tx.payment) ?? unwrapData(resource.payment);
  const metadata = unwrapData(tx.metadata) ?? asObject(tx.metadata);

  const paymentMethod =
    asText(paymentObj?.alias) ??
    asText(paymentObj?.name) ??
    asText(tx.payment_method) ??
    asText(resource.payment_method);

  const pixCode =
    asText(metadata?.pix_code) ??
    asText(metadata?.qr_code) ??
    asText(metadata?.qrcode) ??
    asText(tx.pix_code) ??
    asText(resource.pix_code);

  const pixQrCodeUrl =
    asText(metadata?.qr_code_url) ??
    asText(metadata?.qrcode_url) ??
    asText(tx.pix_qr_code_url) ??
    asText(resource.pix_qr_code_url);

  const paymentUrl =
    asText(tx.billet_url) ??
    asText(tx.payment_url) ??
    asText(metadata?.pix_url) ??
    asText(resource.payment_url) ??
    asText(resource.billet_url);

  const refusedReason =
    asText(tx.error_message) ??
    asText(tx.acquirer_message) ??
    asText(tx.status_reason);

  return { paymentMethod, pixCode, pixQrCodeUrl, paymentUrl, refusedReason };
}

/**
 * Allowlist estrita para `orders.payload`: zero dados pessoais (LGPD).
 */
export function yampiOrderPayloadWithoutPii(
  resource: Record<string, unknown>,
  extras: {
    orderNumber: string | null;
    statusAlias: string | null;
    isPixPending: boolean;
  },
): Json {
  const out: Record<string, string | number | boolean> = {
    platform: "yampi",
  };
  const id = asText(resource.id);
  if (id) out.id = id;
  if (extras.orderNumber) out.number = extras.orderNumber;
  if (extras.statusAlias) out.status_alias = extras.statusAlias;
  // O rastreio NÃO entra: ele mora só na coluna `tracking_code`, que o pedido
  // suprimido não recebe e que `trg_lgpd_pedido_anonimizado_sem_rastreio`
  // (migration 9762) zera em todo pedido anonimizado.
  out.is_pix_pending = extras.isPixPending;
  return out;
}

export function parseYampiOrder(
  webhookBody: Record<string, unknown>,
  eventType: string,
): YampiParsedOrder | null {
  const resource = unwrapData(webhookBody.resource) ?? unwrapData(webhookBody.data) ?? webhookBody;
  const externalId = asText(resource.id) ?? asText(resource.order_id);
  if (!externalId) return null;

  const nowIso = new Date().toISOString();
  const statusObj = unwrapData(resource.status);
  const statusAlias = asText(statusObj?.alias) ?? asText(resource.status);
  const mapped = mapYampiStatus(statusAlias, eventType);

  const shipments = unwrapDataArray(resource.shipments);
  const firstShipment = shipments[0];
  const trackingCode =
    asText(resource.track_code) ??
    asText(resource.tracking_code) ??
    asText(firstShipment?.track_code) ??
    asText(firstShipment?.tracking_code);
  const trackingUrl =
    asText(resource.track_url) ??
    asText(resource.tracking_url) ??
    asText(firstShipment?.track_url) ??
    asText(firstShipment?.tracking_url);

  const tx = extractTransactionDetails(resource);
  const methodNorm = tx.paymentMethod?.toLowerCase() ?? "";
  const isPix = methodNorm.includes("pix") || Boolean(tx.pixCode);
  const isPixPending = mapped.status === "pending" && isPix;

  const orderNumber = asText(resource.number);
  const currency = asText(resource.currency)?.toUpperCase();

  return {
    externalId,
    orderNumber,
    customer: extractCustomer(resource),
    status: mapped.status,
    fulfillmentStatus: trackingCode && !mapped.fulfillment ? "shipped" : mapped.fulfillment,
    trackingCode,
    trackingUrl,
    paymentMethod: tx.paymentMethod,
    isPixPending,
    pixCode: tx.pixCode,
    pixQrCodeUrl: tx.pixQrCodeUrl,
    paymentUrl: tx.paymentUrl,
    totalCents: toCents(resource.value_total ?? resource.total ?? resource.amount),
    currency: currency && currency.length === 3 ? currency : "BRL",
    // A data gravada segue a leitura de sempre; `dataDaYampi` (que recusa a hora
    // sem fuso) é só a referência da régua da LGPD, em `createdAtRemote`.
    orderedAt: parseYampiDate(resource.created_at, nowIso),
    createdAtRemote: dataDaYampi(resource.created_at),
    updatedAtRemote: resource.updated_at ? parseYampiDate(resource.updated_at, nowIso) : null,
    payload: yampiOrderPayloadWithoutPii(resource, {
      orderNumber,
      statusAlias,
      isPixPending,
    }),
  };
}

export function parseYampiPaymentRefused(
  webhookBody: Record<string, unknown>,
): YampiParsedPaymentRefused | null {
  const resource = unwrapData(webhookBody.resource) ?? unwrapData(webhookBody.data) ?? webhookBody;
  const orderObj = unwrapData(resource.order);

  const orderExternalId = asText(resource.order_id) ?? asText(orderObj?.id);
  const transactionId = asText(resource.id);
  if (!orderExternalId && !transactionId) return null;

  const tx = extractTransactionDetails(resource);
  const currency = asText(resource.currency ?? orderObj?.currency)?.toUpperCase();

  return {
    orderExternalId,
    transactionId,
    orderNumber: asText(orderObj?.number) ?? asText(resource.order_number),
    customer: extractCustomer(resource, orderObj),
    paymentMethod: tx.paymentMethod,
    refusedReason: tx.refusedReason,
    retryUrl: tx.paymentUrl ?? asText(orderObj?.checkout_url) ?? asText(resource.checkout_url),
    totalCents: toCents(
      resource.amount ?? resource.value ?? orderObj?.value_total ?? orderObj?.total,
    ),
    currency: currency && currency.length === 3 ? currency : "BRL",
    createdAtRemote: dataDaYampi(orderObj?.created_at),
  };
}

export function parseYampiAbandonedCart(
  webhookBody: Record<string, unknown>,
): YampiParsedAbandonedCart | null {
  const resource = unwrapData(webhookBody.resource) ?? unwrapData(webhookBody.data) ?? webhookBody;
  const cartExternalId = asText(resource.id) ?? asText(resource.token);
  if (!cartExternalId) return null;

  const items = unwrapDataArray(resource.items);
  const titles = items
    .map((item) => {
      const sku = unwrapData(item.sku);
      return asText(sku?.title) ?? asText(item.name) ?? asText(item.title);
    })
    .filter((t): t is string => t !== null);

  const currency = asText(resource.currency)?.toUpperCase();

  return {
    cartExternalId,
    createdAtRemote: dataDaYampi(resource.created_at),
    customer: extractCustomer(resource),
    checkoutUrl:
      asText(resource.checkout_url) ??
      asText(resource.recovery_url) ??
      asText(resource.url),
    totalCents: toCents(resource.value_total ?? resource.total ?? resource.amount),
    currency: currency && currency.length === 3 ? currency : "BRL",
    itemsSummary: titles.length > 0 ? titles.slice(0, 5).join(", ") : null,
  };
}

function projectCustomer(rawCustomer: unknown): Record<string, unknown> | undefined {
  const cust = unwrapData(rawCustomer);
  if (!cust) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of ["id", "name", "first_name", "last_name", "email"] as const) {
    if (cust[key] !== undefined) out[key] = cust[key];
  }
  if (cust.phone !== undefined) {
    const phoneObj = asObject(cust.phone);
    if (phoneObj) {
      const p: Record<string, unknown> = {};
      for (const k of ["full_number", "formated_number", "ddd", "number"] as const) {
        if (phoneObj[k] !== undefined) p[k] = phoneObj[k];
      }
      out.phone = p;
    } else {
      out.phone = cust.phone;
    }
  }
  return out;
}

/**
 * Recorta o corpo bruto da Yampi aos campos que o `yampi-order-worker` consome
 * (pedido, pagamento, rastreio, carrinho e id/nome/e-mail/telefone do cliente).
 * O worker aplica o recorte ao corpo que lê do arquivo do webhook; nada disto
 * vai para o `event_log`, que leva só identificadores.
 */
export function projectYampiWebhookForEventLog(
  webhookBody: Record<string, unknown>,
): Record<string, unknown> {
  const resource = unwrapData(webhookBody.resource) ?? unwrapData(webhookBody.data) ?? {};
  const projectedResource: Record<string, unknown> = {};

  for (const key of [
    "id",
    "order_id",
    "number",
    "order_number",
    "token",
    "status",
    "value_total",
    "total",
    "amount",
    "value",
    "currency",
    "created_at",
    "updated_at",
    "track_code",
    "tracking_code",
    "track_url",
    "tracking_url",
    "checkout_url",
    "recovery_url",
    "url",
    "payment_method",
    "pix_code",
    "pix_qr_code_url",
    "payment_url",
    "billet_url",
    "error_message",
    "acquirer_message",
    "status_reason",
    "customer_id",
    "customer_name",
    "customer_email",
    "customer_phone",
    "name",
    "email",
    "phone",
    "payment",
  ] as const) {
    if (resource[key] !== undefined) projectedResource[key] = resource[key];
  }

  const cust = projectCustomer(resource.customer);
  if (cust) projectedResource.customer = cust;

  const shipments = unwrapDataArray(resource.shipments).map((s) => ({
    track_code: s.track_code,
    tracking_code: s.tracking_code,
    track_url: s.track_url,
    tracking_url: s.tracking_url,
  }));
  if (shipments.length > 0) projectedResource.shipments = shipments;

  const txs = unwrapDataArray(resource.transactions).map((tx) => {
    const meta = unwrapData(tx.metadata) ?? asObject(tx.metadata);
    return {
      id: tx.id,
      payment: tx.payment,
      payment_method: tx.payment_method,
      billet_url: tx.billet_url,
      payment_url: tx.payment_url,
      pix_code: tx.pix_code,
      pix_qr_code_url: tx.pix_qr_code_url,
      error_message: tx.error_message,
      acquirer_message: tx.acquirer_message,
      status_reason: tx.status_reason,
      metadata: meta
        ? {
            pix_code: meta.pix_code,
            qr_code: meta.qr_code,
            qrcode: meta.qrcode,
            qr_code_url: meta.qr_code_url,
            qrcode_url: meta.qrcode_url,
            pix_url: meta.pix_url,
          }
        : undefined,
    };
  });
  if (txs.length > 0) projectedResource.transactions = txs;

  const items = unwrapDataArray(resource.items).map((item) => {
    const sku = unwrapData(item.sku);
    return {
      name: item.name,
      title: item.title,
      sku: sku ? { title: sku.title } : undefined,
    };
  });
  if (items.length > 0) projectedResource.items = items;

  const orderObj = unwrapData(resource.order);
  if (orderObj) {
    const orderProj: Record<string, unknown> = {};
    for (const k of ["id", "number", "value_total", "total", "currency", "checkout_url"] as const) {
      if (orderObj[k] !== undefined) orderProj[k] = orderObj[k];
    }
    const orderCust = projectCustomer(orderObj.customer);
    if (orderCust) orderProj.customer = orderCust;
    projectedResource.order = orderProj;
  }

  const merchant = asObject(webhookBody.merchant);
  return {
    event: webhookBody.event,
    time: webhookBody.time,
    merchant: merchant ? { id: merchant.id, alias: merchant.alias } : undefined,
    resource: projectedResource,
  };
}
