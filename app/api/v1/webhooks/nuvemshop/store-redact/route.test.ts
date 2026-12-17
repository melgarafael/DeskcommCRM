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
vi.mock("@/lib/lgpd/repository", () => ({ createLgpdRequest: h.criarPedido }));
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
  if (c.tabela === "contacts") {
    return { data: null, count: 3 };
  }
  return {};
}

const corpo = () => JSON.stringify({ store_id: LOJA, store_name: "Loja do Zé" });

const pedido = () =>
  POST(
    new NextRequest("http://localhost/api/v1/webhooks/nuvemshop/store-redact", {
      method: "POST",
      body: corpo(),
      headers: {
        "x-linkedstore-hmac-sha256": createHmac("sha256", SEGUNDO).update(corpo()).digest("hex"),
      },
    }),
  );

const daTabela = (tabela: string, op: string) =>
  h.banco.cadeias.filter((c) => c.tabela === tabela && operacao(c) === op);
const gravado = () => argumentos(daTabela("webhook_events_log", "insert")[0]!, "insert")?.[0] as
  | Record<string, unknown>
  | undefined;
const updates = () => daTabela("webhook_events_log", "update");
const emits = () => h.banco.rpcs.filter((r) => r.nome === "emit_event");

beforeEach(() => {
  vi.clearAllMocks();
  m = { duplicado: false, statusExistente: "received" };
  h.criarPedido.mockResolvedValue({ id: "req-1", due_at: "2027-01-30" });
  h.banco = bancoFalso(responder, (nome) => (nome === "fn_decrypt_oauth" ? { data: SEGUNDO } : { data: "ev-1" }));
});

describe("webhook LGPD store/redact do Nuvemshop", () => {
  it("⭐ válido: pedido tenant (emergency) criado, sinal emitido e linha fechada `processed`", async () => {
    const res = await pedido();

    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({
      organization_id: ORG,
      provider: "nuvemshop",
      event_type: "store/redact",
      status: "received",
    });
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      requestType: "store_redact",
      emergency: true,
      scope: "tenant",
      payload: { webhook_log_id: "linha-1", expected_contacts_count: 3 },
    });
    expect(emits()).toHaveLength(1);
    expect(emits()[0]!.args).toMatchObject({ p_event_type: "lgpd.redact_received" });
    expect(argumentos(updates()[0]!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("⭐ reentrega de linha já `processed`: 200 idempotente e NENHUM pedido tenant novo", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";

    const res = await pedido();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ data: { received: true, idempotent: true } });
    expect(h.criarPedido).not.toHaveBeenCalled();
    expect(emits()).toEqual([]);
    expect(updates()).toEqual([]);
  });

  it("reentrega de linha aberta: refaz na MESMA linha, sem segundo insert", async () => {
    m.duplicado = true;
    m.statusExistente = "received";

    const res = await pedido();

    expect(res.status).toBe(200);
    expect(daTabela("webhook_events_log", "insert")).toHaveLength(1);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      payload: { webhook_log_id: "linha-1" },
    });
  });
});
