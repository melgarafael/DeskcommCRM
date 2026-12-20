/**
 * Configuração e vocabulário de eventos do conector nativo da Yampi.
 *
 * Ao contrário da Nuvemshop (que exige OAuth global de parceiro e busca o
 * pedido na API após o webhook), na Yampi cada loja configura a URL do webhook
 * com token por tenant e recebe o recurso completo assinado com
 * `X-Yampi-Hmac-SHA256` (HMAC-SHA256 em Base64).
 */

export const YAMPI_PROVIDER = "yampi" as const;

export const YAMPI_SUPPORTED_EVENTS = [
  "order.created",
  "order.paid",
  "order.status.updated",
  "transaction.payment.refused",
  "cart.abandoned",
  "cart.reminder",
] as const;

export type YampiWebhookEvent = (typeof YAMPI_SUPPORTED_EVENTS)[number];

const SUPPORTED_SET = new Set<string>(YAMPI_SUPPORTED_EVENTS);

export function isSupportedYampiEvent(event: string): event is YampiWebhookEvent {
  return SUPPORTED_SET.has(event);
}

/**
 * Converte o nome do evento da Yampi para o formato `event_log`
 * (`^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$`).
 * Ex.: "transaction.payment.refused" -> "yampi.transaction_payment_refused".
 */
export function yampiEventToLogType(event: YampiWebhookEvent): string {
  if (event === "cart.reminder") {
    return "yampi.cart_abandoned";
  }
  return `yampi.${event.replace(/\./g, "_")}`;
}
