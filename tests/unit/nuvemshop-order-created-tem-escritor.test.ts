// @vitest-environment node
/**
 * O PEDIDO DA NUVEMSHOP PRECISA TER ESCRITOR (#5435).
 *
 * O webhook recebia o pedido e só emitia `nuvemshop.order_created`; nenhum
 * worker consumia. `orders` era lida em quatro rotas e não tinha uma linha
 * sequer — toda leitura devolvia vazio.
 *
 * O que este teste prende:
 *   1. o evento é consumido, e o payload vira linha de `orders`;
 *   2. DUAS entregas do mesmo pedido = UMA linha (upsert pela chave natural
 *      `organization_id, external_provider, external_id`);
 *   3. um `order_created` atrasado não rebaixa pedido já pago nem apaga o
 *      `contact_id` que a resolução de contato tivesse vinculado.
 *
 * A sabotagem que este arquivo pega: trocar o `upsert` por `insert` (ou remover
 * o `onConflict`) duplica a linha na segunda entrega, e o teste 2 reprova com a
 * contagem.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import type { EventRow } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  NUVEMSHOP_ORDER_CONSUMER_KEY,
  processNuvemshopOrderCreated,
} from "@/workers/nuvemshop-order-worker";
import { nuvemshopOrderHandler } from "@/workers/nuvemshop-order.handler";

type Linha = Record<string, unknown>;

let linhas: Linha[] = [];
let upserts: Array<{ linha: Linha; opcoes: Record<string, unknown> }> = [];

function chaveDe(linha: Linha, onConflict?: string): string {
  const colunas = (onConflict ?? Object.keys(linha).join(",")).split(",");
  return colunas.map((c) => String(linha[c.trim()])).join("|");
}

function clienteFalso() {
  return {
    from(tabela: string) {
      if (tabela !== "orders") throw new Error(`tabela inesperada: ${tabela}`);
      const filtros: Array<[string, unknown]> = [];
      const consulta = {
        select: () => consulta,
        eq(coluna: string, valor: unknown) {
          filtros.push([coluna, valor]);
          return consulta;
        },
        maybeSingle: async () => ({
          data: linhas.find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null,
          error: null,
        }),
        insert: async (linha: Linha) => {
          linhas.push({ ...linha });
          return { data: null, error: null };
        },
        upsert: async (linha: Linha, opcoes: Record<string, unknown> = {}) => {
          upserts.push({ linha, opcoes });
          const chave = chaveDe(linha, opcoes.onConflict as string | undefined);
          const existente = linhas.findIndex(
            (l) => chaveDe(l, opcoes.onConflict as string | undefined) === chave,
          );
          if (existente >= 0) linhas[existente] = { ...linhas[existente], ...linha };
          else linhas.push({ ...linha });
          return { data: null, error: null };
        },
      };
      return consulta;
    },
  };
}

const PEDIDO = {
  id: 9001,
  store_id: 55,
  status: "open",
  payment_status: "pending",
  shipping_status: "unpacked",
  total: "259.90",
  currency: "BRL",
  contact_id: 412,
  gateway_name: "Mercado Pago",
  created_at: "2026-11-28T14:03:05+0000",
  updated_at: "2026-11-28T14:05:00+0000",
};

function evento(payload: Record<string, unknown> = PEDIDO): EventRow {
  return {
    id: "ev-5435",
    organization_id: "org-1",
    event_type: "nuvemshop.order_created",
    entity_kind: "nuvemshop_webhook",
    entity_id: null,
    payload,
    metadata: { external_id: "order/created:55:9001", store_id: "55" },
    consumed_by: [],
    attempts: 0,
    created_at: "2026-11-28T14:03:06.000Z",
  };
}

beforeEach(() => {
  linhas = [];
  upserts = [];
  vi.mocked(createAdminClient).mockReturnValue(clienteFalso() as never);
});

describe("nuvemshop.order_created grava em orders", () => {
  it("o handler está declarado para o evento e roda com a organização parada", () => {
    expect(nuvemshopOrderHandler.key).toBe(NUVEMSHOP_ORDER_CONSUMER_KEY);
    expect(nuvemshopOrderHandler.events).toEqual(["nuvemshop.order_created"]);
    expect(nuvemshopOrderHandler.naOrgParada).toBe("roda");
  });

  it("uma entrega grava a linha do pedido que o webhook trouxe", async () => {
    const r = await processNuvemshopOrderCreated(evento());

    expect(r).toEqual({
      consumer_key: NUVEMSHOP_ORDER_CONSUMER_KEY,
      status: "ok",
      detail: "pedido_gravado",
    });
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      organization_id: "org-1",
      external_id: "9001",
      external_provider: "nuvemshop",
      customer_external_id: "412",
      contact_id: null,
      status: "pending",
      total_cents: 25990,
      currency: "BRL",
      payment_method: "Mercado Pago",
      fulfillment_status: "unpacked",
      ordered_at: "2026-11-28T14:03:05.000Z",
      updated_at_remote: "2026-11-28T14:05:00.000Z",
    });
    expect(upserts[0]?.opcoes.onConflict).toBe(
      "organization_id,external_provider,external_id",
    );
  });

  it("duas entregas do MESMO pedido = uma linha só (idempotente)", async () => {
    await processNuvemshopOrderCreated(evento());
    const segunda = await processNuvemshopOrderCreated(evento());

    expect(segunda.status).toBe("ok");
    expect(segunda.detail).toBe("pedido_atualizado");
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.external_id).toBe("9001");
  });

  it("entrega atrasada de created não rebaixa pedido pago nem solta o contato", async () => {
    linhas.push({
      id: "pedido-1",
      organization_id: "org-1",
      external_provider: "nuvemshop",
      external_id: "9001",
      contact_id: "contato-9",
      status: "paid",
      total_cents: 25990,
      updated_at: "2026-11-28T14:00:00.000Z",
    });

    const r = await processNuvemshopOrderCreated(evento());

    expect(r.status).toBe("ok");
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.status).toBe("paid");
    expect(linhas[0]?.contact_id).toBe("contato-9");
  });

  it("aceita o envelope { data } que a spec previa", async () => {
    await processNuvemshopOrderCreated(evento({ data: PEDIDO }));

    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.external_id).toBe("9001");
  });

  it("sem id externo não grava linha órfã (lacuna declarada)", async () => {
    const r = await processNuvemshopOrderCreated(evento({ store_id: 55, status: "open" }));

    expect(r).toEqual({
      consumer_key: NUVEMSHOP_ORDER_CONSUMER_KEY,
      status: "skipped",
      detail: "pedido_sem_id_externo",
    });
    expect(linhas).toHaveLength(0);
  });
});
