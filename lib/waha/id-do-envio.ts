import { createHash } from "node:crypto";

/**
 * O id que a mensagem terá no WhatsApp, decidido ANTES do envio.
 *
 * O WAHA aceita um id pré-gerado no `sendText` e no `sendContactVcard` (campo
 * `id`, "Pre-generated message id" na especificação 2026.11.1). Derivá-lo de
 * `messages.id` — a linha que já está gravada quando o pedido sai — dá à
 * operação uma identidade que sobrevive à resposta perdida e à queda do
 * processo, sem coluna nem escrita a mais: o eco do webhook e a consulta ao
 * canal são conferidos contra o id EXATO, nunca contra "texto parecido".
 *
 * O formato é o que o próprio canal gera: `3EB0` e 18 hexadecimais.
 */
export function idDoEnvioNoWhatsapp(messageId: string): string {
  return `3EB0${createHash("sha256").update(messageId).digest("hex").slice(0, 18).toUpperCase()}`;
}

/** Só um id desta forma pode ser nosso — evita a consulta para o que veio do celular. */
export function podeSerIdDoNossoEnvio(id: string): boolean {
  return /^3EB0[0-9A-F]{18}$/.test(id);
}
