import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({
  audit: async () => undefined,
}));
vi.mock("@/lib/escalacao/atendimento-manual", () => ({
  pausarIaPorAtendimentoManual: async () => true,
}));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({
  ehNumeroInternoDeAviso: async () => false,
  registrarMensagemIgnorada: async () => undefined,
}));
vi.mock("@/lib/escalacao/resposta-whatsapp-ao-caso", () => ({
  consumirRespostaDoSuporteNoWhatsApp: async () => false,
}));
vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefone: async () => null,
  encontrarContatoPorTelefoneComAnonimizacao: async () => null,
}));
vi.mock("@/lib/channels/marcar-conversa", () => ({
  marcarConversaComMensagem: async () => undefined,
}));
vi.mock("@/lib/channels/pos-entrada", () => ({
  aplicarEfeitosPosEntrada: async () => undefined,
  aplicarOptOutPendente: async () => undefined,
}));
vi.mock("@/lib/channels/meta/efeitos-da-entrada", () => ({
  reivindicarEfeitos: async () => "minha",
  concluirEfeitos: async () => undefined,
  marcaDosEfeitos: async () => "nenhuma",
}));

import { ingestMetaEcho, ingestMetaInbound } from "@/lib/channels/meta/ingest";
import {
  parseMetaWebhook,
  type InboundMessageEvent,
  type OutboundEchoEvent,
} from "@/lib/channels/meta/webhook";
import { logger } from "@/lib/logger";

type Linha = Record<string, unknown>;

const CITADA = "wamid.CITADA";

let mensagens: Linha[] = [];
let erroDaCitada: { message: string } | null = null;
let excecaoDaCitada: Error | null = null;
let buscasPelaCitada = 0;

function chain(tabela: string, op: string, payload?: unknown): Record<string, unknown> {
  const filtros: [string, unknown][] = [];
  let ordem: { coluna: string; asc: boolean } | null = null;
  let teto = Infinity;
  const lerMensagens = (): { data: Linha[]; error: { message: string } | null } => {
    if (filtros.some(([c]) => c === "external_id")) {
      buscasPelaCitada += 1;
      if (excecaoDaCitada) throw excecaoDaCitada;
      if (erroDaCitada) return { data: [], error: erroDaCitada };
    }
    const achadas = mensagens.filter((m) => filtros.every(([c, v]) => m[c] === v));
    if (ordem) {
      const { coluna, asc } = ordem;
      achadas.sort((a, b) => String(a[coluna]).localeCompare(String(b[coluna])) * (asc ? 1 : -1));
    }
    return { data: achadas.slice(0, teto), error: null };
  };
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "maybeSingle" || prop === "single") {
          return async () => {
            if (tabela === "channel_sessions" && op === "select") {
              return { data: { id: "sess-1", organization_id: "org-1" }, error: null };
            }
            if (tabela === "messages" && op === "select") {
              const { data, error } = lerMensagens();
              if (error) return { data: null, error };
              // Como o PostgREST: mais de uma linha é erro, não "a primeira".
              if (data.length > 1) return { data: null, error: { message: "multiple rows" } };
              return { data: data[0] ?? null, error: null };
            }
            if (tabela === "messages" && op === "insert") {
              mensagens.push({ id: "msg-nova", ...(payload as Linha) });
              return { data: { id: "msg-nova" }, error: null };
            }
            return { data: null, error: null };
          };
        }
        if (prop === "then") {
          return (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) =>
            Promise.resolve()
              .then(() => (tabela === "messages" && op === "select" ? lerMensagens() : { data: [], error: null }))
              .then(ok, falha);
        }
        return (...args: unknown[]) => {
          if (prop === "eq") filtros.push([String(args[0]), args[1]]);
          if (prop === "order") {
            ordem = {
              coluna: String(args[0]),
              asc: (args[1] as { ascending?: boolean } | undefined)?.ascending !== false,
            };
          }
          if (prop === "limit") teto = Number(args[0]);
          if (prop === "is") filtros.push([String(args[0]), args[1]]);
          return proxy;
        };
      },
    },
  ) as Record<string, unknown>;
  return proxy;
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
    select: () => chain(tabela, "select"),
    insert: (payload: unknown) => chain(tabela, "insert", payload),
    update: (payload: unknown) => chain(tabela, "update", payload),
  }),
} as unknown as SupabaseClient;

function envelopeInbound(message: Linha) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "5511300000000", phone_number_id: "phone-1" },
              contacts: [{ wa_id: "5511912345678", profile: { name: "Cliente" } }],
              messages: [
                {
                  id: "wamid.RESPOSTA",
                  from: "5511912345678",
                  timestamp: "1785342028",
                  type: "text",
                  text: { body: "essa" },
                  ...message,
                },
              ],
            },
          },
        ],
      },
    ],
  } as Parameters<typeof parseMetaWebhook>[0];
}

