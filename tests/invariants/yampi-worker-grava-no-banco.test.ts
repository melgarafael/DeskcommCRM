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

/** Pedido da Yampi com outro id e outro cliente, sem mexer no `PEDIDO_PIX` dos casos acima. */
function pedidoDe(id: number, customer: Record<string, unknown>, resto: Record<string, unknown> = {}) {
  return {
    ...PEDIDO_PIX,
    ...resto,
    resource: { ...PEDIDO_PIX.resource, id, number: String(id), customer: { data: customer }, ...(resto.resource as object) },
  };
}

async function gatilhosDePedido(): Promise<number> {
  const { rows } = await pool.query(
    "select count(*)::int n from event_log where organization_id = $1 and event_type in ('order.created','order.paid','order.tracking_updated','order.payment_refused')",
    [ORG],
  );
  return rows[0].n;
}

it("cliente cuja ficha foi fundida em outra: o pedido vai para a ficha sobrevivente", async () => {
  const sobrevivente = randomUUID();
  const fundida = randomUUID();
  await pool.query(
    "insert into contacts (id, organization_id, name, source) values ($1, $2, 'Sobrevivente', 'manual')",
    [sobrevivente, ORG],
  );
  await pool.query(
    "insert into contacts (id, organization_id, name, source, source_metadata, is_merged_into) values ($1, $2, 'Fundida', 'yampi', $3, $4)",
    [fundida, ORG, { yampi_customer_id: "9001" }, sobrevivente],
  );

  const res = await processYampiEvent(
    await aviso("order.created", "yampi.order_created", pedidoDe(9001, { id: 9001, name: "Fundida" })),
  );
  expect(res).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  expect(db.errors).toEqual([]);

  const { rows } = await pool.query(
    "select contact_id from orders where organization_id = $1 and external_provider = 'yampi' and external_id = '9001'",
    [ORG],
  );
  expect(rows).toEqual([{ contact_id: sobrevivente }]);
  const { rows: ev } = await pool.query(
    "select entity_id from event_log where organization_id = $1 and event_type = 'order.created' and payload->>'order_id' = '9001'",
    [ORG],
  );
  expect(ev).toEqual([{ entity_id: sobrevivente }]);
});

it("pedido anonimizado: a reentrega e o pagamento recusado não trazem contato, cliente nem rastreio de volta", async () => {
  const titular = { id: 9101, name: "Titular", email: "titular.9101@exemplo.com", phone: { full_number: "5511955554444" } };
  expect(
    await processYampiEvent(await aviso("order.created", "yampi.order_created", pedidoDe(9101, titular))),
  ).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  const { rows: fichas } = await pool.query(
    "select id from contacts where organization_id = $1 and phone_number = '+5511955554444'",
    [ORG],
  );
  expect(fichas).toHaveLength(1);
  await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [
    ORG,
    fichas[0].id,
  ]);
  const gatilhosAntes = await gatilhosDePedido();

  const reentrega = await processYampiEvent(
    await aviso(
      "order.status.updated",
      "yampi.order_status_updated",
      pedidoDe(9101, titular, {
        event: "order.status.updated",
        resource: { status: { data: { alias: "shipped" } }, track_code: "BR9101SP" },
      }),
    ),
  );
  expect(reentrega).toMatchObject({ status: "ok" });
  const recusado = await processYampiEvent(
    await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
      event: "transaction.payment.refused",
      resource: {
        id: 9102,
        order_id: 9101,
        amount: 197.5,
        error_message: "Saldo insuficiente",
        payment: { data: { alias: "credit_card" } },
        customer: { data: titular },
      },
    }),
  );
  expect(recusado).toMatchObject({ status: "ok" });
  expect(db.errors).toEqual([]);

  const { rows: pedido } = await pool.query(
    "select contact_id, customer_external_id, tracking_code, is_anonymized, status from orders where organization_id = $1 and external_provider = 'yampi' and external_id = '9101'",
    [ORG],
  );
  expect(pedido).toEqual([
    { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: true, status: "shipped" },
  ]);
  const { rows: recriado } = await pool.query(
    "select count(*)::int n from contacts where organization_id = $1 and (phone_number = '+5511955554444' or email = 'titular.9101@exemplo.com')",
    [ORG],
  );
  expect(recriado[0].n).toBe(0);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
});

