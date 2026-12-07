import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifica a assinatura `X-Yampi-Hmac-SHA256` enviada pela Yampi.
 *
 * A Yampi calcula `base64(hmac_sha256(rawBody, webhookSecret))` sobre o corpo
 * bruto da requisição HTTP (sem re-serializar o JSON). Falha fechado quando
 * assinatura ou segredo estão ausentes.
 */
export function verifyYampiHmac(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !secret) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed) return false;

  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();

  let received: Buffer;
  try {
    received = Buffer.from(trimmed, "base64");
  } catch {
    return false;
  }

  if (received.length !== expected.length) return false;
  return timingSafeEqual(received, expected);
}
