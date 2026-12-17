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
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/lgpd/repository", () => ({
  createLgpdRequest: h.criarPedido,
  findContactByExternalId: async () => null,
}));
vi.mock("@/lib/audit", () => ({ audit: h.auditoria }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { POST } from "./route";

const ORG = "cccccccc-0000-4000-8000-000000000001";
const SEGUNDO = "segredo-do-webhook-nuvemshop";
const LOJA = 123;

interface Mundo {
  /** O insert do ponteiro encontra duplicata (o índice recusou). */
  duplicado: boolean;
  /** O status da linha existente que o teste devolve na releitura do 23505. */
  statusExistente: string;
  /** createLgpdRequest recusa (rede/banco fora). */
  pedidoFalha: boolean;
}
let m: Mundo;

function responder(c: Cadeia): Resposta {
  if (c.tabela === "webhook_events_log") {
    const op = operacao(c);
    if (op === "insert")
      return m.duplicado
        ? { error: { code: "23505", message: "duplicate key" } }
        : { data: { id: "linha-1" } };
    if (op === "select") return { data: { id: "linha-1", status: m.statusExistente } };
    return { data: null };
  }
  if (c.tabela === "tenant_integrations") {
    return { data: { id: "int-1", organization_id: ORG, webhook_secret_encrypted: "cript" } };
  }
  return {};
}

const corpo = (cliente = 456, eventoId: string | null = "evt-1") =>
  JSON.stringify({
    store_id: LOJA,
    ...(eventoId ? { event_id: eventoId } : {}),
    customer: { id: cliente, email: "titular@daloja.com.br" },
    orders_requested: [1, 2],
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
const emits = () => h.banco.rpcs.filter((r) => r.nome === "emit_event");

beforeEach(() => {
  vi.clearAllMocks();
  m = { duplicado: false, statusExistente: "received", pedidoFalha: false };
  h.criarPedido.mockResolvedValue({ id: "req-1", due_at: "2027-01-30" });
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
      payload: { webhook_log_id: "linha-1", store_id: String(LOJA) },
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

  it("⭐ reentrega de linha já `processed`: 200 idempotente e NENHUM pedido novo (L-05: apagar dados duas vezes não)", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";

    const res = await pedido();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ data: { received: true, idempotent: true } });
    expect(h.criarPedido).not.toHaveBeenCalled();
    expect(emits()).toEqual([]);
    expect(updates()).toEqual([]);
  });

  it("⭐ reentrega de linha aberta (`received` — o emit anterior morreu): refaz na MESMA linha, sem segundo insert", async () => {
    m.duplicado = true;
    m.statusExistente = "received";

    const res = await pedido();

    expect(res.status).toBe(200);
    expect(daTabela("webhook_events_log", "insert")).toHaveLength(1);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      payload: { webhook_log_id: "linha-1" },
    });
    expect(emits()).toHaveLength(1);
    expect(argumentos(updates()[0]!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("pedido LGPD falhou: linha `error` com o motivo e 500 — a reentrega reprocessa em vez de ack falso", async () => {
    m.pedidoFalha = true;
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
    await pedido(corpo(456, null));
    const chavePrimeira = gravado()!.external_id as string;
    expect(chavePrimeira).not.toContain("evt-");

    await pedido(corpo(456, null));
    expect(gravado()!.external_id).toBe(chavePrimeira);

    m.duplicado = false; // segunda loja, segundo titular: o ponteiro nasce de novo
    await pedido(corpo(789, null));
    expect(gravado()!.external_id).not.toBe(chavePrimeira);
  });
});