function envelopeEcho(echo: Linha) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-1",
        changes: [
          {
            field: "smb_message_echoes",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "5511300000000", phone_number_id: "phone-1" },
              message_echoes: [
                {
                  from: "5511300000000",
                  to: "5511912345678",
                  id: "wamid.ECO",
                  timestamp: "1785342028",
                  type: "text",
                  text: { body: "resposta pelo celular" },
                  ...echo,
                },
              ],
            },
          },
        ],
      },
    ],
  } as Parameters<typeof parseMetaWebhook>[0];
}

function linhaCitada(over: Linha = {}): Linha {
  return {
    id: "msg-citada",
    organization_id: "org-1",
    conversation_id: "conv-1",
    external_id: CITADA,
    direction: "outbound",
    ...over,
  };
}

async function ingerirRecebida(message: Linha) {
  const [evento] = parseMetaWebhook(envelopeInbound(message)).filter(
    (e): e is InboundMessageEvent => e.kind === "inbound_message",
  );
  const r = await ingestMetaInbound(admin, evento!, { organizationId: "org-1" });
  return { r, gravada: mensagens.find((m) => m.id === "msg-nova") };
}

async function ingerirEco(echo: Linha) {
  const [evento] = parseMetaWebhook(envelopeEcho(echo)).filter(
    (e): e is OutboundEchoEvent => e.kind === "outbound_echo",
  );
  const r = await ingestMetaEcho(admin, evento!, { organizationId: "org-1" });
  return { r, gravada: mensagens.find((m) => m.id === "msg-nova") };
}

beforeEach(() => {
  vi.restoreAllMocks();
  mensagens = [];
  erroDaCitada = null;
  excecaoDaCitada = null;
  buscasPelaCitada = 0;
});

describe("parseMetaWebhook — leitura de context.id", () => {
  it("extrai quotedExternalId de mensagem recebida com context.id", () => {
    const [e] = parseMetaWebhook(
      envelopeInbound({ context: { from: "5511300000000", id: CITADA } }),
    );
    expect(e).toMatchObject({ kind: "inbound_message", quotedExternalId: CITADA });
  });

  it("extrai quotedExternalId de toque em botão de modelo e resposta interativa", () => {
    const [botao] = parseMetaWebhook(
      envelopeInbound({
        type: "button",
        text: undefined,
        button: { payload: "SIM", text: "Sim" },
        context: { from: "5511300000000", id: CITADA },
      }),
    );
    const [botaoInterativo] = parseMetaWebhook(
      envelopeInbound({
        type: "interactive",
        text: undefined,
        interactive: { type: "button_reply", button_reply: { id: "b1", title: "Confirmar" } },
        context: { from: "5511300000000", id: CITADA },
      }),
    );
    const [lista] = parseMetaWebhook(
      envelopeInbound({
        type: "interactive",
        text: undefined,
        interactive: { type: "list_reply", list_reply: { id: "l1", title: "Horário 15h" } },
        context: { from: "5511300000000", id: CITADA },
      }),
    );
    expect(botao).toMatchObject({ kind: "inbound_message", text: "Sim", quotedExternalId: CITADA });
    expect(botaoInterativo).toMatchObject({
      kind: "inbound_message",
      text: "Confirmar",
      quotedExternalId: CITADA,
    });
    expect(lista).toMatchObject({
      kind: "inbound_message",
      text: "Horário 15h",
      quotedExternalId: CITADA,
    });
  });

  it("ignora context sem id (como encaminhada) e mensagem sem context", () => {
    const [encaminhada] = parseMetaWebhook(envelopeInbound({ context: { forwarded: true } }));
    const [semContexto] = parseMetaWebhook(envelopeInbound({}));
    expect(encaminhada).not.toHaveProperty("quotedExternalId");
    expect(semContexto).not.toHaveProperty("quotedExternalId");
  });

  it("mantém reação no fluxo próprio sem virar mensagem", () => {
    const [reacao] = parseMetaWebhook(
      envelopeInbound({
        type: "reaction",
        text: undefined,
        reaction: { message_id: CITADA, emoji: "👍" },
      }),
    );
    expect(reacao).toMatchObject({ kind: "reaction", targetExternalId: CITADA, emoji: "👍" });
  });

  it("extrai quotedExternalId do eco do app quando context.id está presente", () => {
    const [comCitacao] = parseMetaWebhook(
      envelopeEcho({ context: { from: "5511912345678", id: CITADA } }),
    );
    const [semCitacao] = parseMetaWebhook(envelopeEcho({}));
    expect(comCitacao).toMatchObject({ kind: "outbound_echo", quotedExternalId: CITADA });
    expect(semCitacao).not.toHaveProperty("quotedExternalId");
  });
});

