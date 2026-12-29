/**
 * A entrega que chega PELO SERVIÇO DE CONEXÃO (easyCoexistence) — módulo PURO.
 *
 * O número conectado por ele é o canal oficial de sempre: o token é da Meta e o
 * envio sai direto para a Graph API. O que muda é a ENTRADA. A Meta assina o
 * webhook com o App Secret do app que conectou o número, e o app é o do serviço:
 * esta instalação não tem esse segredo, e nem pode ter. Por isso o serviço recebe
 * da Meta e repassa para cá com uma assinatura PRÓPRIA, de um segredo que é só
 * deste número:
 *
 *     X-EC-Signature: t=<unix>,v1=<hex de HMAC-SHA256(segredo, "<t>.<corpo cru>")>
 *
 * O corpo é um embrulho em volta do que a Meta mandou:
 *
 *     { id, event: <field>, received_at, connection: { waba_id, … }, value }
 *
 * `value` é o `value` da Meta, sem mudança. `envelopeDaMeta` devolve o formato
 * original, e daí em diante a rota, o arquivo e a retomada (`webhook-replay`) não
 * sabem por onde a mensagem entrou.
 *
 * O corpo tem de chegar CRU: o HMAC é sobre os bytes originais.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const HEADER_DA_ASSINATURA = "x-ec-signature";
export const PREFIXO_DO_SEGREDO = "whsec_";

/**
 * Entrega assinada há mais que isto é recusada: sem o limite, quem capturasse uma
 * entrega poderia repeti-la para sempre. O serviço assina de novo a cada tentativa,
 * então a reentrega de horas depois chega com `t` novo e não esbarra aqui.
 */
export const TOLERANCIA_DO_RELOGIO_S = 5 * 60;

export type VeredictoDaAssinatura =
  | { ok: true }
  | { ok: false; motivo: "sem_segredo" | "malformada" | "fora_do_prazo" | "nao_confere" };

export function verificarAssinaturaDoServico(input: {
  rawBody: string;
  header: string | null;
  segredo: string | null;
  agoraMs?: number;
}): VeredictoDaAssinatura {
  const { rawBody, header, segredo } = input;
  if (!segredo?.startsWith(PREFIXO_DO_SEGREDO)) return { ok: false, motivo: "sem_segredo" };

  const partes = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header?.trim() ?? "");
  const t = partes?.[1];
  const recebida = partes?.[2];
  if (!t || !recebida) return { ok: false, motivo: "malformada" };

  const esperada = createHmac("sha256", segredo).update(`${t}.${rawBody}`, "utf8").digest();
  // A regex já garantiu 64 dígitos hex: os dois lados têm 32 bytes, e
  // `timingSafeEqual` não tem como lançar por tamanho.
  if (!timingSafeEqual(Buffer.from(recebida, "hex"), esperada)) return { ok: false, motivo: "nao_confere" };

  // DEPOIS do HMAC: só quem tem o segredo descobre que o problema era o relógio,
  // e o log de "fora do prazo" passa a significar relógio errado, não ruído.
  const agora = Math.floor((input.agoraMs ?? Date.now()) / 1000);
  if (Math.abs(agora - Number(t)) > TOLERANCIA_DO_RELOGIO_S) return { ok: false, motivo: "fora_do_prazo" };
  return { ok: true };
}

/**
 * O corpo no formato da Meta, ou `null` se não for um objeto JSON.
 *
 * Não valida o miolo de propósito: quem decide se um envelope segue o contrato é
 * `lerEnvelopeMeta`, que já arquiva e avisa quando não segue. Um `event` torto vira
 * um `field` torto, e a recusa sai de lá com o motivo.
 *
 * O `id` da conta é o que veio NO CORPO, e não o da sessão: a rota ignora evento de
 * outra WABA, e preencher com o da sessão desligaria essa conferência.
 *
 * `id` e `received_at` do embrulho ficam de fora: o arquivo deduplica a reentrega
 * pelo conteúdo, e o que é do transporte não faz parte dele.
 */
export function envelopeDaMeta(rawBody: string): string | null {
  let corpo: unknown;
  try {
    corpo = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return null;
  const { event, value, connection } = corpo as {
    event?: unknown;
    value?: unknown;
    connection?: { waba_id?: unknown } | null;
  };
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: connection?.waba_id ?? null, changes: [{ field: event ?? null, value: value ?? null }] }],
  });
}
