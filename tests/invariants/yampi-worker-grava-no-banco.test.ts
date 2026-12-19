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
  recebidoEm?: string,
): Promise<EventRow> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into webhook_events_log (organization_id, provider, raw_body, payload_parsed, event_type, external_id, valid_signature, received_at)
     values ($1, 'yampi', $2, $3, $4, $5, true, coalesce($6::timestamptz, now())) returning id`,
    [ORG, JSON.stringify(corpo), JSON.stringify(corpo), evento, `${evento}:${randomUUID()}`, recebidoEm ?? null],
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

async function gatilhos(tipo: string): Promise<number> {
  const { rows } = await pool.query(
    "select count(*)::int n from event_log where organization_id = $1 and event_type = $2",
    [ORG, tipo],
  );
  return rows[0].n;
}

/** Pedido suprimido pelo worker: sem nada pessoal e SEM marca (indistinguível de um pedido sem contato). */
const SUPRIMIDO = { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: false };
/** Pedido que a cascata alcançou (ou que estava ligado ao contato anonimizado): marcado como ela marca. */
const ANONIMIZADO = { ...SUPRIMIDO, is_anonymized: true };

/** A data da Yampi como ela manda: hora de parede e o fuso junto. */
function dataYampi(quando: Date) {
  const sp = new Date(quando.getTime() - 3 * 3600_000).toISOString().replace("T", " ").replace("Z", "");
  return { date: `${sp}000`, timezone_type: 3, timezone: "America/Sao_Paulo" };
}
const DAQUI_A_3_DIAS = new Date(Date.now() + 3 * 86_400_000);
const ONTEM = new Date(Date.now() - 86_400_000);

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
type Rpc = (nome: string, args: Record<string, unknown>) => Promise<unknown>;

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
  const base = db.client as unknown as { from(t: string): ConsultaDoBanco; rpc: Rpc };
  const cliente = {
    ...(db.client as object),
    async rpc(nome: string, args: Record<string, unknown>) {
      const q = { table: `rpc:${nome}`, mode: "rpc", cols: "", execute: () => base.rpc(nome, args) };
      if (feito || !quando(q)) return q.execute();
      feito = true;
      if (momento === "antes") await anonimizar(contato);
      const resultado = await q.execute();
      if (momento === "depois") await anonimizar(contato);
      return resultado;
    },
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

it("aviso antigo de pedido anonimizado não recria a pessoa; pedido novo depois cria contato", async () => {
  const { pessoa, contato } = await pessoaComPedido(9301, "+5511944443333", "pessoa.9301@exemplo.com");
  const antigo = await aviso("order.created", "yampi.order_created", pedidoDe(9301, pessoa));
  await anonimizar(contato);
  const criadosAntes = await gatilhos("order.created");

  expect(await processYampiEvent(antigo)).toMatchObject({ status: "ok" });
  expect(await fichasCom("+5511944443333", "pessoa.9301@exemplo.com")).toEqual([]);
  expect((await pedidoYampi("9301"))[0]).toMatchObject({ contact_id: null, customer_external_id: null, is_anonymized: true });

  // Pedido feito dias DEPOIS da anonimização: compra nova.
  expect(
    await processYampiEvent(
      await aviso(
        "order.created",
        "yampi.order_created",
        pedidoDe(9303, pessoa, { resource: { created_at: dataYampi(DAQUI_A_3_DIAS) } }),
        DAQUI_A_3_DIAS.toISOString(),
      ),
    ),
  ).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  const depois = await fichasCom("+5511944443333", "pessoa.9301@exemplo.com");
  expect(depois).toHaveLength(1);
  expect(depois[0]).not.toBe(contato);
  expect(await gatilhos("order.created")).toBe(criadosAntes + 1);

  // A pessoa tem ficha VIVA de novo; um carrinho de ANTES da anonimização não vai para ela.
  const carrinhosAntes = await gatilhos("cart.abandoned");
  expect(
    await processYampiEvent(
      await aviso("cart.reminder", "yampi.cart_abandoned", {
        event: "cart.reminder",
        resource: { id: "cart-9301", value_total: 50, created_at: dataYampi(ONTEM), customer: { data: pessoa } },
      }),
    ),
  ).toMatchObject({ status: "ok", detail: "carrinho_abandonado_sem_contato" });
  expect(await gatilhos("cart.abandoned")).toBe(carrinhosAntes);
});

it("a anonimização de outro cliente não cala o pedido nem a cobrança de quem segue ativo", async () => {
  const { contato: outro } = await pessoaComPedido(9950, "+5511912340000", "outro.9950@exemplo.com");
  const cliente = { id: 9951, name: "Ativo 9951", email: "ativo.9951@exemplo.com", phone: { full_number: "5511912349951" } };
  const pedido = await aviso("order.created", "yampi.order_created", pedidoDe(9951, cliente));
  const recusado = await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
    event: "transaction.payment.refused",
    resource: { id: 9952, order_id: 9951, amount: 10, error_message: "Recusado", customer: { data: cliente } },
  });
  await pool.query("select pg_sleep(0.01)");
  await anonimizar(outro);
  const criadosAntes = await gatilhos("order.created");
  const recusadosAntes = await gatilhos("order.payment_refused");

  expect(await processYampiEvent(pedido)).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  expect(await processYampiEvent(recusado)).toMatchObject({ status: "ok", detail: "pagamento_recusado_emitido" });
  const fichas = await fichasCom("+5511912349951", "ativo.9951@exemplo.com");
  expect(fichas).toHaveLength(1);
  expect((await pedidoYampi("9951"))[0]).toMatchObject({ contact_id: fichas[0], customer_external_id: "9951", is_anonymized: false });
  expect(await gatilhos("order.created")).toBe(criadosAntes + 1);
  expect(await gatilhos("order.payment_refused")).toBe(recusadosAntes + 1);
});

it("aviso de pedido já anonimizado zera no mesmo update o que a cascata deixou", async () => {
  const { pessoa, contato } = await pessoaComPedido(9851, "+5511966660000", "pessoa.9851@exemplo.com");
  const enviado = pedidoDe(9851, pessoa, { resource: { status: { data: { alias: "shipped" } }, track_code: "BR9851SP" } });
  await processYampiEvent(await aviso("order.status.updated", "yampi.order_status_updated", enviado));
  await anonimizar(contato);
  const gatilhosAntes = await gatilhosDePedido();

  const entregue = pedidoDe(9851, pessoa, { resource: { status: { data: { alias: "delivered" } }, track_code: "BR9851SP" } });
  expect(
    await processYampiEvent(await aviso("order.status.updated", "yampi.order_status_updated", entregue)),
  ).toMatchObject({ status: "ok", detail: "pedido_atualizado" });
  const { rows } = await pool.query(
    "select contact_id, customer_external_id, tracking_code, payload, is_anonymized, status from orders where organization_id = $1 and external_provider = 'yampi' and external_id = '9851'",
    [ORG],
  );
  const { payload, ...resto } = rows[0];
  expect([resto]).toEqual([{ ...ANONIMIZADO, status: "delivered" }]);
  // O que fica no `payload` é o operacional da Yampi, sem dado pessoal.
  expect(JSON.stringify(payload)).not.toMatch(/9851@|Pessoa 9851|5511966660000/);
  expect(await fichasCom("+5511966660000", "pessoa.9851@exemplo.com")).toEqual([]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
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
  expect(await pedidoYampi("9702")).toEqual([SUPRIMIDO]);

  // A marca segura os avisos seguintes do mesmo pedido.
  const status = await processYampiEvent(
    await aviso(
      "order.status.updated",
      "yampi.order_status_updated",
      pedidoDe(9702, pessoa, { resource: { status: { data: { alias: "shipped" } }, track_code: "BR9702SP" } }),
    ),
  );
  const recusado = await processYampiEvent(
    await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
      event: "transaction.payment.refused",
      resource: { id: 9703, order_id: 9702, amount: 10, error_message: "Recusado", customer: { data: pessoa } },
    }),
  );
  expect([status, recusado]).toMatchObject([{ status: "ok" }, { status: "ok" }]);
  expect(await fichasCom("+5511955556666", "pessoa.9701@exemplo.com")).toEqual([]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9702")).toEqual([SUPRIMIDO]);
});

it("anonimização no instante do insert do pedido novo: a linha é suprimida e nada dispara", async () => {
  const { pessoa, contato } = await pessoaComPedido(9401, "+5511988880000", "pessoa.9401@exemplo.com");
  const novo = await aviso("order.created", "yampi.order_created", pedidoDe(9402, pessoa));
  const gatilhosAntes = await gatilhosDePedido();
  const res = await comAnonimizacaoNoMeio(
    contato,
    (q) => q.table === "rpc:fn_yampi_gravar_pedido",
    "antes",
    () => processYampiEvent(novo),
  );
  expect(res).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9402")).toEqual([SUPRIMIDO]);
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
    (q) => q.table === "rpc:fn_yampi_gravar_pedido",
    "antes",
    () => processYampiEvent(status),
  );
  expect(res).toMatchObject({ status: "ok" });
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9601")).toEqual([
    { contact_id: null, customer_external_id: null, tracking_code: null, is_anonymized: true },
  ]);
});

it("pedido ainda ligado a um contato já anonimizado é suprimido antes de procurar contato", async () => {
  const { pessoa, contato } = await pessoaComPedido(9451, "+5511944445555", "pessoa.9451@exemplo.com");
  await anonimizar(contato);
  // O estado que uma escrita concorrente com a cascata deixa: a linha voltou a
  // apontar para o contato anonimizado, sem a marca.
  await pool.query(
    "update orders set contact_id = $2, customer_external_id = '9451', tracking_code = 'BR9451SP', is_anonymized = false where organization_id = $1 and external_provider = 'yampi' and external_id = '9451'",
    [ORG, contato],
  );
  const gatilhosAntes = await gatilhosDePedido();
  const res = await processYampiEvent(
    await aviso(
      "order.status.updated",
      "yampi.order_status_updated",
      pedidoDe(9451, pessoa, { resource: { status: { data: { alias: "shipped" } }, track_code: "BR9451SP" } }),
    ),
  );
  expect(res).toMatchObject({ status: "ok", detail: "pedido_atualizado" });
  expect(await fichasCom("+5511944445555", "pessoa.9451@exemplo.com")).toEqual([]);
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9451")).toEqual([ANONIMIZADO]);
});

it("anonimização durante o update que liga o contato: conferência depois da escrita suprime a linha", async () => {
  const { pessoa, contato } = await pessoaComPedido(9551, "+5511933334444", "pessoa.9551@exemplo.com");
  await pool.query(
    "insert into orders (organization_id, external_id, external_provider, status, total_cents, ordered_at) values ($1, '9552', 'yampi', 'paid', 1000, now())",
    [ORG],
  );
  const status = await aviso(
    "order.status.updated",
    "yampi.order_status_updated",
    pedidoDe(9552, pessoa, { resource: { status: { data: { alias: "shipped" } }, track_code: "BR9552SP" } }),
  );
  const gatilhosAntes = await gatilhosDePedido();
  const res = await comAnonimizacaoNoMeio(
    contato,
    (q) => q.table === "rpc:fn_yampi_gravar_pedido",
    "antes",
    () => processYampiEvent(status),
  );
  expect(res).toMatchObject({ status: "ok", detail: "pedido_atualizado" });
  expect(await gatilhosDePedido()).toBe(gatilhosAntes);
  expect(await pedidoYampi("9552")).toEqual([SUPRIMIDO]);
});

it("pagamento recusado sem id de cliente, de pedido ligado a contato anonimizado: nada renasce", async () => {
  const { contato } = await pessoaComPedido(9651, "+5511922223333", "pessoa.9651@exemplo.com");
  await anonimizar(contato);
  await pool.query(
    "update orders set contact_id = $2, is_anonymized = false where organization_id = $1 and external_provider = 'yampi' and external_id = '9651'",
    [ORG, contato],
  );
  const recusadosAntes = await gatilhos("order.payment_refused");
  const res = await processYampiEvent(
    await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
      event: "transaction.payment.refused",
      resource: {
        id: 9652,
        order_id: 9651,
        amount: 10,
        error_message: "Recusado",
        customer: { data: { name: "Pessoa 9651", email: "pessoa.9651@exemplo.com", phone: { full_number: "5511922223333" } } },
      },
    }),
  );
  expect(res).toMatchObject({ status: "ok", detail: "pagamento_recusado_sem_contato" });
  expect(await fichasCom("+5511922223333", "pessoa.9651@exemplo.com")).toEqual([]);
  expect(await gatilhos("order.payment_refused")).toBe(recusadosAntes);
});

it("lembrete de carrinho anterior à anonimização não recria a pessoa: com data, sem data e reentregue dias depois", async () => {
  const { pessoa, contato } = await pessoaComPedido(9861, "+5511933330861", "pessoa.9861@exemplo.com");
  await anonimizar(contato);
  const carrinho = (id: string, criado?: Record<string, unknown> | string) => ({
    event: "cart.reminder",
    resource: {
      id,
      value_total: 50,
      checkout_url: `https://loja.exemplo/c/${id}`,
      ...(criado ? { created_at: criado } : {}),
      customer: { data: pessoa },
    },
  });
  const carrinhosAntes = await gatilhos("cart.abandoned");

  // Com data e fuso; com hora sem fuso (não se chuta: falha fechada); sem data.
  for (const corpo of [carrinho("cart-9861", dataYampi(ONTEM)), carrinho("cart-9862", "2020-01-01 10:00:00"), carrinho("cart-9863")]) {
    expect(await processYampiEvent(await aviso("cart.reminder", "yampi.cart_abandoned", corpo))).toMatchObject({
      status: "ok",
      detail: "carrinho_abandonado_sem_contato",
    });
  }
  // Sem data e chegando dias depois (reentrega): a chegada NÃO substitui a criação.
  expect(
    await processYampiEvent(
      await aviso("cart.reminder", "yampi.cart_abandoned", carrinho("cart-9864"), DAQUI_A_3_DIAS.toISOString()),
    ),
  ).toMatchObject({ status: "ok", detail: "carrinho_abandonado_sem_contato" });
  expect(await fichasCom("+5511933330861", "pessoa.9861@exemplo.com")).toEqual([]);
  expect(await gatilhos("cart.abandoned")).toBe(carrinhosAntes);

  // Controle: carrinho criado dias DEPOIS da anonimização é compra nova.
  expect(
    await processYampiEvent(
      await aviso("cart.reminder", "yampi.cart_abandoned", carrinho("cart-9865", dataYampi(DAQUI_A_3_DIAS)), DAQUI_A_3_DIAS.toISOString()),
    ),
  ).toMatchObject({ status: "ok", detail: "carrinho_abandonado_emitido" });
  expect(await fichasCom("+5511933330861", "pessoa.9861@exemplo.com")).toHaveLength(1);
});

