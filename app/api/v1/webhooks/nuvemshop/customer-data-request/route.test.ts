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
/** JANELA_REENTREGA_MS (72h) e GRACA_EM_ANDAMENTO_MS (2min) do ponteiro. */
const JANELA_MS = 72 * 60 * 60 * 1000;
const GRACA_MS = 2 * 60 * 1000;
const atrasei = (ms: number) => new Date(Date.now() - ms).toISOString();

interface Mundo {
  duplicado: boolean;
  statusExistente: string;
  processadoEm: string | null;
  recebidoEm: string | null;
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
    // As organizações que tiveram a loja antes (`store_ids_anteriores`): nenhuma.
    if (c.passos.some((p) => p.metodo === "contains")) return { data: [] };
    return { data: { id: "int-1", organization_id: ORG, webhook_secret_encrypted: "cript" } };
  }
  return {};
}

const corpo = (opcoes: {
  cliente?: number;
  pedidoId?: number | null;
  lancamento?: number;
} = {}) =>
  JSON.stringify({
    store_id: LOJA,
    customer: { id: opcoes.cliente ?? 456, email: "titular@daloja.com.br" },
    ...(opcoes.pedidoId !== undefined && opcoes.pedidoId !== null
      ? { data_request: { id: opcoes.pedidoId } }
      : {}),
    ...(opcoes.lancamento !== undefined ? { event_launch_ts: opcoes.lancamento } : {}),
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
const reivindicacoes = () =>
  updates().filter((c) => argumentos(c, "update")?.[1] !== undefined);

beforeEach(() => {
  vi.clearAllMocks();
  m = {
    duplicado: false,
    statusExistente: "received",
    processadoEm: null,
    recebidoEm: null,
    claimVence: true,
  };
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

  it("sem data_request.id, com event_launch_ts: o lançamento entra na chave", async () => {
    await pedido(corpo({ lancamento: 1730000000 }));
    expect(gravado()!.external_id).toBe(`customer/data_request:${LOJA}:456:1730000000`);
  });

  it("⭐ reentrega de linha `processed` dentro da janela: 200 idempotente, sem pedido novo", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";
    m.processadoEm = atrasei(60 * 60 * 1000); // 1h atrás — janela é de 72h

    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ data: { received: true, idempotent: true } });
    expect(h.criarPedido).not.toHaveBeenCalled();
    expect(updates()).toEqual([]);
  });

  it("⭐ reentrega de linha `processed` FORA da janela: reivindica a MESMA linha e abre ciclo novo — pedido novo é legítimo", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";
    m.processadoEm = atrasei(JANELA_MS + 60 * 60 * 1000); // 73h atrás

    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(200);
    expect(daTabela("webhook_events_log", "insert")).toHaveLength(1);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(h.criarPedido.mock.calls[0]![0]).toMatchObject({
      payload: { webhook_log_id: "linha-1" },
    });
    expect(filtros(reivindicacoes()[0]!)).toEqual([
      ["eq", "organization_id", ORG],
      ["eq", "id", "linha-1"],
      ["eq", "status", "processed"],
      ["or", expect.stringMatching(/^processed_at\.is\.null,processed_at\.lt\./)],
    ]);
    expect(argumentos(updates().at(-1)!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("⭐ reentrega de linha `received` fresca (a anterior está EM ANDAMENTO): 503 sem refazer — um 200 encerraria as tentativas do Nuvemshop", async () => {
    m.duplicado = true;
    m.statusExistente = "received";
    m.recebidoEm = atrasei(5_000); // 5s atrás — graça é de 2min

    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: { code: "unavailable", message: "lgpd_delivery_in_progress" },
    });
    expect(h.criarPedido).not.toHaveBeenCalled();
    // Sem refrescar o carimbo: a graça conta da reivindicação, então uma
    // entrega que caiu é retomada passados 2min mesmo com tentativas seguidas.
    expect(updates()).toEqual([]);
  });

  it("⭐ a anterior em curso FALHA depois do 503: a tentativa seguinte reivindica a linha `error` e cria o pedido", async () => {
    m.duplicado = true;
    m.statusExistente = "received";
    m.recebidoEm = atrasei(5_000);
    expect((await pedido(corpo({ pedidoId: 777 }))).status).toBe(503);
    expect(h.criarPedido).not.toHaveBeenCalled();

    // A primeira entrega fechou a linha como `error`; o Nuvemshop, que não
    // recebeu 200, tenta de novo.
    m.statusExistente = "error";
    m.processadoEm = atrasei(1_000);
    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(200);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(filtros(reivindicacoes()[0]!)).toContainEqual(["eq", "status", "error"]);
    expect(argumentos(updates().at(-1)!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("⭐ reentrega de linha `received` velha (a anterior morreu — crash): reivindica e refaz na MESMA linha", async () => {
    m.duplicado = true;
    m.statusExistente = "received";
    m.recebidoEm = atrasei(GRACA_MS + 60_000); // passou a graça de 2min

    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(200);
    expect(daTabela("webhook_events_log", "insert")).toHaveLength(1);
    expect(h.criarPedido).toHaveBeenCalledTimes(1);
    expect(filtros(reivindicacoes()[0]!)).toEqual([
      ["eq", "organization_id", ORG],
      ["eq", "id", "linha-1"],
      ["eq", "status", "received"],
      ["or", expect.stringMatching(/^received_at\.is\.null,received_at\.lt\./)],
    ]);
    expect(argumentos(updates().at(-1)!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("reivindicação perdida (count 0 — outra entrega venceu o CAS e está em curso): 503 sem refazer", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";
    m.processadoEm = atrasei(JANELA_MS + 60 * 60 * 1000);
    m.claimVence = false;

    const res = await pedido(corpo({ pedidoId: 777 }));

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: { code: "unavailable", message: "lgpd_delivery_in_progress" },
    });
    expect(h.criarPedido).not.toHaveBeenCalled();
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
