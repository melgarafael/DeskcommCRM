/**
 * Adapter do consumidor da Yampi para o dispatcher do `event_log`.
 * Separado do worker para os testes importarem `processYampiEvent` sem puxar o
 * registry inteiro.
 */
import type { EventHandler } from "@/lib/event-log/dispatcher";
import {
  EVENTOS_YAMPI,
  processYampiEvent,
  YAMPI_ORDER_CONSUMER_KEY,
} from "@/workers/yampi-order-worker";

export const yampiOrderHandler: EventHandler = {
  key: YAMPI_ORDER_CONSUMER_KEY,
  naOrgParada: "roda",
  events: [...EVENTOS_YAMPI],
  handle: processYampiEvent,
};