it("cascata real: carrinho, pagamento recusado e pedido nunca gravado, anteriores à anonimização, não recriam a pessoa", async () => {
  const { contato } = await pessoaComPedido(9901, "+5511944009901", "p9901@exemplo.com");
  await anonimizar(contato);
  const antes = {
    carrinho: await gatilhos("cart.abandoned"),
    recusado: await gatilhos("order.payment_refused"),
    pedido: await gatilhosDePedido(),
  };
  const rastreiosAntes = await gatilhos("order.tracking_updated");
  // O `ddd+number` da Yampi vem sem o 55; o e-mail, com outra caixa.
  const semDdi = { name: "Pessoa 9901", phone: { ddd: "11", number: "944009901" } };
  const soEmail = { name: "Pessoa 9901", email: " P9901@Exemplo.com " };

  const carrinho = await processYampiEvent(
    await aviso("cart.reminder", "yampi.cart_abandoned", {
      event: "cart.reminder",
      resource: { id: "cart-9901", value_total: 50, created_at: dataYampi(ONTEM), customer: { data: semDdi } },
    }),
  );
  const recusado = await processYampiEvent(
    await aviso("transaction.payment.refused", "yampi.transaction_payment_refused", {
      event: "transaction.payment.refused",
      resource: { id: 9904, order_id: 9905, amount: 10, error_message: "Recusado", customer: { data: soEmail } },
    }),
  );
  const nuncaGravado = await processYampiEvent(
    await aviso(
      "order.status.updated",
      "yampi.order_status_updated",
      pedidoDe(9902, semDdi, { resource: { created_at: dataYampi(ONTEM), status: { data: { alias: "shipped" } }, track_code: "BR9902SP" } }),
    ),
  );
  // Um pedido sem telefone nem e-mail não tem como ser comparado com a marca:
  // sem contato vivo, ele também não guarda o id do cliente nem o rastreio.
  const semCanal = await processYampiEvent(
    await aviso(
      "order.status.updated",
      "yampi.order_status_updated",
      pedidoDe(9903, { id: 9903, name: "Sem canal" }, {
        resource: { status: { data: { alias: "shipped" } }, track_code: "BR9903SP", track_url: "https://rastreio.exemplo/BR9903SP" },
      }),
    ),
  );
  expect(db.errors).toEqual([]);

  // O resultado da supressão é o MESMO de um aviso sem contato.
  expect(carrinho).toMatchObject({ status: "ok", detail: "carrinho_abandonado_sem_contato" });
  expect(recusado).toMatchObject({ status: "ok", detail: "pagamento_recusado_sem_contato" });
  expect(nuncaGravado).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  expect(semCanal).toMatchObject({ status: "ok", detail: "pedido_gravado" });
  expect(await gatilhos("order.tracking_updated")).toBe(rastreiosAntes);
  expect(await pedidoYampi("9902")).toEqual([SUPRIMIDO]);
  expect(await pedidoYampi("9903")).toEqual([SUPRIMIDO]);
  // O rastreio não sobra no `payload` do pedido suprimido.
  const { rows: payloads } = await pool.query(
    "select external_id, payload from orders where organization_id = $1 and external_provider = 'yampi' and external_id in ('9902', '9903')",
    [ORG],
  );
  expect(payloads).toHaveLength(2);
  for (const { payload } of payloads) {
    expect(payload).not.toHaveProperty("tracking_code");
    expect(payload).not.toHaveProperty("tracking_url");
    expect(JSON.stringify(payload)).not.toMatch(/BR990[23]SP/);
  }

  expect(await fichasCom("+5511944009901", "p9901@exemplo.com")).toEqual([]);
  expect(await gatilhos("cart.abandoned")).toBe(antes.carrinho);
  expect(await gatilhos("order.payment_refused")).toBe(antes.recusado);
  expect(await gatilhosDePedido()).toBe(antes.pedido);
});

