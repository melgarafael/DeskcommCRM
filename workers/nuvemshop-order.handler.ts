/**
 * Adapter do consumidor de pedido da Nuvemshop para o dispatcher do
 * `event_log`. Separado do worker para o teste importar
 * `processNuvemshopOrderCreated` sem puxar o registry inteiro.
 *
 * `naOrgParada: "roda"` — é escrita interna no próprio banco (uma linha em
 * `orders`), sem rede de terceiro nem contato com o cliente. Uma organização
 * parada continua recebendo pedido da loja, e o pedido precisa existir quando
 * ela voltar.
 */
import type { EventHandler } from "@/lib/event-log/dispatcher";
import {
  EVENTO_DO_PEDIDO,
  NUVEMSHOP_ORDER_CONSUMER_KEY,
  processNuvemshopOrderCreated,
} from "@/workers/nuvemshop-order-worker";

export const nuvemshopOrderHandler: EventHandler = {
  key: NUVEMSHOP_ORDER_CONSUMER_KEY,
  naOrgParada: "roda",
  events: [EVENTO_DO_PEDIDO],
  handle: processNuvemshopOrderCreated,
};
