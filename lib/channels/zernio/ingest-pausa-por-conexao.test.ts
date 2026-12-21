/**
 * #6779 — a opção POR CONEXÃO de não pausar a IA antes da primeira resposta do
 * contato (prospecção externa no Instagram/Zernio).
 *
 * O que este arquivo prende:
 *
 *   1. opção LIGADA + `last_inbound_at` nulo → NÃO chama
 *      `pausarIaPorAtendimentoManual` e loga o motivo nomeado (conversa
 *      existente e conversa nova);
 *   2. opção LIGADA + `last_inbound_at` preenchido → pausa como hoje;
 *   3. opção AUSENTE ou `false` (ou `"true"` string) → pausa como hoje;
 *   4. falha de leitura da conexão ou da conversa → pausa (fail-closed);
 *   5. a opção lida é a da conexão DA MENSAGEM: outra conexão da mesma
 *      organização com a opção ligada não dispensa a pausa;
 *   6. a dispensa sobe no resultado (`pausaPulada`), que é o corpo arquivado
 *      do webhook — o rastro de por que a IA falou depois de uma pessoa.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";
import {
  MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA,
  NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY,
} from "@/lib/channels/pausa-antes-da-primeira-resposta";

const ops: { tabela: string; op: string; payload?: unknown }[] = [];
let conversaExistente: { id: string; contact_id: string } | null = null;
let metadataDoCanal: unknown = null;
/** Outra conexão da MESMA organização (item 5). */
let metadataDeOutraConexao: unknown = null;
let erroCanal: { message: string } | null = null;
let erroConversa: { message: string } | null = null;
let lastInboundAt: string | null = null;
let insertDuplicado = false;

function building(tabela: string, op: string, payload?: unknown): Record<string, unknown> {
  let projection = "";
  const filtros: Record<string, unknown> = {};
  const b: Record<string, unknown> = {
    select: (cols?: unknown) => {
      if (typeof cols === "string") projection = cols;
      return b;
    },
    eq: (coluna: string, valor: unknown) => {
      filtros[coluna] = valor;
      return b;
    },
    in: () => b,
    gte: () => b,
    is: () => b,
    not: () => b,
    order: () => b,
    limit: () => b,
    update: (p: unknown) => building(tabela, "update", p),
    insert: (p: unknown) => building(tabela, "insert", p),
    single: async () => maybeSingle(),
    maybeSingle: async () => maybeSingle(),
    then: (ok?: (v: unknown) => unknown, falhou?: (e: unknown) => unknown) =>
      Promise.resolve(resolveThenable()).then(ok, falhou),
  };

  async function maybeSingle() {
    if (tabela === "conversations" && op === "select") {
      if (projection.includes("last_inbound_at")) {
        if (erroConversa) return { data: null, error: erroConversa };
        return { data: { last_inbound_at: lastInboundAt }, error: null };
      }
      return { data: conversaExistente, error: null };
    }
    if (tabela === "channel_sessions" && op === "select") {
      if (erroCanal) return { data: null, error: erroCanal };
      // O dublê respeita os `.eq(...)`: a OUTRA conexão da org vem primeiro, e só
      // o filtro pela conexão da mensagem chega à `sess-1` (item 5).
      const linhas: Record<string, unknown>[] = [
        { id: "sess-outra", organization_id: "org-1", metadata: metadataDeOutraConexao },
        { id: "sess-1", organization_id: "org-1", metadata: metadataDoCanal },
      ];
      const achada = linhas.find((l) => Object.entries(filtros).every(([c, v]) => l[c] === v));
      return { data: achada ? { metadata: achada.metadata } : null, error: null };
    }
    if (tabela === "messages" && op === "insert") {
      if (insertDuplicado) return { data: null, error: { code: "23505", message: "duplicate key" } };
      return { data: { id: "msg-1" }, error: null };
    }
    if (tabela === "contacts" && op === "select") return { data: null, error: null };
    return { data: null, error: null };
  }

  function resolveThenable() {
    return { data: [], error: null };
  }

  return b;
}

