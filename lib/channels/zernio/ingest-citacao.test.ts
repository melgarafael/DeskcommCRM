import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #7266 — no WhatsApp pelo Zernio, a mensagem que o cliente manda CITANDO outra
 * grava o vínculo (`reply_to_message_id`), como o WAHA já faz (#2474).
 *
 * Medido por quem relatou: 88 de 681 entradas em uma semana citavam outra, e
 * nenhuma ficou com o vínculo. O Inbox e o agente leem essa coluna.
 *
 * O dublê APLICA os filtros da leitura de `messages` sobre linhas em memória. Um
 * que os ignorasse deixaria passar os casos "outra conversa" e "outra
 * organização", que são os que impedem a bolha de mostrar texto alheio.
 */

type Linha = Record<string, unknown>;

let mensagens: Linha[] = [];
let conversaExistente: { id: string; contact_id: string } | null = null;
let erroDaCitada: { message: string } | null = null;
/** A busca que LANÇA, em vez de devolver `error`. */
let excecaoDaCitada: Error | null = null;
/** Quantas vezes a citada foi procurada: sem citação, nenhuma. */
let buscasPelaCitada = 0;

function chain(tabela: string, op: string, payload?: unknown): Record<string, unknown> {
  const filtros: [string, unknown][] = [];
  let ordem: { coluna: string; asc: boolean } | null = null;
  let teto = Infinity;
  const lerMensagens = (): { data: Linha[]; error: { message: string } | null } => {
    if (filtros.some(([c, v]) => c === "external_id" && v === CITADA)) {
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
            if (tabela === "conversations" && op === "select") return { data: conversaExistente, error: null };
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
          return proxy;
        };
      },
    },
  ) as Record<string, unknown>;
  return proxy;
}

const admin = {
  rpc: async (nome: string) => ({
    data: nome === "fn_upsert_wa_contact" ? "contact-1" : nome === "fn_upsert_wa_conversation" ? "conv-1" : null,
    error: null,
  }),
  from: (tabela: string) => ({
    select: () => chain(tabela, "select"),
    insert: (payload: unknown) => chain(tabela, "insert", payload),
    update: (payload: unknown) => chain(tabela, "update", payload),
  }),
} as never;

import { ingestZernioInbound } from "@/lib/channels/zernio/ingest";
import { logger } from "@/lib/logger";

const CITADA = "wamid.CITADA";

const evento = (metadata?: Linha, over: Linha = {}, message: Linha = {}) => ({
  id: "evt_1",
  event: "message.received",
  account: { id: "acc_1" },
  message: {
    id: "m_1",
    conversationId: "thread-1",
    platform: "whatsapp",
    platformMessageId: "wamid.RESPOSTA",
    direction: "incoming",
    text: "essa",
    attachments: [],
    sender: { phoneNumber: "+5511912345678", name: "Cliente" },
    sentAt: "2026-12-28T12:00:00.000Z",
    ...message,
  },
  ...(metadata ? { metadata } : {}),
  ...over,
});

const citando = { quotedMessageId: CITADA };

const linhaCitada = (over: Linha = {}): Linha => ({
  id: "msg-citada",
  organization_id: "org-1",
  conversation_id: "conv-1",
  external_id: CITADA,
  direction: "outbound",
  ...over,
});

async function ingerir(payload: unknown) {
  const r = await ingestZernioInbound(admin, {
    organizationId: "org-1",
    channelSessionId: "sess-1",
    payload,
  });
  return { r, gravada: mensagens.find((m) => m.id === "msg-nova") };
}

beforeEach(() => {
  vi.restoreAllMocks();
  mensagens = [];
  conversaExistente = null;
  erroDaCitada = null;
  excecaoDaCitada = null;
  buscasPelaCitada = 0;
});

describe.each([
  ["conversa que já existe", { id: "conv-1", contact_id: "contact-1" }],
  ["conversa nova", null],
])("citação do cliente pelo Zernio — %s", (_nome, existente) => {
  beforeEach(() => {
    conversaExistente = existente;
  });

  it.each([
    ["da empresa", "outbound"],
    ["do próprio cliente", "inbound"],
  ])("citando uma mensagem %s, grava o vínculo", async (_quem, direction) => {
    mensagens = [linhaCitada({ direction })];
    const { r, gravada } = await ingerir(evento(citando));
    expect(r.status).toBe("ingested");
    expect(gravada).toMatchObject({ body: "essa", reply_to_message_id: "msg-citada" });
  });

  it.each([
    ["inexistente", []],
    ["de outra conversa", [linhaCitada({ conversation_id: "conv-2" })]],
    ["de outra organização", [linhaCitada({ organization_id: "org-2" })]],
  ])("citada %s: entra sem vínculo e sem erro", async (_caso, linhas) => {
    const aviso = vi.spyOn(logger, "warn");
    mensagens = [...linhas];
    const { r, gravada } = await ingerir(evento(citando));
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(1);
    expect(gravada).toMatchObject({ body: "essa" });
    expect(gravada).not.toHaveProperty("reply_to_message_id");
    // Só o aviso da citada: outra parte do ingest pode avisar conforme o ambiente.
    expect(aviso).not.toHaveBeenCalledWith(expect.stringContaining("mensagem citada"), expect.anything());
  });

  it.each([
    ["devolve erro", () => (erroDaCitada = { message: "statement timeout" })],
    ["lança", () => (excecaoDaCitada = new Error("statement timeout"))],
  ])("a busca da citada %s: vai para o log e a mensagem é gravada", async (_caso, falhar) => {
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    mensagens = [linhaCitada({ body: "texto da citada" })];
    falhar();
    const { r, gravada } = await ingerir(evento(citando, {}, { text: "texto do cliente" }));
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(1);
    expect(gravada).toMatchObject({ body: "texto do cliente" });
    expect(gravada).not.toHaveProperty("reply_to_message_id");
    expect(aviso).toHaveBeenCalledWith(
      expect.stringContaining("mensagem citada"),
      expect.objectContaining({ organization_id: "org-1", detail: "statement timeout" }),
    );
    // O log diz ONDE falhou, nunca o que a pessoa escreveu nem quem ela é.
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
      const { r, gravada } = await ingerir(evento(citando));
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
      const { gravada } = await ingerir(evento(citando));
      expect(gravada).toMatchObject({ reply_to_message_id: "msg-recente" });
    }
  });

  it("sem citação: não procura nada e a linha não ganha a coluna", async () => {
    mensagens = [linhaCitada()];
    const { r, gravada } = await ingerir(evento());
    expect(r.status).toBe("ingested");
    expect(buscasPelaCitada).toBe(0);
    expect(gravada).not.toHaveProperty("reply_to_message_id");
  });
});

it("a saída fica de fora: não se sabe se o evento dela traz a citação", async () => {
  conversaExistente = { id: "conv-1", contact_id: "contact-1" };
  mensagens = [linhaCitada()];
  const { gravada } = await ingerir(
    evento(
      citando,
      { event: "message.sent", conversation: { participantId: "5511912345678" } },
      { direction: "outgoing", sentVia: "api" },
    ),
  );
  expect(gravada).toMatchObject({ direction: "outbound" });
  expect(gravada).not.toHaveProperty("reply_to_message_id");
  expect(buscasPelaCitada).toBe(0);
});
