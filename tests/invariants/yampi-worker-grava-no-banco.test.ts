import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { evaluateConditions } from "@/lib/automation/conditions";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";
import { processYampiEvent } from "@/workers/yampi-order-worker";
import { meetPgSupabase } from "../support/meet-pg-supabase";

/**
 * O worker da Yampi grava no banco de verdade (#5853).
 *
 * A prova pela tela achou o contato que nunca nascia: o insert levava
 * `email_normalized` (coluna GERADA) e `phone_whatsapp` com o número (o CHECK
 * só aceita sim/nao/nao_sei). O dublê do teste unitário aceitava as duas, e o
 * Postgres recusa: sem contato, nenhum gatilho saía. Aqui o worker roda contra
 * o `baseline.sql` aplicado, do arquivo do webhook até o `event_log`.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
afterAll(() => pool.end());

const ORG = randomUUID();
let db: ReturnType<typeof meetPgSupabase>;

async function aviso(
  evento: string,
  tipo: string,
  corpo: Record<string, unknown>,
): Promise<EventRow> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into webhook_events_log (organization_id, provider, raw_body, payload_parsed, event_type, external_id, valid_signature)
     values ($1, 'yampi', $2, $3, $4, $5, true) returning id`,
    [ORG, JSON.stringify(corpo), JSON.stringify(corpo), evento, `${evento}:${randomUUID()}`],
  );
  return {
    id: randomUUID(),
    organization_id: ORG,
    event_type: tipo,
    entity_kind: "yampi_webhook",
    entity_id: rows[0]!.id,
    payload: { webhook_event_id: rows[0]!.id },
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: new Date().toISOString(),
  };
}

const PEDIDO_PIX = {
  event: "order.created",
  resource: {
    id: 8801,
    number: "8801",
    value_total: 197.5,
    status: { data: { alias: "waiting_payment" } },
    customer: {
      data: {
        id: 77,
        name: "Cliente Banco",
        email: "cliente.banco@exemplo.com",
        phone: { full_number: "5511988887777" },
      },
    },
    transactions: {
      data: [
        {
          payment: { data: { alias: "pix", name: "Pix" } },
          metadata: { data: { pix_code: "000201banco" } },
        },
      ],
    },
  },
};

beforeAll(async () => {
  await pool.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1, $2, 'Yampi', 'Yampi')",
    [ORG, `yampi-${ORG.slice(0, 8)}`],
  );
  db = meetPgSupabase(pool);
  vi.mocked(createAdminClient).mockReturnValue(db.client as never);
});

it("pedido criado vira contato, pedido ligado a ele e gatilho com PIX pendente", async () => {
  const res = await processYampiEvent(
    await aviso("order.created", "yampi.order_created", PEDIDO_PIX),
  );
  expect(res).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  expect(db.errors).toEqual([]);

  const { rows: contatos } = await pool.query(
    "select id, phone_number, email, source, source_metadata from contacts where organization_id = $1",
    [ORG],
  );
  expect(contatos).toHaveLength(1);
  expect(contatos[0]).toMatchObject({
    phone_number: "+5511988887777",
    email: "cliente.banco@exemplo.com",
    source: "yampi",
    source_metadata: { yampi_customer_id: "77" },
  });

  const { rows: pedidos } = await pool.query(
    "select contact_id, status, total_cents::int as total_cents from orders where organization_id = $1 and external_provider = 'yampi'",
    [ORG],
  );
  expect(pedidos).toEqual([{ contact_id: contatos[0].id, status: "pending", total_cents: 19750 }]);

  const { rows: eventos } = await pool.query(
    "select entity_kind, entity_id, payload from event_log where organization_id = $1 and event_type = 'order.created'",
    [ORG],
  );
  expect(eventos).toHaveLength(1);
  expect(eventos[0]).toMatchObject({ entity_kind: "contact", entity_id: contatos[0].id });
  // A condição que a tela grava é texto; o evento leva booleano.
  const contexto = { event: eventos[0].payload };
  expect(
    evaluateConditions([{ field: "event.is_pix_pending", op: "eq", value: "true" }], contexto),
  ).toBe(true);
  expect(
    evaluateConditions([{ field: "event.is_pix_pending", op: "eq", value: "false" }], contexto),
  ).toBe(false);
});

it("o mesmo cliente de novo não cria segundo contato; carrinho abandonado cria o dele e dispara", async () => {
  const repetido = await processYampiEvent(
    await aviso("order.created", "yampi.order_created", {
      ...PEDIDO_PIX,
      resource: { ...PEDIDO_PIX.resource, id: 8802 },
    }),
  );
  expect(repetido).toMatchObject({ status: "ok" });

  const carrinho = await processYampiEvent(
    await aviso("cart.abandoned", "yampi.cart_abandoned", {
      event: "cart.abandoned",
      resource: {
        id: "cart-banco",
        value_total: 50,
        checkout_url: "https://loja.exemplo/checkout/cart-banco",
        customer: { data: { name: "Carrinho Banco", phone: { full_number: "5511966665555" } } },
      },
    }),
  );
  expect(carrinho).toMatchObject({ status: "ok", detail: "carrinho_abandonado_emitido" });
  expect(db.errors).toEqual([]);

  const { rows } = await pool.query(
    "select phone_number from contacts where organization_id = $1 order by phone_number",
    [ORG],
  );
  expect(rows.map((r) => r.phone_number)).toEqual(["+5511966665555", "+5511988887777"]);
  const { rows: ev } = await pool.query(
    "select count(*)::int n from event_log where organization_id = $1 and event_type = 'cart.abandoned'",
    [ORG],
  );
  expect(ev[0].n).toBe(1);
});
