/**
 * Consome `loja_integrada.order_created` e GRAVA o pedido em `orders`.
 *
 * Mesmo molde do consumidor da Nuvemshop (`workers/nuvemshop-order-worker.ts`,
 * #5439): o webhook só registra o aviso e emite o evento; a tradução para a
 * linha de `orders` acontece aqui, fora do ciclo da requisição.
 *
 * O que muda em relação à Nuvemshop:
 *   - o corpo do webhook da Loja Integrada JÁ traz o pedido inteiro (a
 *     Nuvemshop manda só `store_id`/`event`/`id`), então não há busca na API;
 *   - o status vem no objeto `situacao` (`codigo`, `nome`, `aprovado`,
 *     `cancelado`), não num `status` plano;
 *   - o total vem em `valor_total`;
 *   - a origem em `orders` é `external` (doutrina da #2442) com
 *     `payload.platform = "loja_integrada"` e `external_id` prefixado — a
 *     lista de provedores nativos da tabela não cresce.
 *
 * Idempotência pela chave natural (`organization_id, external_provider,
 * external_id`): duas entregas do mesmo pedido = uma linha. O prefixo
 * `loja_integrada:` garante que o id numérico da Loja Integrada não colida com
 * o de outra plataforma gravando como `external`.
 *
 * Falha de banco NÃO vira log silencioso: o handler devolve `status: "error"`
 * com a mensagem, o dreno mantém o evento para reentrega, e o reenvio grava
 * (lição do CR #5376).
 */
import type { Json, TablesInsert } from "@/lib/database.types";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { encontrarContatoPorTelefoneComAnonimizacao } from "@/lib/channels/contato-por-telefone";
import {
  EVENTO_DO_PEDIDO,
  EVENTO_DO_PEDIDO_ATUALIZADO,
  idExternoDoPedido,
} from "@/lib/loja-integrada/config";
import { createAdminClient } from "@/lib/supabase/admin";

export const LOJA_INTEGRADA_ORDER_CONSUMER_KEY = "loja-integrada-order.v1";

/**
 * Os DOIS eventos que o mesmo pedido gera. O `created` diz que ele existe; o
 * `updated` diz o que aconteceu com ele (pago, enviado, cancelado…). Sem o
 * segundo, o pedido entrava e nunca mais mudava de status.
 */
export const EVENTOS_DO_PEDIDO = [EVENTO_DO_PEDIDO, EVENTO_DO_PEDIDO_ATUALIZADO] as const;

/** Compatibilidade com quem importava o nome antigo. */
export { EVENTO_DO_PEDIDO };

/** Doutrina da #2442: plataforma que não é conector nativo grava como `external`. */
const PROVEDOR_GENERICO = "external";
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
 * Quanto mais adiante no fluxo, maior o posto — uma entrega ATRASADA de
 * `order_created` não rebaixa um pedido que já foi pago/enviado. A fila não
 * promete ordem.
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
  /** Telefone do cliente no corpo, quando a loja manda — é o que liga o pedido ao contato. */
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

/**
 * O corpo cru da Loja Integrada é o pedido no topo. Aceitamos também os
 * envelopes `{ data }` e `{ pedido }` para não depender de qual formato a
 * configuração da loja entrega.
 */
function corpoDoPedido(payload: Record<string, unknown>): Record<string, unknown> {
  return objeto(payload.data) ?? objeto(payload.pedido) ?? payload;
}

/** `valor_total` vem número (às vezes string); guardamos em centavos. */
function centavos(valor: unknown): number {
  const bruto = typeof valor === "number" ? valor : Number.parseFloat(String(valor ?? ""));
  if (!Number.isFinite(bruto) || bruto < 0) return 0;
  return Math.round(bruto * 100);
}

function dataIso(valor: unknown): string | null {
  const bruto = texto(valor);
  if (!bruto) return null;
  const data = new Date(bruto);
  return Number.isNaN(data.getTime()) ? null : data.toISOString();
}

/**
 * `situacao` da Loja Integrada é um objeto (`{ id, codigo, nome, aprovado,
 * cancelado, final }`). Os booleanos são o sinal forte; `codigo`/`nome` cobrem
 * as situações que a loja criou por conta própria ("Pedido separado",
 * "Entregue"…), que não têm código fixo.
 */