it("contato anonimizado achado pelo id da Yampi não é religado a pedido novo", async () => {
  await pool.query(
    "insert into contacts (organization_id, name, source, source_metadata, is_anonymized, anonymized_at) values ($1, 'Cliente Anonimizado', 'yampi', $2, true, now())",
    [ORG, { yampi_customer_id: "9201" }],
  );
  const gatilhosAntes = await gatilhosDePedido();
  const res = await processYampiEvent(
    await aviso("order.created", "yampi.order_created", pedidoDe(9201, { id: 9201, name: "Titular 9201" })),
  );
  expect(res).toMatchObject({ status: "ok" });
  const { rows } = await pool.query(
    "select contact_id, customer_external_id from orders where organization_id = $1 and external_provider = 'yampi' and external_id = '9201'",
    [ORG],
  );
  expect(rows).toEqual([{ contact_id: null, customer_external_id: null }]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
});

it("aviso recebido antes da anonimização não recria a pessoa; pedido feito depois cria contato", async () => {
  const pessoa = { id: 9301, name: "Pessoa 9301", email: "pessoa.9301@exemplo.com", phone: { full_number: "5511944443333" } };
  // Os avisos chegam ANTES da anonimização; só o primeiro é processado agora.
  const pedidoAntigo = await aviso("order.created", "yampi.order_created", pedidoDe(9301, pessoa));
  const outroPedidoAntigo = await aviso("order.created", "yampi.order_created", pedidoDe(9302, pessoa));
  const carrinhoAntigo = await aviso("cart.abandoned", "yampi.cart_abandoned", {
    event: "cart.abandoned",
    resource: { id: "cart-9301", value_total: 50, checkout_url: "https://loja.exemplo/c/9301", customer: { data: pessoa } },
  });
  const recusadoAntigo = await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
    event: "transaction.payment.refused",
    resource: { id: 9399, order_id: 9399, amount: 50, error_message: "Recusado", customer: { data: pessoa } },
  });
  expect(await processYampiEvent(pedidoAntigo)).toMatchObject({ status: "ok", detail: "pedido_gravado" });

  const daPessoa = async () =>
    (
      await pool.query(
        "select id from contacts where organization_id = $1 and (phone_number = '+5511944443333' or email = 'pessoa.9301@exemplo.com')",
        [ORG],
      )
    ).rows as Array<{ id: string }>;
  const fichas = await daPessoa();
  expect(fichas).toHaveLength(1);
  await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [
    ORG,
    fichas[0]!.id,
  ]);
  const gatilhosAntes = await gatilhosDePedido();

  // Reprocessar os avisos antigos: nada renasce.
  for (const antigo of [pedidoAntigo, outroPedidoAntigo, carrinhoAntigo, recusadoAntigo]) {
    expect(await processYampiEvent(antigo)).toMatchObject({ status: "ok" });
  }
  expect(db.errors).toEqual([]);
  expect(await daPessoa()).toEqual([]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  const { rows: pedidos } = await pool.query(
    "select external_id, contact_id, customer_external_id, tracking_code from orders where organization_id = $1 and external_provider = 'yampi' and external_id in ('9301','9302') order by external_id",
    [ORG],
  );
  expect(pedidos).toEqual([
    { external_id: "9301", contact_id: null, customer_external_id: null, tracking_code: null },
    { external_id: "9302", contact_id: null, customer_external_id: null, tracking_code: null },
  ]);

  // Pedido NOVO, recebido depois da anonimização: base nova, contato novo.
  await pool.query("select pg_sleep(0.01)");
  const novo = await processYampiEvent(
    await aviso("order.created", "yampi.order_created", pedidoDe(9303, pessoa)),
  );
  expect(novo).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  const depois = await daPessoa();
  expect(depois).toHaveLength(1);
  expect(depois[0]!.id).not.toBe(fichas[0]!.id);
  const { rows: ligado } = await pool.query(
    "select contact_id from orders where organization_id = $1 and external_provider = 'yampi' and external_id = '9303'",
    [ORG],
  );
  expect(ligado).toEqual([{ contact_id: depois[0]!.id }]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes + 1);
});

