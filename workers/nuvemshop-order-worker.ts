/**
 * Consome `nuvemshop.order_*` e GRAVA o pedido em `orders`.
 *
 * A tabela `orders` era lida em quatro telas/rotas e não tinha escritor: o
 * webhook da Nuvemshop emitia o evento e ninguém o consumia (anti-pattern nº 3
 * do `CLAUDE.md`). Toda leitura de pedido devolvia vazio, mesmo com a loja
 * integrada e saudável.
 *
 * ── O CORPO DO WEBHOOK NÃO TRAZ O PEDIDO ────────────────────────────────────
 *
 * A primeira versão deste consumidor traduzia o `payload` do evento como se ele
 * fosse o pedido. Não é: o webhook da Nuvemshop manda só `{ store_id, event,
 * id }`, onde `id` é o id do pedido na loja (a documentação deles é explícita).
 * O consumidor gravava, para todo pedido real, uma linha de R$ 0,00, pendente,
 * sem cliente e sem vínculo — o pior modo de falha, porque o evento era marcado
 * consumido e a linha errada ficava para sempre.
 *
 * Agora o `id` do evento é a CHAVE, e o pedido vem da API da loja
 * (`GET /orders/{id}`), com `NuvemshopApiClient` e as mesmas credenciais que o
 * catálogo usa (`lib/nuvemshop/credenciais.ts`). Se a API falhar — rede, 429,
 * 5xx, loja desconectada — este handler devolve `status: "error"` e o dreno
 * reagenda com backoff: o evento NÃO entra em `consumed_by`. Perder o pedido é
 * pior do que processá-lo tarde.
 *
 * ── O VÍNCULO COM O CONTATO ─────────────────────────────────────────────────
 *
 * `customer_external_id` é o id do cliente NA LOJA; é por ele que a exportação
 * de LGPD acha o pedido (`lib/lgpd/export-collector.ts`, `lib/lgpd/repository.ts`
 * — ambos procuram `contacts.source_metadata->>'nuvemshop_customer_id'`).
 *
 * Com o pedido em mãos, o contato é procurado SÓ na mesma organização: pelo id
 * do cliente na loja, depois por e-mail e depois por telefone (E.164). Sem
 * correspondência, `contact_id` fica NULO e o pedido é gravado assim mesmo —
 * este caminho NUNCA cria contato nem casa identidade entre organizações. Um
 * vínculo já existente é preservado numa reentrega.
 *
 * ── IDEMPOTÊNCIA ────────────────────────────────────────────────────────────
 *
 * Chave natural da tabela (`organization_id, external_provider, external_id`):
 * duas entregas do mesmo pedido = uma linha. A busca devolve o ESTADO ATUAL do
 * pedido, então o mesmo handler serve `order/paid`, `order/cancelled` e
 * `order/updated` — que já são assinados —, e o status nunca anda para trás.
 *
 * O backlog de `order_created` que já está pendente no `event_log` é consumido
 * no primeiro ciclo do dreno depois do merge, um a um, com o intervalo mínimo
 * por loja de `lib/nuvemshop/limite-de-requisicoes.ts`.
 */
import type { Json } from "@/lib/database.types";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { findContactByExternalId } from "@/lib/lgpd/repository";
import { NuvemshopApiClient } from "@/lib/nuvemshop/api-client";
import { credenciaisDaLoja } from "@/lib/nuvemshop/credenciais";
import { comLimiteDaLoja } from "@/lib/nuvemshop/limite-de-requisicoes";
import { createAdminClient } from "@/lib/supabase/admin";

export const NUVEMSHOP_ORDER_CONSUMER_KEY = "nuvemshop-order.v1";
export const EVENTO_DO_PEDIDO = "nuvemshop.order_created";

/**
 * `order/paid`, `order/cancelled` e `order/updated` são assinados no OAuth
 * (`lib/nuvemshop/config.ts`) e não tinham consumidor: o pedido pago ou
 * cancelado na loja continuava `pending` aqui. Como a busca devolve o estado
 * atual, o mesmo handler os consome sem nenhuma consulta extra.
 */