function statusDoPedido(corpo: Record<string, unknown>): StatusDoPedido {
  const situacao = objeto(corpo.situacao);
  const sinal = [
    texto(situacao?.codigo),
    texto(situacao?.nome),
    texto(corpo.situacao_codigo),
    texto(corpo.situacao_nome),
    texto(corpo.status),
  ]
    .filter((v): v is string => Boolean(v))
    .join(" ")
    .toLowerCase();

  if (situacao?.cancelado === true || sinal.includes("cancelad")) return "cancelled";
  if (/reembols|estorn|devolvid/.test(sinal)) return "refunded";
  if (/entregue|concluid|finalizad/.test(sinal)) return "delivered";
  if (/enviad|despachad|em_transporte|em_transito/.test(sinal)) return "shipped";
  if (/separac|prepar|faturad|em_producao/.test(sinal)) return "fulfilled";
  if (situacao?.aprovado === true || /aprovad|pago|recebid/.test(sinal)) return "paid";
  return "pending";
}

function situacaoDeEntrega(corpo: Record<string, unknown>): string | null {
  const situacao = objeto(corpo.situacao);
  const sinal = `${texto(situacao?.codigo) ?? ""} ${texto(situacao?.nome) ?? ""}`.toLowerCase();
  if (/entregue|concluid/.test(sinal)) return "delivered";
  if (/enviad|despachad|transporte|transito/.test(sinal)) return "shipped";
  if (/separac|prepar|faturad/.test(sinal)) return "packed";
  return null;
}

function formaDePagamento(corpo: Record<string, unknown>): string | null {
  const pagamentos = Array.isArray(corpo.pagamentos) ? corpo.pagamentos : [];
  const primeiro = objeto(pagamentos[0]);
  const forma = objeto(primeiro?.forma_pagamento);
  return (
    texto(forma?.nome) ??
    texto(primeiro?.forma_pagamento) ??
    texto(corpo.forma_pagamento) ??
    null
  );
}

function clienteExterno(corpo: Record<string, unknown>): string | null {
  const cliente = objeto(corpo.cliente);
  return texto(cliente?.id) ?? texto(corpo.cliente_id) ?? texto(corpo.contact_id) ?? null;
}

/**
 * Chaves em que a Loja Integrada (e os envelopes que ela aceita) costuma mandar
 * o telefone. Qualquer uma serve: o que importa é achar o contato para a
 * anonimização alcançar o pedido.
 */
const CHAVES_DE_TELEFONE = [
  "telefone",
  "telefone_celular",
  "telefone_principal",
  "telefone_comercial",
  "celular",
  "fone",
] as const;

export function telefonesDoCliente(corpo: Record<string, unknown>): string[] {
  const cliente = objeto(corpo.cliente);
  const brutos: string[] = [];
  for (const chave of CHAVES_DE_TELEFONE) {
    const doTopo = texto(corpo[chave]);
    if (doTopo) brutos.push(doTopo);
    const doCliente = texto(cliente?.[chave]);
    if (doCliente) brutos.push(doCliente);
  }
  const lista = Array.isArray(cliente?.telefones) ? cliente.telefones : [];
  for (const item of lista) {
    const doItem = texto(item) ?? texto(objeto(item)?.numero) ?? texto(objeto(item)?.telefone);
    if (doItem) brutos.push(doItem);
  }
  return [...new Set(brutos)];
}

/**
 * O que NUNCA volta para um pedido de contato anonimizado. A lista é de chaves
 * do corpo cru: endereço, telefone e e-mail do cliente inteiros, mais os
 * campos achatados que algumas configurações de loja usam.
 */
const CAMPOS_PESSOAIS = [
  "cliente",
  "cliente_id",
  "customer",
  "customer_id",
  "customer_name",
  "customer_email",
  "customer_phone",
  "cliente_nome",
  "cliente_email",
  "cliente_telefone",
  "shipping_address",
  "billing_address",
  "endereco_entrega",
  "endereco_cobranca",
  "contact_identification",
  "telefone",
  "telefone_celular",
  "telefone_principal",
  "telefone_comercial",
  "celular",
  "fone",
  "email",
] as const;

/** Cópia do payload sem os campos pessoais — o operacional (itens, total, status) fica. */
export function semDadosPessoais(payload: Json): Json {
  const copia = { ...(payload as Record<string, unknown>) };
  for (const chave of CAMPOS_PESSOAIS) delete copia[chave];
  return copia as unknown as Json;
}

/** Endereço do corpo → a chave em que a cascata da LGPD o procura. */
const ENDERECO_NA_CHAVE_DA_CASCATA: Readonly<
  Record<string, "shipping_address" | "billing_address">
> = {
  endereco_entrega: "shipping_address",
  shipping_address: "shipping_address",
  endereco_cobranca: "billing_address",
  billing_address: "billing_address",
};

