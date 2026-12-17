import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  argumentos,
  bancoFalso,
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
  duplicado: boolean;
  statusExistente: string;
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

const corpo = (opcoes: { cliente?: number; pedidoId?: number | null } = {}) =>
  JSON.stringify({
    store_id: LOJA,
    customer: { id: opcoes.cliente ?? 456, email: "titular@daloja.com.br" },
    ...(opcoes.pedidoId !== undefined && opcoes.pedidoId !== null
      ? { data_request: { id: opcoes.pedidoId } }
      : {}),
  });

const pedido = (corpoTexto = corpo()) =>
  POST(
    new NextRequest("http://localhost/api/v1/webhooks/nuvemshop/customer-data-request", {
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

beforeEach(() => {
  vi.clearAllMocks();
  m = { duplicado: false, statusExistente: "received" };
  h.criarPedido.mockResolvedValue({ id: "req-1", due_at: "2027-01-15" });
  h.banco = bancoFalso(responder, (nome) => (nome === "fn_decrypt_oauth" ? { data: SEGUNDO } : { data: "ev-1" }));
});

describe("webhook LGPD customer/data_request do Nuvemshop", () => {
  it("⭐ com data_request.id: a chave externa é a da PLATAFORMA — pedido novo do mesmo titular tem chave nova", async () => {
    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(200);
    expect(gravado()!.external_id).toBe(`customer/data_request:${LOJA}:777`);

    // Meses depois, o titular pede de novo: data_request.id novo → NÃO é
    // reentrega do primeiro, tem que criar pedido novo.
    const outroCorpo = corpo({ pedidoId: 999 });
    await pedido(outroCorpo);
    expect(gravado()!.external_id).toBe(`customer/data_request:${LOJA}:999`);
  });

  it("sem data_request.id (corpo antigo): chave derivada estável por titular", async () => {
    await pedido(corpo({ cliente: 456 }));
    const chavePrimeira = gravado()!.external_id as string;
    expect(chavePrimeira).toMatch(/^[0-9a-f]{32}$/);

    await pedido(corpo({ cliente: 456 }));
    expect(gravado()!.external_id).toBe(chavePrimeira);
  });

  it("⭐ reentrega de linha já `processed`: 200 idempotente, sem pedido novo", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";

    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ data: { received: true, idempotent: true } });
    expect(h.criarPedido).not.toHaveBeenCalled();
    expect(updates()).toEqual([]);
  });

  it("fluxo válido: pedido criado com webhook_log_id da linha e fechada `processed`", async () => {
    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(200);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      requestType: "data_request",
      slaDays: 7,
      payload: { webhook_log_id: "linha-1", delivery: { method: "email", address: "titular@daloja.com.br" } },
    });
    expect(argumentos(updates()[0]!, "update")?.[0]).toMatchObject({ status: "processed" });
  });
});
