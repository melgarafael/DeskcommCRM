/**
 * Venda reportada à Meta PELO CANAL intermediado.
 *
 *   POST /v2/tracking/conversions   (na v1: POST /v1/whatsapp/conversions)
 *
 * Na v2 o corpo é `{ accountId, events: [ … ] }` — um evento por chamada aqui —,
 * e a resposta é a mesma da v1. Até 100 eventos ela responde 200 com o
 * resultado; envio de WhatsApp nunca passa disso, então o 202 com tarefa
 * (`conversions_send`) não aparece neste caminho.
 *
 * O provedor liga um conjunto de dados da Meta ao número (tela "Conversions"
 * dele) e repassa o evento com o vínculo do clique que ELE guardou ao receber
 * a conversa. Do lado do CRM não há token nem dataset: basta a chave da conta.
 *
 * ─── O 200 que não é sucesso ────────────────────────────────────────────────
 *
 * A resposta é `{ eventsReceived, eventsFailed, failures[], traceId }`, e ela
 * vem 200 mesmo quando a Meta recusou o evento. Ler só o status HTTP gravaria
 * "enviada" para uma venda que nunca chegou — exatamente o silêncio que a tela
 * de conversões existe para impedir. Por isso `eventsFailed > 0` é recusa.
 *
 * ─── Unidades, não centavos ─────────────────────────────────────────────────
 *
 * `value` é número na unidade da moeda. O CRM guarda `value_cents` = valor×100
 * em TODA moeda, então a conversão é a mesma divisão do transporte direto da
 * Meta (`lib/plataformas-de-anuncio/meta/conversions.ts`).
 */
import type { ChannelConversionInput, ChannelConversionResult } from "../types";

import { chamarV2, detalheDoErro } from "./api-v2";
import { resolveZernioCreds } from "./credentials";
import { createAdminClient } from "@/lib/supabase/admin";

/** Espera do transitório quando o provedor não diz quanto. */
const ESPERA_PADRAO_MS = 5 * 60 * 1000;

interface RespostaDeConversao {
  eventsReceived?: number;
  eventsFailed?: number;
  failures?: unknown[];
  /** Recusados SÓ POR ORA (limite, fora do ar): o provedor reenvia sozinho — não reenviar. */
  eventsQueued?: number;
  /** Nada foi aceito porque a plataforma estava ocupada: o pedido inteiro pode ir de novo. */
  retryable?: boolean;
  traceId?: string;
}

/** Texto curto e sem dado pessoal: vai para o livro-razão e para a tela. */
function resumo(texto: string): string {
  return texto.replace(/\s+/g, " ").trim().slice(0, 200);
}

function motivoDaFalha(falhas: unknown[] | undefined): string {
  const primeira = falhas?.[0];
  if (primeira && typeof primeira === "object") {
    const f = primeira as Record<string, unknown>;
    const msg = f.message ?? f.error ?? f.reason;
    if (typeof msg === "string" && msg) return msg;
  }
  return "evento recusado pela plataforma";
}

function esperaDe(retryAfter: string | null): number {
  const s = Number(retryAfter);
  return Number.isFinite(s) && s > 0 ? s * 1000 : ESPERA_PADRAO_MS;
}

export async function zernioReportConversion(
  input: ChannelConversionInput,
): Promise<ChannelConversionResult> {
  let creds;
  try {
    creds = await resolveZernioCreds(createAdminClient(), {
      organizationId: input.organizationId,
      accountId: input.sessionRef,
    });
  } catch (err) {
    // Consulta ao banco que falhou é instabilidade, não configuração errada.
    return { outcome: "retry", detail: resumo(`credencial ilegível: ${String(err)}`) };
  }
  if (!creds) return { outcome: "rejected", detail: "zernio_not_configured" };

  const evento: Record<string, unknown> = {
    eventName: input.event,
    eventId: input.eventId,
    eventTime: Math.floor(input.occurredAt.getTime() / 1000),
  };
  // Sem valor (evento de etapa), sem `value`/`currency` — zero seria mentira.
  if (input.valueCents !== null) {
    evento.value = input.valueCents / 100;
    evento.currency = input.currency;
  }
  if (input.providerConversationId) evento.conversationId = input.providerConversationId;
  if (input.phone) evento.phoneE164 = input.phone;

  let r;
  try {
    r = await chamarV2<RespostaDeConversao>(creds, "POST", "/tracking/conversions", {
      corpo: { accountId: creds.accountId, events: [evento] },
    });
  } catch (err) {
    return { outcome: "retry", detail: resumo(`rede: ${err instanceof Error ? err.message : String(err)}`) };
  }

  if (r.status === 429 || r.status >= 500) {
    return { outcome: "retry", detail: `zernio_${r.status}`, retryInMs: esperaDe(r.cabecalho("retry-after")) };
  }
  if (!r.ok) {
    return { outcome: "rejected", detail: resumo(`zernio_${r.status} ${detalheDoErro(r.erro, r.statusText)}`) };
  }

  const json = r.json;
  const rastro = json?.traceId ? ` (trace ${json.traceId})` : "";
  if (json?.retryable === true) {
    return { outcome: "retry", detail: resumo(`plataforma ocupada${rastro}`), retryInMs: ESPERA_PADRAO_MS };
  }
  // Na fila DO PROVEDOR é entregue: ele reenvia, e reenviar daqui contaria dobrado
  // se o `eventId` não deduplicasse — e não há por que testar isso.
  if ((json?.eventsFailed ?? 0) === 0 && (json?.eventsQueued ?? 0) > 0) {
    return { outcome: "ok", detail: `na fila do provedor${rastro}` };
  }
  if ((json?.eventsFailed ?? 0) > 0 || (json?.eventsReceived ?? 0) < 1) {
    return { outcome: "rejected", detail: resumo(`${motivoDaFalha(json?.failures)}${rastro}`) };
  }
  return { outcome: "ok", detail: `via canal${rastro}` };
}
