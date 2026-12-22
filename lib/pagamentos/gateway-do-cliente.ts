/**
 * A COBRANÇA NO GATEWAY DA PRÓPRIA ORGANIZAÇÃO (issue #4058, fatia 2).
 *
 * O resolvedor `gatewayDaOrganizacao` entrega provedor, modo e chave já
 * decifrados; aqui é a única parte que conversa com o provedor. Duas operações:
 *
 *  - `criarCobrancaNoGateway`: emite uma cobrança (Pix/link) na conta da
 *    organização e devolve o id no provedor + o endereço para a conversa;
 *  - `consultarCobrancaNoGateway`: relê a cobrança ANTES de marcar paga (decisão
 *    do mantenedor no #4093: o aviso não basta, conferir no gateway vem antes
 *    do compare-and-set).
 *
 * Nada aqui encosta em banco, loga chave, nem aceita perder o prazo. O `fetch`
 * é injetável para o teste unitário não sair para a internet.
 */
import { env } from "@/lib/env";

import type { GatewayEfetivo } from "./gateway-da-organizacao";

export interface PagadorDaCobranca {
  nome: string | null;
  email: string | null;
  telefone: string | null;
  contatoId: string | null;
}

export interface PedidoDeCobrancaNoGateway {
  /** Id da linha em `cobrancas_avulsas`; vai como referência externa. */
  referencia: string;
  descricao: string;
  valorCents: number;
  /** `AAAA-MM-DD` ou nulo. */
  vencimento: string | null;
  pagador: PagadorDaCobranca;
  urlDeRetorno: string | null;
}

export type ResultadoDaCriacaoNoGateway =
  | { ok: true; provedorCobrancaId: string; linkUrl: string }
  | { ok: false; motivo: "gateway_recusou" | "gateway_fora" | "resposta_invalida" };

export interface ConsultaNoGateway {
  provedorCobrancaId: string;
  status: "paga" | "pendente" | "cancelada";
  valorPagoCents: number | null;
  comprovanteUrl: string | null;
}

export type ResultadoDaConsultaNoGateway =
  | { ok: true; consulta: ConsultaNoGateway }
  | { ok: false; motivo: "gateway_recusou" | "gateway_fora" | "resposta_invalida" };

export interface OpcoesDoGateway {
  fetch?: typeof fetch;
  agora?: () => Date;
}

const BASES_DO_ASAAS = {
  producao: "https://api.asaas.com/v3",
  teste: "https://api-sandbox.asaas.com/v3",
} as const;

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const USER_AGENT = "pagamento-na-conversa/1.0";