/**
 * O corpo como ele é GRAVADO em `orders.payload`: o operacional fica onde está e
 * todo dado pessoal vai para as chaves que a anonimização já remove
 * (`fn_lgpd_cascade_redact_contact`, bloco "6. orders": `customer`,
 * `shipping_address`, `billing_address`). Gravar `cliente`/`endereco_entrega`
 * com o nome da Loja Integrada deixava o pedido anonimizado com nome, e-mail,
 * telefone e endereço — a cascata só conhece as chaves da Nuvemshop.
 * Nenhuma tela lê essas chaves; o contrato aqui é o da cascata.
 */
export function payloadNoContratoDaCascata(
  corpo: Record<string, unknown>,
): Record<string, unknown> {
  const gravado: Record<string, unknown> = { ...corpo };
  const customer: Record<string, unknown> = {};
  for (const chave of CAMPOS_PESSOAIS) {
    if (!(chave in corpo)) continue;
    delete gravado[chave];
    const valor = corpo[chave];
    const endereco = ENDERECO_NA_CHAVE_DA_CASCATA[chave];
    const ficha = chave === "cliente" || chave === "customer" ? objeto(valor) : null;
    if (endereco) {
      gravado[endereco] = valor;
    } else if (ficha) {
      Object.assign(customer, ficha);
    } else {
      customer[chave] = valor;
    }
  }
  if (Object.keys(customer).length > 0) gravado.customer = customer;
  return gravado;
}

/**
 * Traduz o payload do evento para a linha de `orders`. Devolve `null` quando
 * não há id: sem ele não existe chave natural, e gravar criaria uma linha
 * órfã a cada reentrega.
 */
