/**
 * Autenticação da entrega do webhook da hotelaria: ASSINATURA ou SEGREDO.
 *
 * Dois jeitos, porque os PMS não falam a mesma língua:
 * - quem sabe assinar manda `X-Deskcomm-Signature` = HMAC SHA-256 hex do corpo
 *   cru com o segredo da propriedade (o mesmo esquema do webhook de captação,
 *   `verifyInboundSignature`);
 * - quem só sabe pôr um cabeçalho fixo (Cloudbeds, Zapier, Make) manda o
 *   próprio segredo em `X-Deskcomm-Segredo`.
 *
 * A comparação do segredo é em tempo constante sobre o SHA-256 dos dois lados:
 * os resumos têm o mesmo comprimento sempre, então um segredo de tamanho errado
 * não lança nem responde mais rápido. Segredo vazio nunca autentica.
 *
 * Plano: T4 de docs/superpowers/plans/2026-12-03-hotelaria.md.
 */
import { createHash, timingSafeEqual } from "node:crypto";

import { HEADER_SEGREDO_DA_HOTELARIA } from "@/lib/hotelaria/cabecalho";
import { HEADER_ASSINATURA_DE_ENTRADA } from "@/lib/webhooks/assinatura";
import { verifyInboundSignature } from "@/lib/webhooks/inbound";

export { HEADER_SEGREDO_DA_HOTELARIA };

function resumo(texto: string): Buffer {
  return createHash("sha256").update(texto, "utf8").digest();
}

export function autenticarEntrega(corpoCru: string, cabecalhos: Headers, segredo: string): boolean {
  if (!segredo) return false;
  if (verifyInboundSignature(corpoCru, cabecalhos.get(HEADER_ASSINATURA_DE_ENTRADA), segredo)) return true;
  const enviado = cabecalhos.get(HEADER_SEGREDO_DA_HOTELARIA);
  if (!enviado) return false;
  return timingSafeEqual(resumo(enviado), resumo(segredo));
}