export const EVENTOS_DO_PEDIDO = [
  EVENTO_DO_PEDIDO,
  "nuvemshop.order_paid",
  "nuvemshop.order_cancelled",
  "nuvemshop.order_updated",
] as const;

export type EventoDoPedido = (typeof EVENTOS_DO_PEDIDO)[number];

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
  customerEmail: string | null;
  customerPhone: string | null;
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

/**
 * O que do pedido vai para `orders.payload`: só campos do PEDIDO, nunca da
 * pessoa. Lista de PERMITIDOS, não de proibidos: a API da loja manda o cliente
 * em vários lugares (`customer`, `contact_email`, `contact_phone`,
 * `contact_name`, endereços, `note`...), e a anonimização de LGPD
 * (`fn_lgpd_cascade_redact_contact`) só tira uma lista fixa de chaves — e só
 * alcança pedido com `contact_id`. Dado pessoal que não entra não precisa ser
 * apagado depois. Nenhuma tela lê `payload`; o que ela mostra vem das colunas.
 */
const CAMPOS_DO_PEDIDO_NO_PAYLOAD = [
  "id",
  "number",
  "status",
  "payment_status",
  "shipping_status",
  "total",
  "subtotal",
  "discount",
  "currency",
  "gateway",
  "gateway_name",
  "created_at",
  "updated_at",
  "paid_at",
  "cancelled_at",
  "closed_at",
] as const;

export function payloadSemDadoPessoal(corpo: Record<string, unknown>): Json {
  const payload: Record<string, string | number | boolean> = {};
  for (const campo of CAMPOS_DO_PEDIDO_NO_PAYLOAD) {
    const valor = corpo[campo];
    // Só valor escalar: um objeto aninhado poderia trazer a pessoa de volta.
    if (typeof valor === "string" || typeof valor === "number" || typeof valor === "boolean") {
      payload[campo] = valor;
    }
  }
  return payload;
}

/**
 * Id do pedido que o webhook mandou. O corpo real é `{ store_id, event, id }`;
 * o `data` do envelope antigo continua aceito porque há emissor em produção que
 * não dá para reescrever de trás para frente.
 */
export function idDoPedidoNoEvento(row: EventRow): string | null {
  const payload = objeto(row.payload) ?? {};
  const envelope = objeto(payload.data);
  return (
    texto(payload.id) ??
    texto(payload.order_id) ??
    texto(envelope?.id) ??
    texto(envelope?.order_id)
  );
}

/**
 * Traduz o pedido da API da loja para a linha de `orders`. Devolve `null`
 * quando a resposta não traz id: sem ele não existe chave natural e gravar
 * criaria uma linha órfã a cada reentrega.
 */
export function pedidoDaApi(corpo: Record<string, unknown>): PedidoGravavel | null {
  const externalId = texto(corpo.id) ?? texto(corpo.order_id);
  if (!externalId) return null;

  const cliente = objeto(corpo.customer);
  const emitidoEm = new Date().toISOString();
  const moeda = texto(corpo.currency)?.toUpperCase();

  return {
    externalId,
    // `customer.id` é o id do cliente na loja; `contact_id` do pedido é o
    // mesmo número em parte das respostas. Nunca é o id interno de contato.
    customerExternalId:
      texto(cliente?.id) ?? texto(corpo.customer_id) ?? texto(corpo.contact_id),
    customerEmail: texto(cliente?.email) ?? texto(corpo.contact_email),
    customerPhone: texto(cliente?.phone) ?? texto(corpo.contact_phone),
    status: statusDoPedido(corpo),
    totalCents: centavos(corpo.total ?? corpo.total_price),
    currency: moeda && moeda.length === 3 ? moeda : "BRL",
    paymentMethod: formaDePagamento(corpo),
    fulfillmentStatus: situacaoDeEntrega(corpo),
    orderedAt: dataIso(corpo.created_at, emitidoEm),
    updatedAtRemote: texto(corpo.updated_at) ? dataIso(corpo.updated_at, emitidoEm) : null,
    payload: payloadSemDadoPessoal(corpo),
  };
}

/**
 * O status que vai para a linha: o do pedido, exceto quando ele REBAIXARIA um
 * pedido que já está mais adiante no fluxo.
 */