async function anonimizar(contato: string): Promise<void> {
  await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, contato]);
}

async function fichasCom(telefone: string, email: string): Promise<string[]> {
  const { rows } = await pool.query(
    "select id from contacts where organization_id = $1 and (phone_number = $2 or email = $3)",
    [ORG, telefone, email],
  );
  return rows.map((r) => r.id as string);
}

async function pedidoYampi(id: string) {
  const { rows } = await pool.query(
    "select contact_id, customer_external_id, tracking_code, is_anonymized from orders where organization_id = $1 and external_provider = 'yampi' and external_id = $2",
    [ORG, id],
  );
  return rows;
}

/** Pessoa com pedido processado e contato criado; devolve o id do contato. */
async function pessoaComPedido(id: number, telefone: string, email: string) {
  const pessoa = { id, name: `Pessoa ${id}`, email, phone: { full_number: telefone.slice(1) } };
  expect(
    await processYampiEvent(await aviso("order.created", "yampi.order_created", pedidoDe(id, pessoa))),
  ).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  const fichas = await fichasCom(telefone, email);
  expect(fichas).toHaveLength(1);
  return { pessoa, contato: fichas[0]! };
}

type ConsultaDoBanco = { table: string; mode: string; cols: string; execute(): Promise<unknown> };

/**
 * Roda `fn` com a anonimização de `contato` disparada NO MEIO do processamento:
 * antes ou depois da primeira consulta que `quando` escolher.
 */
async function comAnonimizacaoNoMeio<T>(
  contato: string,
  quando: (q: ConsultaDoBanco) => boolean,
  momento: "antes" | "depois",
  fn: () => Promise<T>,
): Promise<T> {
  let feito = false;
  const base = db.client as unknown as { from(t: string): ConsultaDoBanco };
  const cliente = {
    ...(db.client as object),
    from(tabela: string) {
      const q = base.from(tabela);
      const executar = q.execute.bind(q);
      q.execute = async () => {
        if (feito || !quando(q)) return executar();
        feito = true;
        if (momento === "antes") await anonimizar(contato);
        const resultado = await executar();
        if (momento === "depois") await anonimizar(contato);
        return resultado;
      };
      return q;
    },
  };
  vi.mocked(createAdminClient).mockReturnValue(cliente as never);
  try {
    const resultado = await fn();
    expect(feito).toBe(true);
    return resultado;
  } finally {
    vi.mocked(createAdminClient).mockReturnValue(db.client as never);
  }
}

it("pedido suprimido fica marcado: status e pagamento recusado posteriores não recriam a pessoa", async () => {
  const { pessoa, contato } = await pessoaComPedido(9801, "+5511922221111", "pessoa.9801@exemplo.com");
  // Recebido antes da anonimização, com o relógio da loja adiantado.
  const antigo = await aviso(
    "order.created",
    "yampi.order_created",
    pedidoDe(9802, pessoa, { resource: { created_at: { date: "2099-01-01 10:00:00" } } }),
  );
  await anonimizar(contato);
  expect(await processYampiEvent(antigo)).toMatchObject({ status: "ok" });
  const gatilhosAntes = await gatilhosDePedido();

  const status = await processYampiEvent(
    await aviso(
      "order.status.updated",
      "yampi.order_status_updated",
      pedidoDe(9802, pessoa, { resource: { status: { data: { alias: "shipped" } }, track_code: "BR9802SP" } }),
    ),
  );
  const recusado = await processYampiEvent(
    await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
      event: "transaction.payment.refused",
      resource: { id: 9803, order_id: 9802, amount: 10, error_message: "Recusado", customer: { data: pessoa } },
    }),
  );
  expect([status, recusado]).toMatchObject([{ status: "ok" }, { status: "ok" }]);
  expect(db.errors).toEqual([]);
  expect(await fichasCom("+5511922221111", "pessoa.9801@exemplo.com")).toEqual([]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9802")).toEqual([
    { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: true },
  ]);
});

