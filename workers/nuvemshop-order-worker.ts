/**
 * Consome `nuvemshop.order_created` e GRAVA o pedido em `orders`.
 *
 * A tabela `orders` era lida em quatro telas/rotas e não tinha escritor: o
 * webhook da Nuvemshop emitia o evento e ninguém o consumia (anti-pattern nº 3
 * do `CLAUDE.md`). Toda leitura de pedido devolvia vazio, mesmo com a loja
 * integrada e saudável.
 *
 * O que este consumidor grava é o que o webhook JÁ traz no payload. Campo que
 * a plataforma não manda fica nulo (ou no default da coluna) — nada é
 * inventado, e a lacuna está declarada no PR.
 *
 * Idempotência pela chave natural da tabela
 * (`organization_id, external_provider, external_id`): duas entregas do mesmo
 * pedido = uma linha. É o mesmo `on conflict` que a doutrina de ingestão pede
 * e que a spec 06 (§5.1) descreve.
 *
 * O vínculo com `contacts` NÃO é resolvido aqui: quem casa identidade é outro
 * caminho. Por isso, no conflito, `contact_id` existente é preservado (nunca
 * sobrescrito por nulo) — um upsert cego apagaria o vínculo que a resolução de
 * contato tivesse acabado de fazer.
 */
import type { Json } from "@/lib/database.types";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

export const NUVEMSHOP_ORDER_CONSUMER_KEY = "nuvemshop-order.v1";
export const EVENTO_DO_PEDIDO = "nuvemshop.order_created";

const PROVEDOR = "nuvemshop";
const CHAVE_NATURAL = "organization_id,external_provider,external_id";

/** Status aceitos pelo CHECK de `orders.status`. */
type StatusDoPedido =
  | "pending"
  | "paid"
  | "cancelled"
  | "fulfilled"
  | "shipped"
  | "delivered"
  | "refunded";

/**
 * Quanto mais adiante no fluxo, maior o posto. Serve para uma entrega ATRASADA
 * de `order_created` não rebaixar um pedido que já foi pago/entregue (o evento
 * pode chegar fora de ordem; a fila não promete ordem).
 */
const POSTO_DO_STATUS: Record<StatusDoPedido, number> = {
  pending: 0,
  paid: 1,
  fulfilled: 2,
  shipped: 3,
  delivered: 4,
  // Terminais: não voltam atrás por um `created` atrasado.
  cancelled: 5,
  refunded: 5,
};

export interface PedidoGravavel {
  externalId: string;
  customerExternalId: string | null;
  status: StatusDoPedido;
  totalCents: number;
  currency: string;
  paymentMethod: string | null;
  fulfillmentStatus: string | null;
  orderedAt: string;
  updatedAtRemote: string | null;
  payload: Json;
}