function urlDeRetornoDoCheckout(pedido: PedidoDeCobrancaNoGateway): string | null {
  if (pedido.urlDeRetorno) return pedido.urlDeRetorno;
  const base = (env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");
  return base ? `${base}/app` : null;
}

function objeto(valor: unknown): Record<string, unknown> | null {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.length > 0 ? valor : null;
}

function numero(valor: unknown): number | null {
  if (typeof valor === "number" && Number.isFinite(valor)) return valor;
  if (typeof valor === "string" && valor.trim() !== "") {
    const n = Number(valor);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

async function lerJson(resposta: Response): Promise<Record<string, unknown> | null> {
  try {
    return objeto(await resposta.json());
  } catch {
    return null;
  }
}

function urlHttp(valor: unknown): string | null {
  const t = texto(valor);
  if (!t) return null;
  return /^https?:\/\//i.test(t) && t.length <= 2048 ? t : null;
}

function dataDoVencimento(vencimento: string | null, agora: Date): string {
  if (vencimento && /^\d{4}-\d{2}-\d{2}$/.test(vencimento)) return vencimento;
  const d = new Date(agora.getTime() + 3 * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

async function criarNoAsaas(
  gateway: GatewayEfetivo,
  pedido: PedidoDeCobrancaNoGateway,
  buscar: typeof fetch,
  agora: Date,
): Promise<ResultadoDaCriacaoNoGateway> {
  const base = BASES_DO_ASAAS[gateway.modo];
  const cabecalhos = {
    access_token: gateway.apiKey,
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": USER_AGENT,
  };

  let resposta: Response;
  try {
    resposta = await buscar(`${base}/customers`, {
      method: "POST",
      headers: cabecalhos,
      body: JSON.stringify({
        name: pedido.pagador.nome ?? "Cliente",
        email: pedido.pagador.email ?? undefined,
        mobilePhone: pedido.pagador.telefone ?? undefined,
        externalReference: pedido.pagador.contatoId ?? pedido.referencia,
      }),
    });
  } catch {
    return { ok: false, motivo: "gateway_fora" };
  }
  if (!resposta.ok) return { ok: false, motivo: "gateway_recusou" };
  const cliente = await lerJson(resposta);
  const clienteId = texto(cliente?.id);
  if (!clienteId) return { ok: false, motivo: "resposta_invalida" };

  try {
    resposta = await buscar(`${base}/payments`, {
      method: "POST",
      headers: cabecalhos,
      body: JSON.stringify({
        customer: clienteId,
        billingType: "PIX",
        value: pedido.valorCents / 100,
        dueDate: dataDoVencimento(pedido.vencimento, agora),
        description: pedido.descricao,
        externalReference: pedido.referencia,
      }),
    });
  } catch {
    return { ok: false, motivo: "gateway_fora" };
  }
  if (!resposta.ok) return { ok: false, motivo: "gateway_recusou" };
  const cobranca = await lerJson(resposta);
  const provedorCobrancaId = texto(cobranca?.id);
  const linkUrl = urlHttp(cobranca?.invoiceUrl) ?? urlHttp(cobranca?.bankSlipUrl);
  if (!provedorCobrancaId || !linkUrl) return { ok: false, motivo: "resposta_invalida" };
  return { ok: true, provedorCobrancaId, linkUrl };
}

async function criarNoStripe(
  gateway: GatewayEfetivo,
  pedido: PedidoDeCobrancaNoGateway,
  buscar: typeof fetch,
): Promise<ResultadoDaCriacaoNoGateway> {
  const retorno = urlDeRetornoDoCheckout(pedido);
  if (!retorno) return { ok: false, motivo: "resposta_invalida" };
  const corpo = new URLSearchParams();
  corpo.set("mode", "payment");
  corpo.set("success_url", retorno);
  corpo.set("cancel_url", retorno);
  corpo.set("client_reference_id", pedido.referencia);
  corpo.set("line_items[0][quantity]", "1");
  corpo.set("line_items[0][price_data][currency]", "brl");
  corpo.set("line_items[0][price_data][unit_amount]", String(pedido.valorCents));
  corpo.set("line_items[0][price_data][product_data][name]", pedido.descricao);
  corpo.set("metadata[cobranca_id]", pedido.referencia);

  let resposta: Response;
  try {
    resposta = await buscar(`${STRIPE_API_BASE}/checkout/sessions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${gateway.apiKey}`,
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": USER_AGENT,
      },
      body: corpo.toString(),
    });
  } catch {
    return { ok: false, motivo: "gateway_fora" };
  }
  if (!resposta.ok) return { ok: false, motivo: "gateway_recusou" };
  const sessao = await lerJson(resposta);
  const provedorCobrancaId = texto(sessao?.id);
  const linkUrl = urlHttp(sessao?.url);
  if (!provedorCobrancaId || !linkUrl) return { ok: false, motivo: "resposta_invalida" };
  return { ok: true, provedorCobrancaId, linkUrl };
}

export async function criarCobrancaNoGateway(
  gateway: GatewayEfetivo,
  pedido: PedidoDeCobrancaNoGateway,
  opcoes: OpcoesDoGateway = {},
): Promise<ResultadoDaCriacaoNoGateway> {
  const buscar = opcoes.fetch ?? fetch;
  const agora = opcoes.agora?.() ?? new Date();
  if (gateway.provider === "asaas") return criarNoAsaas(gateway, pedido, buscar, agora);
  return criarNoStripe(gateway, pedido, buscar);
}

const STATUS_PAGO_DO_ASAAS = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"]);
const STATUS_CANCELADO_DO_ASAAS = new Set(["REFUNDED", "CHARGEBACK_REQUESTED", "CHARGEBACK_DISPUTE"]);

async function consultarNoAsaas(
  gateway: GatewayEfetivo,
  provedorCobrancaId: string,
  buscar: typeof fetch,
): Promise<ResultadoDaConsultaNoGateway> {
  const base = BASES_DO_ASAAS[gateway.modo];
  let resposta: Response;
  try {
    resposta = await buscar(`${base}/payments/${encodeURIComponent(provedorCobrancaId)}`, {
      headers: {
        access_token: gateway.apiKey,
        accept: "application/json",
        "user-agent": USER_AGENT,
      },
    });
  } catch {
    return { ok: false, motivo: "gateway_fora" };
  }
  if (!resposta.ok) return { ok: false, motivo: "gateway_recusou" };
  const pagamento = await lerJson(resposta);
  const statusBruto = texto(pagamento?.status) ?? "";
  if (!statusBruto) return { ok: false, motivo: "resposta_invalida" };
  const valor = numero(pagamento?.value);
  const pago = STATUS_PAGO_DO_ASAAS.has(statusBruto);
  return {
    ok: true,
    consulta: {
      provedorCobrancaId,
      status: pago
        ? "paga"
        : STATUS_CANCELADO_DO_ASAAS.has(statusBruto)
          ? "cancelada"
          : "pendente",
      valorPagoCents: pago && valor !== null ? Math.round(valor * 100) : null,
      comprovanteUrl:
        urlHttp(pagamento?.transactionReceiptUrl) ?? urlHttp(pagamento?.invoiceUrl) ?? null,
    },
  };
}

async function consultarNoStripe(
  gateway: GatewayEfetivo,
  provedorCobrancaId: string,
  buscar: typeof fetch,
): Promise<ResultadoDaConsultaNoGateway> {
  let resposta: Response;
  try {
    resposta = await buscar(
      `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(provedorCobrancaId)}?expand[]=payment_intent.latest_charge`,
      {
        headers: {
          authorization: `Bearer ${gateway.apiKey}`,
          accept: "application/json",
          "user-agent": USER_AGENT,
        },
      },
    );
  } catch {
    return { ok: false, motivo: "gateway_fora" };
  }
  if (!resposta.ok) return { ok: false, motivo: "gateway_recusou" };
  const sessao = await lerJson(resposta);
  const statusDoPagamento = texto(sessao?.payment_status);
  if (!statusDoPagamento) return { ok: false, motivo: "resposta_invalida" };
  const pagamento = objeto(sessao?.payment_intent);
  const cobranca = objeto(pagamento?.latest_charge);
  const pago = statusDoPagamento === "paid";
  const total = numero(sessao?.amount_total);
  return {
    ok: true,
    consulta: {
      provedorCobrancaId,
      status: pago ? "paga" : statusDoPagamento === "unpaid" ? "pendente" : "cancelada",
      valorPagoCents: pago && total !== null ? Math.round(total) : null,
      comprovanteUrl: urlHttp(cobranca?.receipt_url) ?? urlHttp(sessao?.url) ?? null,
    },
  };
}

export async function consultarCobrancaNoGateway(
  gateway: GatewayEfetivo,
  provedorCobrancaId: string,
  opcoes: OpcoesDoGateway = {},
): Promise<ResultadoDaConsultaNoGateway> {
  const buscar = opcoes.fetch ?? fetch;
  if (gateway.provider === "asaas") return consultarNoAsaas(gateway, provedorCobrancaId, buscar);
  return consultarNoStripe(gateway, provedorCobrancaId, buscar);
}