const admin = {
  rpc: async (nome: string) => ({
    data:
      nome === "fn_upsert_wa_contact"
        ? "contact-1"
        : nome === "fn_upsert_wa_conversation"
          ? "conv-1"
          : null,
    error: null,
  }),
  from: (tabela: string) => ({
    select: (cols?: unknown) => {
      ops.push({ tabela, op: "select", payload: cols });
      const b = building(tabela, "select");
      return (b.select as (c?: unknown) => unknown)(cols) as Record<string, unknown>;
    },
    insert: (payload: unknown) => {
      ops.push({ tabela, op: "insert", payload });
      return building(tabela, "insert", payload);
    },
    update: (payload: unknown) => {
      ops.push({ tabela, op: "update", payload });
      return building(tabela, "update", payload);
    },
  }),
} as never;

vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels/zernio/credentials")>()),
  resolveZernioCreds: vi.fn(),
}));
vi.mock("@/lib/escalacao/atendimento-manual", async (orig) => ({
  ...(await orig<typeof import("@/lib/escalacao/atendimento-manual")>()),
  pausarIaPorAtendimentoManual: vi.fn(async () => true),
}));
vi.mock("@/lib/campanhas/transmissao", async (orig) => ({
  ...(await orig<typeof import("@/lib/campanhas/transmissao")>()),
  ecoDaTransmissao: vi.fn(async () => null),
  ligarEcoAoDestinatario: vi.fn(async () => undefined),
}));

import { ingestZernioInbound } from "@/lib/channels/zernio/ingest";
import { pausarIaPorAtendimentoManual } from "@/lib/escalacao/atendimento-manual";

const ENTRADA = { organizationId: "org-1", channelSessionId: "sess-1" };

const saidaPeloCelular = (message: Record<string, unknown> = {}) => ({
  id: "evt_1",
  event: "message.sent",
  account: { id: "acc_1" },
  conversation: { participantId: "5511912345678" },
  message: {
    id: "m_1",
    conversationId: "6ad297966c6c507b49d606a1",
    platform: "whatsapp",
    platformMessageId: "wamid.HBgMNTUxMTkxMjM0NTY3OA",
    direction: "outgoing",
    text: "Oi! Já vejo o seu horário",
    attachments: [],
    sender: { id: "acc_1", name: "Clínica Exemplo" },
    sentAt: "2026-12-21T13:16:00.000Z",
    ...message,
  },
});

const pausa = () => vi.mocked(pausarIaPorAtendimentoManual);
const mexeuNoSilencio = () =>
  ops.some(
    (o) =>
      o.tabela === "conversations" &&
      o.op === "update" &&
      JSON.stringify(o.payload ?? null).includes("bot_silenced_until"),
  );
let infoSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

const LIGADA = { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: true };

beforeEach(() => {
  ops.length = 0;
  conversaExistente = { id: "conv-antiga", contact_id: "contact-antigo" };
  metadataDoCanal = null;
  metadataDeOutraConexao = null;
  erroCanal = null;
  erroConversa = null;
  lastInboundAt = null;
  insertDuplicado = false;
  pausa().mockClear();
  infoSpy = vi.spyOn(logger, "info").mockImplementation(() => undefined);
  warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  infoSpy.mockRestore();
  warnSpy.mockRestore();
});