export function pedidoDoEvento(row: EventRow): PedidoGravavel | null {
  const corpo = corpoDoPedido(row.payload ?? {});
  const brutoId = texto(corpo.id) ?? texto(corpo.pedido_id) ?? texto(corpo.numero);
  if (!brutoId) return null;

  const emitidoEm = dataIso(row.created_at) ?? new Date().toISOString();
  const moeda = texto(corpo.moeda)?.toUpperCase();

  return {
    externalId: idExternoDoPedido(brutoId),
    customerExternalId: clienteExterno(corpo),
    customerPhone: telefonesDoCliente(corpo)[0] ?? null,
    status: statusDoPedido(corpo),
    totalCents: centavos(corpo.valor_total ?? corpo.total_price ?? corpo.total),
    currency: moeda && moeda.length === 3 ? moeda : "BRL",
    paymentMethod: formaDePagamento(corpo),
    fulfillmentStatus: situacaoDeEntrega(corpo),
    orderedAt: dataIso(corpo.data_criacao ?? corpo.created_at) ?? emitidoEm,
    updatedAtRemote: dataIso(corpo.data_modificacao ?? corpo.updated_at),
    // A plataforma vai no payload (doutrina da #2442); o dado pessoal, nas
    // chaves que a cascata da LGPD remove.
    payload: {
      ...payloadNoContratoDaCascata(corpo),
      platform: "loja_integrada",
    } as unknown as Json,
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

export async function processLojaIntegradaOrderCreated(row: EventRow): Promise<HandlerResult> {
  const consumer_key = LOJA_INTEGRADA_ORDER_CONSUMER_KEY;
  if (!(EVENTOS_DO_PEDIDO as readonly string[]).includes(row.event_type)) {
    return { consumer_key, status: "skipped", detail: "evento_nao_consumido" };
  }

  const admin = createAdminClient();

  // O evento só aponta para a linha do aviso; o corpo mora lá, numa tabela com
  // retenção. Evento sem o ponteiro é do formato antigo e traz o corpo no
  // próprio payload.
  // ponytail: o ramo antigo existe para os eventos pendentes na hora da
  // atualização; some quando nenhuma instalação puder ter um.
  const idDoAviso = texto(row.payload?.webhook_event_log_id);
  let corpo = row.payload ?? {};
  if (idDoAviso) {
    const { data: aviso, error: erroAviso } = await admin
      .from("webhook_events_log")
      .select("payload_parsed")
      .eq("id", idDoAviso)
      .eq("organization_id", row.organization_id)
      .maybeSingle();
    if (erroAviso) return { consumer_key, status: "error", detail: erroAviso.message };
    const guardado = objeto(aviso?.payload_parsed);
    // Corpo esvaziado pela retenção (ou aviso de outra organização): não há o
    // que gravar, e reentregar não traz o corpo de volta. Erro PERMANENTE e
    // não `skipped`: o dreno marca o evento `dead` na hora e abre `event_dead`
    // na Central — um pedido que não entrou não pode sumir calado.
    if (!guardado) {
      return { consumer_key, status: "error", permanent: true, detail: "aviso_sem_corpo" };
    }
    corpo = guardado;
  }

  const pedido = pedidoDoEvento({ ...row, payload: corpo });
  if (!pedido) {
    // Lacuna declarada: sem `id` não há chave natural. Melhor não ter pedido
    // do que ter dois.
    return { consumer_key, status: "skipped", detail: "pedido_sem_id_externo" };
  }

  // Read the existing row to preserve the contact, status, and newest known
  // remote snapshot. The write remains an upsert by the natural key.
  const { data: existente, error: erroLeitura } = await admin
    .from("orders")
    .select("id, contact_id, status, is_anonymized, updated_at_remote, payload")
    .eq("organization_id", row.organization_id)
    .eq("external_provider", PROVEDOR_GENERICO)
    .eq("external_id", pedido.externalId)
    .maybeSingle();

  if (erroLeitura) {
    // Falha de banco é ERRO do handler, não log: o evento volta na reentrega.
    return { consumer_key, status: "error", detail: erroLeitura.message };
  }

  const anterior = (existente ?? null) as {
    contact_id: string | null;
    status: string;
    is_anonymized?: boolean | null;
    updated_at_remote: string | null;
    payload: Json;
  } | null;

  // Older versions used the event's arrival time for invalid remote timestamps.
  // A malformed timestamp in the saved payload cannot establish remote order.
  const payloadAnterior = objeto(anterior?.payload);
  const dataAnterior = texto(payloadAnterior?.data_modificacao ?? payloadAnterior?.updated_at);
  const ultimaModificacao = dataAnterior && !dataIso(dataAnterior) ? null : anterior?.updated_at_remote;
  if (ultimaModificacao && pedido.updatedAtRemote && Date.parse(pedido.updatedAtRemote) < Date.parse(ultimaModificacao)) {
    return { consumer_key, status: "skipped", detail: "pedido_desatualizado" };
  }

  // A cascata da LGPD apaga a linha por `contact_id` (lib/lgpd/redact-cascade
  // → fn_lgpd_cascade_redact_contact). Pedido novo precisa NASCER ligado ao
  // contato, senão a anonimização nunca o alcança.
  const linhaJaAnonimizada = anterior?.is_anonymized === true;
  let contatoId = anterior?.contact_id ?? null;
  let contatoAnonimizado = false;
  if (!linhaJaAnonimizada && pedido.customerPhone) {
    const contato = await encontrarContatoPorTelefoneComAnonimizacao(
      admin,
      row.organization_id,
      pedido.customerPhone,
    );
    if (contato) {
      if (contato.is_anonymized === true) contatoAnonimizado = true;
      else if (!contatoId) contatoId = contato.id;
    }
  }

  // Reentrega DEPOIS da anonimização não pode ressuscitar dado pessoal: sem
  // contato, sem id externo de cliente e sem o corpo cru. Se a linha já está
  // anonimizada, o `payload` nem entra no upsert — o que a cascata gravou fica.
  const semDadosPessoaisDoTitular = linhaJaAnonimizada || contatoAnonimizado;
  const linha: TablesInsert<"orders"> = {
    organization_id: row.organization_id,
    external_id: pedido.externalId,
    external_provider: PROVEDOR_GENERICO,
    customer_external_id: semDadosPessoaisDoTitular ? null : pedido.customerExternalId,
    contact_id: semDadosPessoaisDoTitular ? null : contatoId,
    status: statusSemVoltar(anterior?.status ?? null, pedido.status),
    total_cents: pedido.totalCents,
    currency: pedido.currency,
    payment_method: pedido.paymentMethod,
    fulfillment_status: pedido.fulfillmentStatus,
    ordered_at: pedido.orderedAt,
    updated_at_remote: pedido.updatedAtRemote ?? ultimaModificacao ?? null,
    updated_at: new Date().toISOString(),
  };
  if (!linhaJaAnonimizada) {
    // `orders.payload` é NOT NULL; corpo nulo vira objeto vazio.
    linha.payload =
      (semDadosPessoaisDoTitular ? semDadosPessoais(pedido.payload) : pedido.payload) ?? {};
  }

  const { error } = await admin.from("orders").upsert(linha, {
    onConflict: CHAVE_NATURAL,
  });

  if (error) {
    return { consumer_key, status: "error", detail: error.message };
  }

  return {
    consumer_key,
    status: "ok",
    detail: anterior ? "pedido_atualizado" : "pedido_gravado",
  };
}
