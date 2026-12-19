import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  argumentos,
  bancoFalso,
  filtros,
  operacao,
  type BancoFalso,
  type Cadeia,
  type Resposta,
} from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  banco: undefined as unknown as BancoFalso,
  auditoria: vi.fn(),
  criarPedido: vi.fn(),
  acharContato: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/lgpd/repository", () => ({
  createLgpdRequest: h.criarPedido,
  findContactByExternalId: h.acharContato,
}));
vi.mock("@/lib/audit", () => ({ audit: h.auditoria }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { POST } from "./route";

const ORG = "cccccccc-0000-4000-8000-000000000001";
const SEGUNDO = "segredo-do-webhook-nuvemshop";
const LOJA = 123;
/** JANELA_REENTREGA_MS (72h) e GRACA_EM_ANDAMENTO_MS (2min) do ponteiro. */
const JANELA_MS = 72 * 60 * 60 * 1000;
const GRACA_MS = 2 * 60 * 1000;
const atrasei = (ms: number) => new Date(Date.now() - ms).toISOString();

interface Mundo {
  /** O insert do ponteiro encontra duplicata (o índice recusou). */
  duplicado: boolean;
  /** A linha existente que a releitura do 23505 devolve. */
  statusExistente: string;
  processadoEm: string | null;
  recebidoEm: string | null;
  /** O UPDATE condicional (reivindicação) venceu (count 1) ou perdeu (0). */
  claimVence: boolean;
}
let m: Mundo;

function responder(c: Cadeia): Resposta {
  if (c.tabela === "webhook_events_log") {
    const op = operacao(c);
    if (op === "insert")
      return m.duplicado
        ? { error: { code: "23505", message: "duplicate key" } }
        : { data: { id: "linha-1" } };
    if (op === "select")
      return {
        data: {
          id: "linha-1",
          status: m.statusExistente,
          processed_at: m.processadoEm,
          received_at: m.recebidoEm,
        },
      };
    if (op === "update") {
      // Só a reivindicação espera `count` — o fechar ponteiro não passa opções.
      if (argumentos(c, "update")?.[1] !== undefined) return { count: m.claimVence ? 1 : 0 };
      return { data: null };
    }
    return { data: null };
  }
  if (c.tabela === "tenant_integrations") {
    return { data: { id: "int-1", organization_id: ORG, webhook_secret_encrypted: "cript" } };
  }
  return {};
}

const corpo = (
  opcoes: { cliente?: number; eventoId?: string | null; lancamento?: number } = { eventoId: "evt-1" },
) =>
  JSON.stringify({
    store_id: LOJA,
    ...(opcoes.eventoId !== undefined && opcoes.eventoId !== null
      ? { event_id: opcoes.eventoId }
      : {}),
    ...(opcoes.lancamento !== undefined ? { event_launch_ts: opcoes.lancamento } : {}),
    customer: { id: opcoes.cliente ?? 456, email: "titular@daloja.com.br" },
    // Nome do campo na documentação da Nuvemshop para `customers/redact`
    // (resources/webhook, "Required Webhooks"). O `orders_requested` é do
    // `customers/data_request`.
    orders_to_redact: [213, 3415, 21515],
  });

const pedido = (corpoTexto = corpo()) =>
  POST(
    new NextRequest("http://localhost/api/v1/webhooks/nuvemshop/customer-redact", {
      method: "POST",
      body: corpoTexto,
      headers: {
        "x-linkedstore-hmac-sha256": createHmac("sha256", SEGUNDO).update(corpoTexto).digest("hex"),
      },
    }),
  );

const daTabela = (tabela: string, op: string) =>
  h.banco.cadeias.filter((c) => c.tabela === tabela && operacao(c) === op);
const gravado = () => argumentos(daTabela("webhook_events_log", "insert").at(-1)!, "insert")?.[0] as
  | Record<string, unknown>
  | undefined;
const updates = () => daTabela("webhook_events_log", "update");
const reivindicacoes = () =>
  updates().filter((c) => argumentos(c, "update")?.[1] !== undefined);
const emits = () => h.banco.rpcs.filter((r) => r.nome === "emit_event");

beforeEach(() => {
  vi.clearAllMocks();
  m = {
    duplicado: false,
    statusExistente: "received",
    processadoEm: null,
    recebidoEm: null,
    claimVence: true,
  };
  h.criarPedido.mockResolvedValue({ id: "req-1", due_at: "2027-01-30" });
  h.acharContato.mockResolvedValue(null);
  h.banco = bancoFalso(responder, (nome) => (nome === "fn_decrypt_oauth" ? { data: SEGUNDO } : { data: "ev-1" }));
});

describe("webhook LGPD customer/redact do Nuvemshop", () => {
  it("⭐ válido: ponteiro criado, pedido LGPD criado UMA vez, sinal emitido e linha fechada `processed`", async () => {
    const res = await pedido();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ data: { received: true, request_id: "req-1" } });

    expect(gravado()).toMatchObject({
      organization_id: ORG,
      provider: "nuvemshop",
      event_type: "customer/redact",
      external_id: "evt-1",
      valid_signature: true,
      status: "received",
    });
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      organizationId: ORG,
      requestType: "redact",
      externalCustomerId: "456",
      payload: {
        webhook_log_id: "linha-1",
        store_id: String(LOJA),
        orders_to_redact: [213, 3415, 21515],
      },
    });
    expect(emits()).toHaveLength(1);
    expect(emits()[0]!.args).toMatchObject({
      p_event_type: "lgpd.redact_received",
      p_entity_kind: "lgpd_request",
      p_entity_id: "req-1",
    });
    expect(argumentos(updates()[0]!, "update")?.[0]).toEqual({
      status: "processed",
      processed_at: expect.any(String),
      error_message: null,
    });
    expect(filtros(updates()[0]!)).toEqual([
      ["eq", "organization_id", ORG],
      ["eq", "id", "linha-1"],
    ]);
    expect(h.auditoria).toHaveBeenCalledWith(
      expect.objectContaining({ action: "lgpd.redact_received", organizationId: ORG }),
    );
  });

  it("⭐ reentrega de linha `processed` dentro da janela: 200 idempotente e NENHUM pedido novo (L-05: apagar dados duas vezes não)", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";
    m.processadoEm = atrasei(60 * 60 * 1000); // 1h atrás — janela é de 72h

    const res = await pedido();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ data: { received: true, idempotent: true } });
    expect(h.criarPedido).not.toHaveBeenCalled();
    expect(emits()).toEqual([]);
    expect(updates()).toEqual([]);
  });

  it("⭐ reentrega de linha `processed` FORA da janela: reivindica a MESMA linha (nenhum insert novo) e abre ciclo novo — pedido novo é legítimo", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";
    m.processadoEm = atrasei(JANELA_MS + 60 * 60 * 1000); // 73h atrás

    const res = await pedido();

    expect(res.status).toBe(200);
    expect(daTabela("webhook_events_log", "insert")).toHaveLength(1);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      payload: { webhook_log_id: "linha-1" },
    });

    const reivindicacao = reivindicacoes()[0]!;
    expect(argumentos(reivindicacao, "update")?.[0]).toEqual({
      status: "received",
      received_at: expect.any(String),
      processed_at: null,
      error_message: null,
    });
    expect(filtros(reivindicacao)).toEqual([
      ["eq", "organization_id", ORG],
      ["eq", "id", "linha-1"],
      ["eq", "status", "processed"],
      ["or", expect.stringMatching(/^processed_at\.is\.null,processed_at\.lt\./)],
    ]);
    expect(emits()).toHaveLength(1);
    expect(argumentos(updates().at(-1)!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("⭐ reentrega de linha `received` fresca (a anterior está EM ANDAMENTO): 503 sem refazer — um 200 encerraria as tentativas do Nuvemshop", async () => {
    m.duplicado = true;
    m.statusExistente = "received";
    m.recebidoEm = atrasei(5_000); // 5s atrás — graça é de 2min

    const res = await pedido();

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: { code: "unavailable", message: "lgpd_delivery_in_progress" },
    });
    expect(h.criarPedido).not.toHaveBeenCalled();
    expect(emits()).toEqual([]);
    // Sem refrescar o carimbo: a graça conta da reivindicação, então uma
    // entrega que caiu é retomada passados 2min mesmo com tentativas seguidas.
    expect(updates()).toEqual([]);
  });

  it("⭐ a anterior em curso FALHA depois do 503: a tentativa seguinte reivindica a linha `error` e cria o pedido", async () => {
    m.duplicado = true;
    m.statusExistente = "received";
    m.recebidoEm = atrasei(5_000);
    expect((await pedido()).status).toBe(503);
    expect(h.criarPedido).not.toHaveBeenCalled();

    // A primeira entrega fechou a linha como `error`; o Nuvemshop, que não
    // recebeu 200, tenta de novo.
    m.statusExistente = "error";
    m.processadoEm = atrasei(1_000);
    const res = await pedido();

    expect(res.status).toBe(200);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(filtros(reivindicacoes()[0]!)).toContainEqual(["eq", "status", "error"]);
    expect(argumentos(updates().at(-1)!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("⭐ reentrega de linha `received` velha (a anterior morreu — crash): reivindica e refaz na MESMA linha, sem segundo insert", async () => {
    m.duplicado = true;
    m.statusExistente = "received";
    m.recebidoEm = atrasei(GRACA_MS + 60_000); // passou a graça de 2min

    const res = await pedido();

    expect(res.status).toBe(200);
    expect(daTabela("webhook_events_log", "insert")).toHaveLength(1);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      payload: { webhook_log_id: "linha-1" },
    });
    expect(filtros(reivindicacoes()[0]!)).toEqual([
      ["eq", "organization_id", ORG],
      ["eq", "id", "linha-1"],
      ["eq", "status", "received"],
      ["or", expect.stringMatching(/^received_at\.is\.null,received_at\.lt\./)],
    ]);
    expect(emits()).toHaveLength(1);
    expect(argumentos(updates().at(-1)!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("reivindicação perdida (count 0 — outra entrega venceu o CAS e está em curso): 503 sem refazer", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";
    m.processadoEm = atrasei(JANELA_MS + 60 * 60 * 1000);
    m.claimVence = false;

    const res = await pedido();

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: { code: "unavailable", message: "lgpd_delivery_in_progress" },
    });
    expect(h.criarPedido).not.toHaveBeenCalled();
    expect(emits()).toEqual([]);
  });

  it("linha `error`: a gravação anterior falhou — reivindica e refaz na mesma linha", async () => {
    m.duplicado = true;
    m.statusExistente = "error";

    const res = await pedido();

    expect(res.status).toBe(200);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(filtros(reivindicacoes()[0]!)).toContainEqual(["eq", "status", "error"]);
    expect(argumentos(updates().at(-1)!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("pedido LGPD falhou: linha `error` com o motivo e 500 — a reentrega reprocessa em vez de ack falso", async () => {
    h.criarPedido.mockRejectedValue(new TypeError("boom"));

    const res = await pedido();

    expect(res.status).toBe(500);
    expect(argumentos(updates()[0]!, "update")?.[0]).toMatchObject({
      status: "error",
      error_message: "lgpd_request_create_failed",
    });
    expect(emits()).toEqual([]);
  });

  it("assinatura inválida: 401 e nada gravado", async () => {
    const corpoTexto = corpo();
    const res = await POST(
      new NextRequest("http://localhost/api/v1/webhooks/nuvemshop/customer-redact", {
        method: "POST",
        body: corpoTexto,
        headers: { "x-linkedstore-hmac-sha256": "00".repeat(32) },
      }),
    );

    expect(res.status).toBe(401);
    expect(h.banco.cadeias.filter((c) => c.tabela === "webhook_events_log")).toEqual([]);
  });

  it("sem event_id: a chave externa é estável por titular — a mesma entrega repete a chave, titular diferente muda a chave", async () => {
    await pedido(corpo({ cliente: 456, eventoId: null }));
    const chavePrimeira = gravado()!.external_id as string;
    expect(chavePrimeira).toMatch(/^[0-9a-f]{32}$/);

    await pedido(corpo({ cliente: 456, eventoId: null }));
    expect(gravado()!.external_id).toBe(chavePrimeira);

    m.duplicado = false; // segunda loja, segundo titular: o ponteiro nasce de novo
    await pedido(corpo({ cliente: 789, eventoId: null }));
    expect(gravado()!.external_id).not.toBe(chavePrimeira);
  });

  it("com event_launch_ts: o lançamento entra na chave — cada evento lançado é uma entrega própria", async () => {
    await pedido(corpo({ lancamento: 1730000000 }));
    expect(gravado()!.external_id).toBe(`customer/redact:${LOJA}:456:1730000000`);

    m.duplicado = false;
    await pedido(corpo({ lancamento: 1740000000 }));
    expect(gravado()!.external_id).toBe(`customer/redact:${LOJA}:456:1740000000`);
  });
});

describe("minimização: o pedido de exclusão não guarda o contato do titular", () => {
  const corpoCompleto = (cliente: Record<string, unknown>) =>
    JSON.stringify({ store_id: LOJA, event_id: "evt-min", customer: cliente, orders_to_redact: [] });
  const TITULAR = {
    id: 456,
    email: "titular@daloja.com.br",
    phone: "+55 (11) 98888-7777",
    identification: "123.456.789-09",
  };
  const payloadGravado = () =>
    (h.criarPedido.mock.calls[0]![0] as { payload: Record<string, unknown> }).payload;

  it.each([
    ["achado", { id: "contato-1" }],
    ["não achado", null],
  ])("⭐ contato %s: o payload guarda só o id, nunca e-mail, telefone nem documento", async (_caso, contato) => {
    h.acharContato.mockResolvedValue(contato);

    expect((await pedido(corpoCompleto(TITULAR))).status).toBe(200);

    expect(h.acharContato).toHaveBeenCalledWith(ORG, "456", TITULAR.email);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({ contactId: contato?.id ?? null });
    expect(payloadGravado().customer).toEqual({ id: 456 });
    const texto = JSON.stringify(payloadGravado());
    for (const dado of [TITULAR.email, "98888", TITULAR.identification]) expect(texto).not.toContain(dado);
  });

  it("guarda QUAIS identificadores vieram além do id, sem o valor deles", async () => {
    h.acharContato.mockResolvedValue(null);
    await pedido(corpoCompleto(TITULAR));
    expect(payloadGravado().identificadores_alem_do_id).toEqual(["email", "telefone"]);
  });

  it("só o id: nenhum identificador além dele", async () => {
    h.acharContato.mockResolvedValue(null);
    await pedido(corpoCompleto({ id: 456 }));
    expect(payloadGravado().identificadores_alem_do_id).toEqual([]);
  });

  it("sem id na loja: a busca não muda (só por id) e o customer fica nulo", async () => {
    await pedido(corpoCompleto({ email: TITULAR.email, phone: TITULAR.phone, identification: TITULAR.identification }));

    expect(h.acharContato).not.toHaveBeenCalled();
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({ contactId: null, externalCustomerId: null });
    expect(payloadGravado().customer).toBeNull();
  });
});
