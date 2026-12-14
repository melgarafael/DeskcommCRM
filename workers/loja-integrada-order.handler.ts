/**
 * Adapter do consumidor de pedido da Loja Integrada para o dispatcher do
 * `event_log`. Separado do worker para o teste importar
 * `processLojaIntegradaOrderCreated` sem puxar o registry inteiro.
 *
 * `naOrgParada: "roda"` — é escrita interna no próprio banco (uma linha em
 * `orders`), sem rede de terceiro nem contato com o cliente. Uma organização
 * parada continua recebendo pedido da loja, e o pedido precisa existir quando
 * ela voltar.
 */
import type { EventHandler } from "@/lib/event-log/dispatcher";
import {
  EVENTOS_DO_PEDIDO,
  LOJA_INTEGRADA_ORDER_CONSUMER_KEY,
  processLojaIntegradaOrderCreated,
} from "@/workers/loja-integrada-order-worker";

export const lojaIntegradaOrderHandler: EventHandler = {
  key: LOJA_INTEGRADA_ORDER_CONSUMER_KEY,
  naOrgParada: "roda",
  events: [...EVENTOS_DO_PEDIDO],
  handle: processLojaIntegradaOrderCreated,
};