describe("ingestMetaInbound — citação no canal oficial", () => {
  it.each([
    ["da empresa", "outbound"],
    ["do próprio cliente", "inbound"],
  ])("citando uma mensagem %s, grava reply_to_message_id", async (_quem, direction) => {
    mensagens = [linhaCitada({ direction })];
    const { r, gravada } = await ingerirRecebida({
      context: { from: "5511300000000", id: CITADA },
    });
    expect(r.status).toBe("ingested");
    expect(gravada).toMatchObject({ body: "essa", reply_to_message_id: "msg-citada" });
  });

  it.each([
    [
      "botão de modelo",
      {
        type: "button",
        text: undefined,
        button: { payload: "SIM", text: "Sim" },
        context: { from: "5511300000000", id: CITADA },
      },
      "Sim",
    ],
    [
      "lista interativa",
      {
        type: "interactive",
        text: undefined,
        interactive: { type: "list_reply", list_reply: { id: "l1", title: "Horário 15h" } },
        context: { from: "5511300000000", id: CITADA },
      },
      "Horário 15h",
    ],
  ])("toque em %s com context.id grava reply_to_message_id", async (_caso, payload, corpo) => {
    mensagens = [linhaCitada({ direction: "outbound" })];
    const { r, gravada } = await ingerirRecebida(payload);
    expect(r.status).toBe("ingested");
    expect(gravada).toMatchObject({ body: corpo, reply_to_message_id: "msg-citada" });
  });

  it.each([
    ["inexistente", []],
    ["de outra conversa", [linhaCitada({ conversation_id: "conv-2" })]],
    ["de outra organização", [linhaCitada({ organization_id: "org-2" })]],
  ])("citada %s: entra sem vínculo e sem erro", async (_caso, linhas) => {
    const aviso = vi.spyOn(logger, "warn");
    mensagens = [...linhas];
    const { r, gravada } = await ingerirRecebida({
      context: { from: "5511300000000", id: CITADA },
    });
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(1);
    expect(gravada).toMatchObject({ body: "essa" });
    expect(gravada).not.toHaveProperty("reply_to_message_id");
    expect(aviso).not.toHaveBeenCalledWith(
      expect.stringContaining("mensagem citada"),
      expect.anything(),
    );
  });

  it.each([
    ["devolve erro", () => (erroDaCitada = { message: "statement timeout" })],
    ["lança exceção", () => (excecaoDaCitada = new Error("statement timeout"))],
  ])("busca da citada %s: entra sem vínculo e registra aviso sem PII", async (_caso, falhar) => {
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    mensagens = [linhaCitada({ body: "texto da citada" })];
    falhar();
    const { r, gravada } = await ingerirRecebida({
      text: { body: "texto do cliente" },
      context: { from: "5511300000000", id: CITADA },
    });
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(1);
    expect(gravada).toMatchObject({ body: "texto do cliente" });
    expect(gravada).not.toHaveProperty("reply_to_message_id");
    expect(aviso).toHaveBeenCalledWith(
      expect.stringContaining("mensagem citada"),
      expect.objectContaining({
        organization_id: "org-1",
        conversation_id: "conv-1",
        detail: "statement timeout",
      }),
    );
    const registrado = JSON.stringify(aviso.mock.calls);
    expect(registrado).not.toContain("texto do cliente");
    expect(registrado).not.toContain("texto da citada");
    expect(registrado).not.toContain("11912345678");
  });

  // #7342: a unicidade de `messages` é por conexão, e a conversa muda de conexão
  // quando o número volta por outra. A mesma conversa pode ter o id duas vezes.
  it.each([
    ["a outra conexão gravou por último", "2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z"],
    ["a outra conexão gravou primeiro", "2026-12-02T10:00:00Z", "2026-12-01T10:00:00Z"],
  ])("id repetido em duas conexões, %s: cita a linha da conexão que recebeu", async (_caso, daqui, deLa) => {
    const aviso = vi.spyOn(logger, "warn");
    const doisIds = [
      linhaCitada({ id: "msg-outra", channel_session_id: "sess-2", created_at: deLa }),
      linhaCitada({ id: "msg-daqui", channel_session_id: "sess-1", created_at: daqui }),
    ];
    for (const linhas of [doisIds, [...doisIds].reverse()]) {
      mensagens = [...linhas];
      const { r, gravada } = await ingerirRecebida({ context: { from: "5511300000000", id: CITADA } });
      expect(r.status).toBe("ingested");
      expect(gravada).toMatchObject({ reply_to_message_id: "msg-daqui" });
    }
    expect(aviso).not.toHaveBeenCalledWith(
      expect.stringContaining("mensagem citada"),
      expect.anything(),
    );
  });

  it("id repetido só em conexões anteriores: cita a linha mais recente", async () => {
    const linhas = [
      linhaCitada({ id: "msg-antiga", channel_session_id: "sess-2", created_at: "2026-12-01T10:00:00Z" }),
      linhaCitada({ id: "msg-recente", channel_session_id: "sess-3", created_at: "2026-12-02T10:00:00Z" }),
    ];
    for (const ordem of [linhas, [...linhas].reverse()]) {
      mensagens = [...ordem];
      const { gravada } = await ingerirRecebida({ context: { from: "5511300000000", id: CITADA } });
      expect(gravada).toMatchObject({ reply_to_message_id: "msg-recente" });
    }
  });

  it("sem citação: não busca citada e grava sem reply_to_message_id", async () => {
    mensagens = [linhaCitada()];
    const { r, gravada } = await ingerirRecebida({});
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(0);
    expect(gravada).not.toHaveProperty("reply_to_message_id");
  });
});