it("cascata real no meio do processamento do carrinho: o contato achado não recebe a mensagem", async () => {
  const { contato } = await pessoaComPedido(9911, "+5511944009911", "p9911@exemplo.com");
  const carrinhosAntes = await gatilhos("cart.abandoned");
  const res = await comAnonimizacaoNoMeio(
    contato,
    (q) => q.table === "contacts" && q.mode === "select",
    "depois",
    async () =>
      processYampiEvent(
        await aviso("cart.reminder", "yampi.cart_abandoned", {
          event: "cart.reminder",
          resource: {
            id: "cart-9911",
            value_total: 50,
            created_at: dataYampi(ONTEM),
            customer: { data: { name: "Pessoa 9911", phone: { full_number: "5511944009911" } } },
          },
        }),
      ),
  );
  expect(res).toMatchObject({ status: "ok", detail: "carrinho_abandonado_sem_contato" });
  expect(await gatilhos("cart.abandoned")).toBe(carrinhosAntes);
  expect(await fichasCom("+5511944009911", "p9911@exemplo.com")).toEqual([]);
});

/** Uma conexão própria, para a anonimização ficar ABERTA enquanto a outra tenta gravar. */
async function conexao(): Promise<pg.Client> {
  const c = new pg.Client({
    connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  });
  await c.connect();
  return c;
}