describe("conversa que JÁ EXISTE", () => {
  it("⭐ opção LIGADA e contato sem resposta → NÃO pausa, e loga o motivo nomeado", async () => {
    metadataDoCanal = LIGADA;
    lastInboundAt = null;
    const r = await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(r.status).toBe("ingested");
    expect(r.pausaPulada).toBe(MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA);
    expect(pausa()).not.toHaveBeenCalled();
    expect(mexeuNoSilencio()).toBe(false);
    expect(infoSpy).toHaveBeenCalledWith(
      expect.stringContaining("pausa da IA dispensada"),
      expect.objectContaining({
        channel_session_id: "sess-1",
        conversation_id: "conv-antiga",
        motivo: MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA,
      }),
    );
  });

  it("opção LIGADA mas o contato JÁ respondeu (`last_inbound_at` preenchido) → pausa como hoje", async () => {
    metadataDoCanal = LIGADA;
    lastInboundAt = "2026-12-21T12:00:00.000Z";
    const r = await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(r.pausaPulada).toBeUndefined();
    expect(pausa()).toHaveBeenCalledTimes(1);
    expect(pausa()).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ organizationId: "org-1", conversationId: "conv-antiga", canal: "zernio" }),
    );
  });

  it.each([
    ["ausente", {}],
    ["false", { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: false }],
    ["string 'true'", { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: "true" }],
    ["1", { [NAO_PAUSAR_ANTES_DA_PRIMEIRA_RESPOSTA_KEY]: 1 }],
  ])("opção %s → pausa como hoje", async (_caso, metadata) => {
    metadataDoCanal = metadata;
    lastInboundAt = null;
    await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(pausa()).toHaveBeenCalledTimes(1);
  });

  it("⭐ outra conexão da org LIGADA e a da mensagem não → pausa como hoje", async () => {
    metadataDeOutraConexao = LIGADA;
    metadataDoCanal = {};
    lastInboundAt = null;
    const r = await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(pausa()).toHaveBeenCalledTimes(1);
    expect(r.pausaPulada).toBeUndefined();
  });

  it("falha na leitura da conexão → pausa (fail-closed)", async () => {
    metadataDoCanal = LIGADA;
    erroCanal = { message: "banco fora" };
    await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(pausa()).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("falha na leitura da conversa → pausa (fail-closed)", async () => {
    metadataDoCanal = LIGADA;
    erroConversa = { message: "timeout" };
    await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(pausa()).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
  });
});

describe("conversa NOVA", () => {
  beforeEach(() => {
    conversaExistente = null;
  });

  it("⭐ opção LIGADA e contato sem resposta → NÃO pausa, e loga o motivo nomeado", async () => {
    metadataDoCanal = LIGADA;
    lastInboundAt = null;
    const r = await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(r.status).toBe("ingested");
    expect(r.pausaPulada).toBe(MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA);
    expect(pausa()).not.toHaveBeenCalled();
    expect(mexeuNoSilencio()).toBe(false);
    expect(infoSpy).toHaveBeenCalledWith(
      expect.stringContaining("pausa da IA dispensada"),
      expect.objectContaining({
        channel_session_id: "sess-1",
        conversation_id: "conv-1",
        motivo: MOTIVO_PAUSA_PULADA_CONEXAO_SEM_RESPOSTA,
      }),
    );
  });

  it("opção LIGADA mas o contato JÁ respondeu → pausa como hoje", async () => {
    metadataDoCanal = LIGADA;
    lastInboundAt = "2026-12-21T12:00:00.000Z";
    await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(pausa()).toHaveBeenCalledTimes(1);
    expect(pausa()).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ conversationId: "conv-1", canal: "zernio" }),
    );
  });

  it("⭐ outra conexão da org LIGADA e a da mensagem não → pausa como hoje", async () => {
    metadataDeOutraConexao = LIGADA;
    metadataDoCanal = {};
    const r = await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });

    expect(pausa()).toHaveBeenCalledTimes(1);
    expect(r.pausaPulada).toBeUndefined();
  });

  it("opção ausente → pausa como hoje", async () => {
    metadataDoCanal = {};
    await ingestZernioInbound(admin, { ...ENTRADA, payload: saidaPeloCelular() });
    expect(pausa()).toHaveBeenCalledTimes(1);
  });

  it("transmissão do provedor continua sem pausar mesmo com a opção ligada", async () => {
    metadataDoCanal = LIGADA;
    await ingestZernioInbound(admin, {
      ...ENTRADA,
      payload: saidaPeloCelular({ sentVia: "broadcast", broadcastId: "6ad297966c6c507b49d6069a" }),
    });
    expect(pausa()).not.toHaveBeenCalled();
  });
});