describe("ingestMetaEcho — citação no eco do app do celular", () => {
  it.each([
    ["do cliente", "inbound"],
    ["da própria empresa", "outbound"],
  ])("citando mensagem %s, grava reply_to_message_id", async (_quem, direction) => {
    mensagens = [linhaCitada({ direction })];
    const { r, gravada } = await ingerirEco({
      context: { from: "5511912345678", id: CITADA },
    });
    expect(r.status).toBe("ingested");
    expect(gravada).toMatchObject({
      direction: "outbound",
      body: "resposta pelo celular",
      reply_to_message_id: "msg-citada",
    });
  });

  it.each([
    ["inexistente", []],
    ["de outra conversa", [linhaCitada({ conversation_id: "conv-2" })]],
    ["de outra organização", [linhaCitada({ organization_id: "org-2" })]],
  ])("citada %s: entra sem vínculo e sem erro", async (_caso, linhas) => {
    mensagens = [...linhas];
    const { r, gravada } = await ingerirEco({
      context: { from: "5511912345678", id: CITADA },
    });
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(1);
    expect(gravada).not.toHaveProperty("reply_to_message_id");
  });

  it("erro na busca da citada: entra sem vínculo e registra aviso", async () => {
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    mensagens = [linhaCitada()];
    erroDaCitada = { message: "statement timeout" };
    const { r, gravada } = await ingerirEco({
      context: { from: "5511912345678", id: CITADA },
    });
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(1);
    expect(gravada).not.toHaveProperty("reply_to_message_id");
    expect(aviso).toHaveBeenCalledWith(
      expect.stringContaining("mensagem citada"),
      expect.objectContaining({
        organization_id: "org-1",
        conversation_id: "conv-1",
        detail: "statement timeout",
      }),
    );
  });

  // #7342: a unicidade de `messages` é por conexão, e a conversa muda de conexão
  // quando o número volta por outra. A mesma conversa pode ter o id duas vezes.
  it.each([
    ["a outra conexão gravou por último", "2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z"],
    ["a outra conexão gravou primeiro", "2026-12-02T10:00:00Z", "2026-12-01T10:00:00Z"],
  ])("id repetido em duas conexões, %s: cita a linha da conexão que recebeu", async (_caso, daqui, deLa) => {
    const aviso = vi.spyOn(logger, "warn");
    const doisIds = [
      linhaCitada({ id: "msg-outra", channel_session_id: "sess-2", created_at: deLa }),
      linhaCitada({ id: "msg-daqui", channel_session_id: "sess-1", created_at: daqui }),
    ];
    for (const linhas of [doisIds, [...doisIds].reverse()]) {
      mensagens = [...linhas];
      const { r, gravada } = await ingerirEco({ context: { from: "5511912345678", id: CITADA } });
      expect(r.status).toBe("ingested");
      expect(gravada).toMatchObject({ reply_to_message_id: "msg-daqui" });
    }
    expect(aviso).not.toHaveBeenCalledWith(
      expect.stringContaining("mensagem citada"),
      expect.anything(),
    );
  });

  it("id repetido só em conexões anteriores: cita a linha mais recente", async () => {
    const linhas = [
      linhaCitada({ id: "msg-antiga", channel_session_id: "sess-2", created_at: "2026-12-01T10:00:00Z" }),
      linhaCitada({ id: "msg-recente", channel_session_id: "sess-3", created_at: "2026-12-02T10:00:00Z" }),
    ];
    for (const ordem of [linhas, [...linhas].reverse()]) {
      mensagens = [...ordem];
      const { gravada } = await ingerirEco({ context: { from: "5511912345678", id: CITADA } });
      expect(gravada).toMatchObject({ reply_to_message_id: "msg-recente" });
    }
  });

  it("sem citação: não busca citada e grava sem reply_to_message_id", async () => {
    mensagens = [linhaCitada()];
    const { r, gravada } = await ingerirEco({});
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(0);
    expect(gravada).not.toHaveProperty("reply_to_message_id");
  });
});