/** Roda `consulta` noutra conexão enquanto a cascata de `contato` está aberta e ainda não confirmada. */
async function comCascataAberta<T>(contato: string, consulta: (c: pg.Client) => Promise<T>) {
  const [cascata, outra] = [await conexao(), await conexao()];
  try {
    await cascata.query("begin");
    await cascata.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, contato]);
    let terminou = false;
    const promessa = consulta(outra).finally(() => {
      terminou = true;
    });
    await new Promise((r) => setTimeout(r, 400));
    const esperouACascata = !terminou;
    await cascata.query("commit");
    return { resultado: await promessa, esperouACascata };
  } finally {
    await cascata.end();
    await outra.end();
  }
}

it("corrida com a cascata aberta: a criação do contato espera o commit e não recria a pessoa", async () => {
  const { contato } = await pessoaComPedido(9921, "+5511944009921", "p9921@exemplo.com");
  const { resultado, esperouACascata } = await comCascataAberta(contato, (c) =>
    c
      .query(
        "select public.fn_lgpd_criar_contato_fora_da_marca($1, $2, 'Pessoa 9921', '+5511944009921', 'p9921@exemplo.com', 'yampi', '{}') id",
        [ORG, ONTEM.toISOString()],
      )
      .then((r) => r.rows[0].id as string | null),
  );
  expect(esperouACascata).toBe(true);
  expect(resultado).toBeNull();
  expect(await fichasCom("+5511944009921", "p9921@exemplo.com")).toEqual([]);
});