it("aviso de pedido criado antes da anonimização, nunca gravado, não recria a pessoa", async () => {
  const { pessoa, contato } = await pessoaComPedido(9901, "+5511911110000", "pessoa.9901@exemplo.com");
  await anonimizar(contato);
  const gatilhosAntes = await gatilhosDePedido();

  const status = await processYampiEvent(
    await aviso(
      "order.status.updated",
      "yampi.order_status_updated",
      pedidoDe(9902, pessoa, {
        resource: { status: { data: { alias: "paid" } }, created_at: { date: "2020-01-01 10:00:00" } },
      }),
    ),
  );
  const recusado = await processYampiEvent(
    await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
      event: "transaction.payment.refused",
      resource: { id: 9904, order_id: 9903, amount: 10, error_message: "Recusado", customer: { data: pessoa } },
    }),
  );
  expect([status, recusado]).toMatchObject([{ status: "ok" }, { status: "ok" }]);
  expect(db.errors).toEqual([]);
  expect(await fichasCom("+5511911110000", "pessoa.9901@exemplo.com")).toEqual([]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9902")).toEqual([
    { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: true },
  ]);
});

it("anonimização logo depois da leitura do pedido: não cria contato", async () => {
  const { pessoa, contato } = await pessoaComPedido(9501, "+5511933332222", "pessoa.9501@exemplo.com");
  const novo = await aviso("order.created", "yampi.order_created", pedidoDe(9502, pessoa));
  const gatilhosAntes = await gatilhosDePedido();
  const res = await comAnonimizacaoNoMeio(
    contato,
    (q) => q.table === "orders" && q.mode === "select",
    "depois",
    () => processYampiEvent(novo),
  );
  expect(res).toMatchObject({ status: "ok" });
  expect(await fichasCom("+5511933332222", "pessoa.9501@exemplo.com")).toEqual([]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9502")).toEqual([
    { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: true },
  ]);
});

it("anonimização depois de achar o contato e antes de gravar: o pedido nasce sem ele", async () => {
  const { pessoa, contato } = await pessoaComPedido(9701, "+5511955556666", "pessoa.9701@exemplo.com");
  const novo = await aviso("order.created", "yampi.order_created", pedidoDe(9702, pessoa));
  const gatilhosAntes = await gatilhosDePedido();
  const res = await comAnonimizacaoNoMeio(
    contato,
    (q) => q.table === "contacts" && q.mode === "select" && q.cols.includes("is_merged_into"),
    "depois",
    () => processYampiEvent(novo),
  );
  expect(res).toMatchObject({ status: "ok" });
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9702")).toEqual([
    { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: true },
  ]);
});

it("anonimização no instante da escrita: a atualização não devolve os campos pessoais", async () => {
  const { pessoa, contato } = await pessoaComPedido(9601, "+5511977778888", "pessoa.9601@exemplo.com");
  const status = await aviso(
    "order.status.updated",
    "yampi.order_status_updated",
    pedidoDe(9601, pessoa, { resource: { status: { data: { alias: "shipped" } }, track_code: "BR9601SP" } }),
  );
  const gatilhosAntes = await gatilhosDePedido();
  const res = await comAnonimizacaoNoMeio(
    contato,
    (q) => q.table === "orders" && ["update", "upsert"].includes(q.mode),
    "antes",
    () => processYampiEvent(status),
  );
  expect(res).toMatchObject({ status: "ok" });
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9601")).toEqual([
    { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: true },
  ]);
});
