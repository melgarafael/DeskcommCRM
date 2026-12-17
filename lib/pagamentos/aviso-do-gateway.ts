/**
 * O AVISO DE PAGAMENTO DO GATEWAY DA ORGANIZAÇÃO (issue #4058, fatia 2).
 *
 * O aviso que chega em `/api/v1/webhooks/pagamento/[provedor]` é de terceiro e
 * NÃO é prova de pagamento: primeiro a assinatura/segredo da conta da empresa é
 * conferida, depois a cobrança é relida no gateway (`consultarCobrancaNoGateway`)
 * antes de o serviço marcar paga. Aqui mora só a leitura e a prova de origem —
 * sem banco, sem efeito.
 *
 * Asaas: o segredo configurado vira o header `asaas-access-token`; o corpo é
 * JSON e o pagamento vem em `payment.id`.
 * Stripe: `stripe-signature` com `t=` e `v1=` (HMAC-SHA256 de `${t}.${corpo}`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import type { ProvedorDePagamento } from "./vocabulario";

export interface AvisoDoGateway {
  provedor: ProvedorDePagamento;
  /** Id da cobrança no provedor — é por ele que a linha em `cobrancas_avulsas` é achada. */
  provedorCobrancaId: string;
  tipoEvento: string;
  eventoId: string | null;
}

function objeto(valor: unknown): Record<string, unknown> | null {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.length > 0 && valor.length <= 256 ? valor : null;
}

function json(corpoCru: string): Record<string, unknown> | null {
  try {
    return objeto(JSON.parse(corpoCru));
  } catch {
    return null;
  }
}

/** Lê o mínimo para ACHAR a cobrança. Não é prova de nada até a assinatura ser conferida. */
export function identificarAviso(
  provedor: ProvedorDePagamento,
  corpoCru: string,
): { ok: true; aviso: AvisoDoGateway } | { ok: false } {
  const corpo = json(corpoCru);
  if (!corpo) return { ok: false };

  if (provedor === "asaas") {
    const pagamento = objeto(corpo.payment);
    const provedorCobrancaId = texto(pagamento?.id);
    const tipoEvento = texto(corpo.event);
    if (!provedorCobrancaId || !tipoEvento) return { ok: false };
    return {
      ok: true,
      aviso: {
        provedor,
        provedorCobrancaId,
        tipoEvento,
        eventoId: texto(corpo.id),
      },
    };
  }

  const dados = objeto(corpo.data);
  const objetoDoEvento = objeto(dados?.object);
  const provedorCobrancaId = texto(objetoDoEvento?.id);
  const tipoEvento = texto(corpo.type);
  if (!provedorCobrancaId || !tipoEvento) return { ok: false };
  return {
    ok: true,
    aviso: {
      provedor,
      provedorCobrancaId,
      tipoEvento,
      eventoId: texto(corpo.id),
    },
  };
}

function iguais(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function asaasAssinaturaValida(cabecalhos: Headers, segredo: string): boolean {
  const recebido = cabecalhos.get("asaas-access-token");
  return recebido !== null && iguais(recebido, segredo);
}

function stripeAssinaturaValida(
  cabecalhos: Headers,
  segredo: string,
  corpoCru: string,
  agora: () => number,
): boolean {
  const cabecalho = cabecalhos.get("stripe-signature");
  if (!cabecalho) return false;
  let timestamp: number | null = null;
  const assinaturas: string[] = [];
  for (const parte of cabecalho.split(",")) {
    const [chave, valor] = parte.trim().split("=", 2);
    if (chave === "t" && valor && /^\d+$/.test(valor)) timestamp = Number(valor);
    if (chave === "v1" && valor) assinaturas.push(valor);
  }
  if (timestamp === null || assinaturas.length === 0) return false;
  // 5 minutos: o suficiente para reentrega, curto o bastante para aviso antigo não valer.
  if (Math.abs(Math.floor(agora() / 1000) - timestamp) > 300) return false;
  const esperado = createHmac("sha256", segredo)
    .update(`${timestamp}.${corpoCru}`, "utf8")
    .digest("hex");
  return assinaturas.some((assinatura) => iguais(assinatura, esperado));
}

/** A prova de origem do aviso, com o segredo da CONTA DA PRÓPRIA ORGANIZAÇÃO. */
export function assinaturaDoAvisoValida(
  provedor: ProvedorDePagamento,
  corpoCru: string,
  cabecalhos: Headers,
  segredo: string | null,
  agora: () => number = Date.now,
): boolean {
  if (!segredo) return false;
  if (provedor === "asaas") return asaasAssinaturaValida(cabecalhos, segredo);
  return stripeAssinaturaValida(cabecalhos, segredo, corpoCru, agora);
}

/** O evento do provedor pode ter mudado o pagamento? O gateway ainda relê; isto evita chamada inútil. */
export function eventoPodeConfirmar(provedor: ProvedorDePagamento, tipoEvento: string): boolean {
  if (provedor === "asaas") {
    return (
      tipoEvento === "PAYMENT_RECEIVED" ||
      tipoEvento === "PAYMENT_CONFIRMED" ||
      tipoEvento === "PAYMENT_RECEIVED_IN_CASH"
    );
  }
  return tipoEvento === "checkout.session.completed" || tipoEvento === "checkout.session.async_payment_succeeded";
}