it("corrida com a cascata aberta: a gravação do pedido espera o commit e grava suprimida", async () => {
  const { contato } = await pessoaComPedido(9931, "+5511944009931", "p9931@exemplo.com");
  const { resultado, esperouACascata } = await comCascataAberta(contato, (c) =>
    c
      .query(
        // Sem telefone nem e-mail no aviso: quem segura é a trava do contato, não a marca.
        `select public.fn_yampi_gravar_pedido($1, '9932', $2, null, null, $3,
           '{"status":"pending","total_cents":100,"currency":"BRL","ordered_at":"2026-01-01T00:00:00Z"}',
           '{"customer_external_id":"9931","payload":{"x":1},"tracking_code":"BR9932SP"}') r`,
        [ORG, ONTEM.toISOString(), contato],
      )
      .then((r) => r.rows[0].r as { pessoal: boolean }),
  );
  expect(esperouACascata).toBe(true);
  expect(resultado.pessoal).toBe(false);
  expect(await pedidoYampi("9932")).toEqual([SUPRIMIDO]);
});

/** O pid da conexão, lido ANTES de ela ficar ocupada (o cliente enfileira as consultas). */
async function pidDe(c: pg.Client): Promise<number> {
  const { rows } = await c.query("select pg_backend_pid() pid");
  return rows[0].pid as number;
}