function statusSemVoltar(existente: string | null, novo: StatusDoPedido): StatusDoPedido {
  const atual = existente as StatusDoPedido | null;
  if (!atual || !(atual in POSTO_DO_STATUS)) return novo;
  return POSTO_DO_STATUS[novo] >= POSTO_DO_STATUS[atual] ? novo : atual;
}

export async function processNuvemshopOrderCreated(row: EventRow): Promise<HandlerResult> {
  const consumer_key = NUVEMSHOP_ORDER_CONSUMER_KEY;
  if (!(EVENTOS_DO_PEDIDO as readonly string[]).includes(row.event_type)) {
    return { consumer_key, status: "skipped", detail: "evento_nao_consumido" };
  }

  const externalId = idDoPedidoNoEvento(row);
  if (!externalId) {
    // Lacuna declarada: sem o id do webhook não há o que buscar nem chave
    // natural. Não grava nada (melhor não ter pedido do que ter dois).
    return { consumer_key, status: "skipped", detail: "pedido_sem_id_externo" };
  }

  // A falha da credencial/da loja TAMBÉM não consome o evento: integração
  // reconectada devolve o pedido no próximo ciclo em vez de perdê-lo.
  const creds = await credenciaisDaLoja(row.organization_id);
  if (!creds) {
    return { consumer_key, status: "error", detail: "loja_sem_credencial" };
  }

  const client = new NuvemshopApiClient({
    storeId: creds.storeId,
    accessToken: creds.accessToken,
  });

  let corpo: Record<string, unknown>;
  try {
    corpo = await comLimiteDaLoja(creds.storeId, () =>
      client.get<Record<string, unknown>>(`/orders/${encodeURIComponent(externalId)}`),
    );
  } catch (err) {
    // Erro SOBE como `error` (não `skipped`): o dreno conta a tentativa,
    // reagenda com backoff e o evento segue fora de `consumed_by`. Marcar como
    // consumido aqui transformaria uma falha de rede num pedido que nunca
    // existiu.
    const detalhe =
      err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    return { consumer_key, status: "error", detail: `busca_do_pedido_falhou: ${detalhe}` };
  }

  const pedido = pedidoDaApi(corpo ?? {});
  if (!pedido) {
    return { consumer_key, status: "error", detail: "pedido_sem_id_na_resposta_da_api" };
  }

  const admin = createAdminClient();

  // Leitura do que já existe SÓ para preservar `contact_id`, não rebaixar
  // status e enxergar a linha já anonimizada. A escrita continua sendo um
  // único upsert pela chave natural.
  const { data: existente, error: erroLeitura } = await admin
    .from("orders")
    .select("id, contact_id, status, is_anonymized")
    .eq("organization_id", row.organization_id)
    .eq("external_provider", PROVEDOR)
    .eq("external_id", pedido.externalId)
    .maybeSingle();

  if (erroLeitura) {
    return { consumer_key, status: "error", detail: erroLeitura.message };
  }

  const anterior = (existente ?? null) as {
    contact_id: string | null;
    status: string;
    is_anonymized?: boolean | null;
  } | null;

  // Reentrega DEPOIS da anonimização não religa o pedido à pessoa (mesma regra
  // dos workers da Loja Integrada e da Yampi). Fora disso, o contato que JÁ
  // existe nesta organização, pelo id da loja, e-mail ou telefone; sem
  // correspondência o pedido é gravado com `contact_id` nulo — este caminho
  // não cria contato.
  const linhaJaAnonimizada = anterior?.is_anonymized === true;
  const contato = linhaJaAnonimizada
    ? null
    : await findContactByExternalId(
        row.organization_id,
        pedido.customerExternalId,
        pedido.customerEmail,
        pedido.customerPhone,
      );

  const { error } = await admin.from("orders").upsert(
    {
      organization_id: row.organization_id,
      external_id: pedido.externalId,
      external_provider: PROVEDOR,
      customer_external_id: linhaJaAnonimizada ? null : pedido.customerExternalId,
      contact_id: linhaJaAnonimizada ? null : (contato?.id ?? anterior?.contact_id ?? null),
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
