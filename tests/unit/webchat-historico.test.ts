/**
 * GET /api/v1/webchat/mensagens — a janela relê a conversa ao mudar de página (spec 36, F6).
 *
 * A conversa sai do token. O dublê aplica os filtros que a rota pede; o isolamento entre
 * organizações, com Postgres real, está em `tests/invariants/webchat-nao-alcanca-outro-tenant`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/webchat/mensagens/route";
import { LIMITE_DO_HISTORICO } from "@/lib/channels/webchat/historico";
import { assinarTokenDeVisitante } from "@/lib/channels/webchat/token";

type Linha = Record<string, unknown>;

const h = vi.hoisted(() => ({
  tabelas: {} as Record<string, Record<string, unknown>[]>,
  moduloLigado: true,
  contador: new Map<string, number>(),
}));

function consulta(tabela: string) {
  const filtros: Array<(l: Linha) => boolean> = [];
  const ordem: Array<{ coluna: string; asc: boolean }> = [];
  let teto = Number.POSITIVE_INFINITY;
  const linhas = () =>
    (h.tabelas[tabela] ?? [])
      .filter((l) => filtros.every((f) => f(l)))
      .sort((a, b) => {
        for (const { coluna, asc } of ordem) {
          const [x, y] = [String(a[coluna]), String(b[coluna])];
          if (x !== y) return x < y === asc ? -1 : 1;
        }
        return 0;
      })
      .slice(0, teto);
  const c = {
    select: () => c,
    eq: (k: string, v: unknown) => (filtros.push((l) => l[k] === v), c),
    in: (k: string, v: unknown[]) => (filtros.push((l) => v.includes(l[k])), c),
    is: (k: string, v: null) => (filtros.push((l) => (l[k] ?? null) === v), c),
    order: (coluna: string, o?: { ascending?: boolean }) => (
      ordem.push({ coluna, asc: o?.ascending !== false }), c
    ),
    limit: (n: number) => ((teto = n), c),
    maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
    then: (sim: (v: unknown) => unknown) => Promise.resolve({ data: linhas(), error: null }).then(sim),
  };
  return c;
}

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: consulta }) }));
vi.mock("@/lib/channels/webchat/modulo", () => ({ chatNoSiteLigado: async () => h.moduloLigado }));
vi.mock("@/lib/channels/webchat/ingest", () => ({ ingerirMensagemDoChat: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (balde: string, limite: number) => {
    const n = (h.contador.get(balde) ?? 0) + 1;
    h.contador.set(balde, n);
    return { allowed: n <= limite, count: n, limit: limite, window_sec: 60 };
  },
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const CS = "11111111-1111-4111-8111-111111111111";
const VIS = "44444444-4444-4444-8444-444444444444";
const OUTRO = "88888888-8888-4888-8888-888888888888";
const PEDIDO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function mensagem(n: number, extra: Linha = {}): Linha {
  return {
    id: `saida-${String(n).padStart(3, "0")}`,
    external_id: `wc:out:${n}`,
    organization_id: ORG,
    conversation_id: "conv-1",
    direction: "outbound",
    type: "text",
    status: "delivered",
    body: `mensagem ${n}`,
    created_at: `2026-11-20T12:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}Z`,
    ...extra,
  };
}

function pedir(visitante = VIS, token?: string | null) {
  const t =
    token === undefined
      ? assinarTokenDeVisitante({ channelSessionId: CS, visitanteId: visitante, agora: new Date() })
      : token;
  return GET(
    new Request("https://crm.example.com/api/v1/webchat/mensagens", {
      headers: t ? { authorization: `Bearer ${t}` } : {},
    }),
  );
}

async function lidas(visitante = VIS) {
  const r = await pedir(visitante);
  expect(r.status).toBe(200);
  return ((await r.json()) as { data: { mensagens: Linha[] } }).data.mensagens;
}

beforeEach(() => {
  process.env.INTERNAL_SECRET = "segredo-de-teste-do-historico-do-chat";
  h.contador.clear();
  h.moduloLigado = true;
  const conversa = (id: string, visitante: string) => ({
    id,
    organization_id: ORG,
    channel: "webchat",
    channel_session_id: CS,
    provider_conversation_id: visitante,
    created_at: "2026-11-20T12:00:00Z",
  });
  h.tabelas = {
    channel_sessions: [
      { id: CS, organization_id: ORG, provider: "webchat", webchat_public_key: "wck_x", archived_at: null, metadata: {} },
    ],
    organizations: [{ id: ORG, status: "active" }],
    conversations: [conversa("conv-1", VIS), conversa("conv-2", OUTRO)],
    messages: [
      mensagem(1, { direction: "inbound", external_id: `wc:${CS}:${VIS}:${PEDIDO}`, body: "oi" }),
      mensagem(2, { body: "Olá!" }),
      mensagem(3, { status: "sent", body: "Posso ajudar?" }),
      mensagem(4, { type: "system", body: "encerrada" }),
      mensagem(5, { status: "failed", body: "não saiu" }),
      mensagem(6, { status: "queued", body: "na fila" }),
      mensagem(7, { conversation_id: "conv-2", body: "do outro visitante" }),
      mensagem(8, { organization_id: "outra-org", body: "de outra organização" }),
      mensagem(9, { revoked_at: "2026-11-20T13:00:00Z", body: "apagada" }),
    ],
  };
});

afterEach(() => {
  delete process.env.INTERNAL_SECRET;
});

describe("GET /api/v1/webchat/mensagens", () => {
  it("devolve os dois lados em ordem, com o mensagem_id do visitante, e nada que ele não viu", async () => {
    expect(await lidas()).toEqual([
      { id: PEDIDO, autor: "visitante", texto: "oi", em: "2026-11-20T12:00:01Z" },
      { id: "saida-002", autor: "atendente", texto: "Olá!", em: "2026-11-20T12:00:02Z" },
      { id: "saida-003", autor: "atendente", texto: "Posso ajudar?", em: "2026-11-20T12:00:03Z" },
    ]);
  });

  it("cada visitante só lê a própria conversa, e quem não escreveu ainda lê vazio", async () => {
    expect((await lidas(OUTRO)).map((m) => m.texto)).toEqual(["do outro visitante"]);
    expect(await lidas("99999999-9999-4999-8999-999999999999")).toEqual([]);
  });

  it("não marca nada como entregue: isso é do stream", async () => {
    await lidas();
    expect(h.tabelas.messages![2]!.status).toBe("sent");
  });

  it("conversa longa: as mais recentes, da mais antiga à mais nova", async () => {
    h.tabelas.messages = Array.from({ length: 70 }, (_, i) => mensagem(i + 1));
    const textos = (await lidas()).map((m) => m.texto);
    expect(textos).toHaveLength(LIMITE_DO_HISTORICO);
    expect([textos[0], textos.at(-1)]).toEqual(["mensagem 21", "mensagem 70"]);
  });

  it("sem token ou com token adulterado dá 401; módulo desligado dá 404", async () => {
    expect((await pedir(VIS, null)).status).toBe(401);
    expect((await pedir(VIS, "x.y")).status).toBe(401);
    h.moduloLigado = false;
    expect((await pedir()).status).toBe(404);
  });

  it("a 31ª leitura em um minuto dá 429 com Retry-After", async () => {
    for (let i = 0; i < 30; i++) expect((await pedir()).status).toBe(200);
    const r = await pedir();
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("60");
  });
});