/** Espera até a conexão de `pid` estar parada esperando uma trava. */
async function esperandoTrava(pid: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const { rows: r } = await pool.query("select wait_event_type from pg_stat_activity where pid = $1", [pid]);
    if (r[0]?.wait_event_type === "Lock") return;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error("a conexão não chegou a esperar a trava");
}

it("o worker já com a trava quando a cascata chega: a cascata espera e o pedido sai limpo, sem deadlock", async () => {
  const { contato } = await pessoaComPedido(9941, "+5511944009941", "p9941@exemplo.com");
  const [worker, cascata] = [await conexao(), await conexao()];
  const pidDaCascata = await pidDe(cascata);
  try {
    await worker.query("begin");
    await worker.query(
      `select public.fn_yampi_gravar_pedido($1, '9942', null, '+5511944009941', null, $2,
         '{"status":"pending","total_cents":100,"currency":"BRL","ordered_at":"2026-01-01T00:00:00Z"}',
         '{"customer_external_id":"9941","tracking_code":"BR9942SP"}')`,
      [ORG, contato],
    );
    const anonimizar = cascata.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [ORG, contato]);
    await esperandoTrava(pidDaCascata);
    await worker.query("commit");
    await anonimizar;
  } finally {
    await worker.end();
    await cascata.end();
  }
  expect(await pedidoYampi("9942")).toEqual([ANONIMIZADO]);
});

it("pedido de ficha absorvida enquanto a sobrevivente é anonimizada: as travas na ordem da cascata, sem deadlock", async () => {
  const { contato: absorvida } = await pessoaComPedido(9961, "+5511944009961", "p9961@exemplo.com");
  const { rows } = await pool.query(
    "insert into contacts (organization_id, name, phone_number) values ($1, 'Sobrevivente 9961', '+5511944009962') returning id",
    [ORG],
  );
  const sobrevivente = rows[0].id as string;
  await pool.query("update contacts set is_merged_into = $2, merged_at = now() where id = $1", [absorvida, sobrevivente]);

  const [cascata, worker] = [await conexao(), await conexao()];
  const pidDoWorker = await pidDe(worker);
  const erros: string[] = [];
  try {
    // A cascata da sobrevivente: a trava da ficha, a da organização (na virada) e,
    // depois, a da absorvida (a recursão) — nessa ordem.
    await cascata.query("begin");
    await cascata.query("select public.fn_service_lock($1, $2)", [ORG, sobrevivente]);
    await cascata.query("update contacts set is_anonymized = true, anonymized_at = now() where id = $1", [sobrevivente]);
    const gravar = worker
      .query(
        `select public.fn_yampi_gravar_pedido($1, '9963', null, null, null, $2,
           '{"status":"pending","total_cents":100,"currency":"BRL","ordered_at":"2026-01-01T00:00:00Z"}',
           '{"customer_external_id":"9961"}')`,
        [ORG, absorvida],
      )
      .catch((e: Error) => erros.push(e.message));
    await esperandoTrava(pidDoWorker);
    await cascata.query("select public.fn_service_lock($1, $2)", [ORG, absorvida]).catch((e: Error) => erros.push(e.message));
    await cascata.query("commit").catch((e: Error) => erros.push(e.message));
    await gravar;
  } finally {
    await cascata.end();
    await worker.end();
  }
  expect(erros).toEqual([]);
});
