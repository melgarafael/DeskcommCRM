/**
 * Adapter do consumidor de pedido da Nuvemshop para o dispatcher do
 * `event_log`. Separado do worker para o teste importar
 * `processNuvemshopOrderCreated` sem puxar o registry inteiro.
 *
 * `naOrgParada: "roda"` — REVISTO (#5435): agora existe rede no caminho, então
 * a justificativa antiga ("escrita interna, sem rede") não valia mais.
 *
 * Continua `"roda"` porque a categoria é ENTRADA, não saída: é o dado que
 * chegou pelo webhook da loja sendo materializado no banco, como o
 * `mediaPersistHandler` — que também baixa o binário de um terceiro e é
 * `"roda"` porque perder a entrada é irrecuperável (a Nuvemshop não reenvia o
 * webhook e o `pula` grava `consumed_by`, então o pedido nunca voltaria na
 * reativação). O que a rede faz aqui é LEITURA do estado do pedido na loja da
 * própria organização — a mesma que o catálogo já faz —, limitada a uma
 * requisição por evento e a 2 req/s por loja
 * (`lib/nuvemshop/limite-de-requisicoes.ts`).
 *
 * O que deixou de valer com a rede: a promessa de que a organização parada não
 * gasta nada. Ela gasta uma leitura de API por pedido recebido. O que continua
 * valendo é o que importa para a suspensão: nada sai para o cliente e nada é
 * cobrado por mensagem.
 */
import type { EventHandler } from "@/lib/event-log/dispatcher";
import {
  EVENTOS_DO_PEDIDO,
  NUVEMSHOP_ORDER_CONSUMER_KEY,
  processNuvemshopOrderCreated,
} from "@/workers/nuvemshop-order-worker";

export const nuvemshopOrderHandler: EventHandler = {
  key: NUVEMSHOP_ORDER_CONSUMER_KEY,
  naOrgParada: "roda",
  events: [...EVENTOS_DO_PEDIDO],
  handle: processNuvemshopOrderCreated,
};