function objeto(valor: unknown): Record<string, unknown> | null {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

function texto(valor: unknown): string | null {
  if (typeof valor === "string") {
    const limpo = valor.trim();
    return limpo.length > 0 ? limpo : null;
  }
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return null;
}

/**
 * O corpo cru da Nuvemshop traz o pedido no topo (`id`, `status`, `total`…).
 * A spec 06 previa um envelope `{ data }`; aceitamos os dois para não depender
 * de qual dos formatos o receiver atual usa.
 */
function corpoDoPedido(payload: Record<string, unknown>): Record<string, unknown> {
  const envelope = objeto(payload.data);
  return envelope ?? payload;
}

/** `total` vem como string ("259.90") na API da Nuvemshop. */
function centavos(valor: unknown): number {
  const bruto = typeof valor === "number" ? valor : Number.parseFloat(String(valor ?? ""));
  if (!Number.isFinite(bruto) || bruto < 0) return 0;
  return Math.round(bruto * 100);
}

function dataIso(valor: unknown, padrao: string): string {
  const bruto = texto(valor);
  if (!bruto) return padrao;
  const data = new Date(bruto);
  return Number.isNaN(data.getTime()) ? padrao : data.toISOString();
}

function statusDoPedido(corpo: Record<string, unknown>): StatusDoPedido {
  const situacao = texto(corpo.status)?.toLowerCase();
  const pagamento = texto(corpo.payment_status)?.toLowerCase();

  if (pagamento === "refunded") return "refunded";
  if (situacao === "cancelled" || situacao === "canceled" || pagamento === "voided") {
    return "cancelled";
  }
  if (situacao === "closed" || situacao === "fulfilled") return "fulfilled";
  if (pagamento === "paid") return "paid";
  return "pending";
}

function situacaoDeEntrega(corpo: Record<string, unknown>): string | null {
  const bruto = texto(corpo.shipping_status)?.toLowerCase();
  switch (bruto) {
    case "unpacked":
    case "packed":
    case "shipped":
    case "delivered":
      return bruto;
    default:
      return null;
  }
}

function formaDePagamento(corpo: Record<string, unknown>): string | null {
  const detalhes = objeto(corpo.payment_details);
  return (
    texto(detalhes?.method) ??
    texto(corpo.payment_method) ??
    texto(corpo.gateway_name) ??
    null
  );
}

function clienteExterno(corpo: Record<string, unknown>): string | null {
  const cliente = objeto(corpo.customer);
  return texto(corpo.contact_id) ?? texto(cliente?.id) ?? texto(corpo.customer_id) ?? null;
}

/**
 * Traduz o payload do evento para a linha de `orders`. Devolve `null` quando
 * não há id externo: sem ele não existe chave natural e gravar criaria uma
 * linha órfã a cada reentrega.
 */
export function pedidoDoEvento(row: EventRow): PedidoGravavel | null {
  const corpo = corpoDoPedido(row.payload ?? {});
  const externalId = texto(corpo.id) ?? texto(corpo.order_id);
  if (!externalId) return null;

  const emitidoEm =
    typeof row.created_at === "string" && row.created_at
      ? dataIso(row.created_at, new Date().toISOString())
      : new Date().toISOString();
  const moeda = texto(corpo.currency)?.toUpperCase();

  return {
    externalId,
    customerExternalId: clienteExterno(corpo),
    status: statusDoPedido(corpo),
    totalCents: centavos(corpo.total ?? corpo.total_price),
    currency: moeda && moeda.length === 3 ? moeda : "BRL",
    paymentMethod: formaDePagamento(corpo),
    fulfillmentStatus: situacaoDeEntrega(corpo),
    orderedAt: dataIso(corpo.created_at, emitidoEm),
    updatedAtRemote: texto(corpo.updated_at) ? dataIso(corpo.updated_at, emitidoEm) : null,
    payload: corpo as unknown as Json,
  };
}

/**
 * O status que vai para a linha: o do payload, exceto quando ele REBAIXARIA um
 * pedido que já está mais adiante no fluxo.
 */
function statusSemVoltar(existente: string | null, novo: StatusDoPedido): StatusDoPedido {
  const atual = existente as StatusDoPedido | null;
  if (!atual || !(atual in POSTO_DO_STATUS)) return novo;
  return POSTO_DO_STATUS[novo] >= POSTO_DO_STATUS[atual] ? novo : atual;
}

export async function processNuvemshopOrderCreated(row: EventRow): Promise<HandlerResult> {
  const consumer_key = NUVEMSHOP_ORDER_CONSUMER_KEY;
  if (row.event_type !== EVENTO_DO_PEDIDO) {
    return { consumer_key, status: "skipped", detail: "evento_nao_consumido" };
  }

  const pedido = pedidoDoEvento(row);
  if (!pedido) {
    // Lacuna declarada: sem `id` no payload não há chave natural. Não grava
    // nada (melhor não ter pedido do que ter dois).
    return { consumer_key, status: "skipped", detail: "pedido_sem_id_externo" };
  }

  const admin = createAdminClient();

  // Leitura do que já existe SÓ para preservar `contact_id` e não rebaixar
  // status. A escrita continua sendo um único upsert pela chave natural.
  const { data: existente, error: erroLeitura } = await admin
    .from("orders")
    .select("id, contact_id, status")
    .eq("organization_id", row.organization_id)
    .eq("external_provider", PROVEDOR)
    .eq("external_id", pedido.externalId)
    .maybeSingle();

  if (erroLeitura) {
    return { consumer_key, status: "error", detail: erroLeitura.message };
  }

  const anterior = (existente ?? null) as { contact_id: string | null; status: string } | null;

  const { error } = await admin.from("orders").upsert(
    {
      organization_id: row.organization_id,
      external_id: pedido.externalId,
      external_provider: PROVEDOR,
      customer_external_id: pedido.customerExternalId,
      contact_id: anterior?.contact_id ?? null,
      status: statusSemVoltar(anterior?.status ?? null, pedido.status),
      total_cents: pedido.totalCents,
      currency: pedido.currency,
      payment_method: pedido.paymentMethod,
      fulfillment_status: pedido.fulfillmentStatus,
      payload: pedido.payload,
      ordered_at: pedido.orderedAt,
      updated_at_remote: pedido.updatedAtRemote,
      updated_at: new Date().toISOString(),
    },
    { onConflict: CHAVE_NATURAL },
  );

  if (error) {
    return { consumer_key, status: "error", detail: error.message };
  }

  return {
    consumer_key,
    status: "ok",
    detail: anterior ? "pedido_atualizado" : "pedido_gravado",
  };
}
