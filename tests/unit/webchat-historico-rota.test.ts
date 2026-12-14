/**
 * `GET /api/v1/webchat/historico`: a porta pública do histórico do visitante.
 *
 * O que a rota não pode errar: só entra com token de visitante válido; o visitante, a conexão e a
 * organização que chegam à leitura saem do TOKEN e da linha da conexão, nunca de parâmetro, de
 * cabeçalho ou de corpo do pedido; o limite por visitante vem antes do banco; e os casos de
 * "não existe" dão o mesmo 404 das outras rotas do chat. A leitura em si (filtros e isolamento)
 * está em `lib/channels/webchat/historico.test.ts`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/webchat/historico/route";
import { assinarTokenDeVisitante } from "@/lib/channels/webchat/token";

const h = vi.hoisted(() => ({
  conexao: null as null | { id: string; organizationId: string; config: object; tema: object; allowedOrigins: string[] },
  conexaoPedida: [] as string[],
  ler: vi.fn(),
  contador: new Map<string, number>(),
  logErro: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: (...a: unknown[]) => h.logErro(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ dublê: true }) }));
vi.mock("@/lib/channels/webchat/conexao-pela-chave", async (original) => ({
  ...(await original<typeof import("@/lib/channels/webchat/conexao-pela-chave")>()),
  conexaoPeloId: async (_admin: unknown, id: string) => {
    h.conexaoPedida.push(id);
    return h.conexao && h.conexao.id === id ? h.conexao : null;
  },
}));
vi.mock("@/lib/channels/webchat/historico", () => ({
  lerHistoricoDoVisitante: (...args: unknown[]) => h.ler(...args),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (bucket: string, limit: number, windowSec: number) => {
    const count = (h.contador.get(bucket) ?? 0) + 1;
    h.contador.set(bucket, count);
    return { allowed: count <= limit, count, limit, window_sec: windowSec };
  },
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const CS = "11111111-1111-4111-8111-111111111111";
const OUTRA_CS = "33333333-3333-4333-8333-333333333333";
const VISITANTE = "44444444-4444-4444-8444-444444444444";
const OUTRO_VISITANTE = "55555555-5555-4555-8555-555555555555";
const DIA_EM_MS = 24 * 60 * 60 * 1000;

function token(cs = CS, vis = VISITANTE, agora = new Date()): string {
  return assinarTokenDeVisitante({ channelSessionId: cs, visitanteId: vis, agora });
}

function pedir(opcoes: { token?: string; url?: string; cabecalhos?: Record<string, string> } = {}): Promise<Response> {
  return GET(
    new Request(opcoes.url ?? "https://crm.example.com/api/v1/webchat/historico", {
      method: "GET",
      headers: { ...(opcoes.token ? { authorization: `Bearer ${opcoes.token}` } : {}), ...opcoes.cabecalhos },
    }),
  );
}

beforeAll(() => {
  process.env.INTERNAL_SECRET = "segredo-de-teste-do-chat-no-site";
});

beforeEach(() => {
  h.contador.clear();
  h.conexaoPedida.length = 0;
  h.logErro.mockClear();
  h.ler.mockReset();
  h.ler.mockResolvedValue([{ id: "m1", de: "visitante", texto: "oi", em: "2026-12-10T12:00:00.000Z" }]);
  h.conexao = { id: CS, organizationId: ORG, config: {}, tema: {}, allowedOrigins: [] };
});

describe("GET /api/v1/webchat/historico", () => {
  it("com token válido responde 200 com as mensagens, sem cache", async () => {
    const res = await pedir({ token: token() });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      data: { mensagens: [{ id: "m1", de: "visitante", texto: "oi", em: "2026-12-10T12:00:00.000Z" }] },
    });
  });

  it("o visitante e a conexão que chegam à leitura são os do TOKEN; a organização é a da linha da conexão", async () => {
    await pedir({ token: token() });
    expect(h.conexaoPedida).toEqual([CS]);
    expect(h.ler).toHaveBeenCalledTimes(1);
    expect(h.ler.mock.calls[0]![1]).toMatchObject({
      organizationId: ORG,
      channelSessionId: CS,
      visitanteId: VISITANTE,
      agora: expect.any(Date),
    });
  });

  it("parâmetro, cabeçalho e caminho do pedido não escolhem nada: pedir a conversa de outro não muda a leitura", async () => {
    await pedir({
      token: token(),
      url:
        `https://crm.example.com/api/v1/webchat/historico?visitante_id=${OUTRO_VISITANTE}` +
        `&visitanteId=${OUTRO_VISITANTE}&conversation_id=conv-de-outro&channel_session_id=${OUTRA_CS}&organization_id=outra-org&limite=5000`,
      cabecalhos: { "x-visitante-id": OUTRO_VISITANTE, "x-organization-id": "outra-org" },
    });
    const p = h.ler.mock.calls[0]![1] as Record<string, unknown>;
    expect(Object.keys(p).sort()).toEqual(["agora", "channelSessionId", "organizationId", "visitanteId"]);
    expect(p.visitanteId).toBe(VISITANTE);
    expect(p.channelSessionId).toBe(CS);
    expect(p.organizationId).toBe(ORG);
    expect(JSON.stringify(h.ler.mock.calls)).not.toContain(OUTRO_VISITANTE);
  });

  it("token de outro visitante lê o histórico do OUTRO visitante, e só dele", async () => {
    await pedir({ token: token(CS, OUTRO_VISITANTE) });
    expect((h.ler.mock.calls[0]![1] as { visitanteId: string }).visitanteId).toBe(OUTRO_VISITANTE);
  });

  it.each([
    ["sem Authorization", undefined],
    ["token adulterado", () => token().slice(0, -3) + "abc"],
    ["corpo trocado com a assinatura de outro", () => `${token(CS, OUTRO_VISITANTE).split(".")[0]}.${token().split(".")[1]}`],
    ["token vencido", () => token(CS, VISITANTE, new Date(Date.now() - 31 * DIA_EM_MS))],
    ["texto qualquer", () => "nao-e-token"],
  ])("%s dá 401 e não lê nada", async (_nome, fazer) => {
    const res = await pedir(fazer ? { token: fazer() } : {});
    expect(res.status).toBe(401);
    expect(h.ler).not.toHaveBeenCalled();
    expect(h.conexaoPedida).toEqual([]);
  });

  it("token na URL não vale: só o cabeçalho Authorization", async () => {
    const res = await pedir({ url: `https://crm.example.com/api/v1/webchat/historico?token=${token()}` });
    expect(res.status).toBe(401);
    expect(h.ler).not.toHaveBeenCalled();
  });

  it("conexão arquivada, pausada, de organização suspensa ou com o módulo desligado: 404, sem ler", async () => {
    h.conexao = null;
    const res = await pedir({ token: token() });
    expect(res.status).toBe(404);
    expect(h.ler).not.toHaveBeenCalled();
  });

  it("token de uma conexão que não é a que existe: 404, sem ler", async () => {
    const res = await pedir({ token: token(OUTRA_CS) });
    expect(res.status).toBe(404);
    expect(h.conexaoPedida).toEqual([OUTRA_CS]);
    expect(h.ler).not.toHaveBeenCalled();
  });

  it("o 7º pedido do mesmo visitante em um minuto dá 429 com Retry-After, antes do banco", async () => {
    for (let i = 0; i < 6; i++) expect((await pedir({ token: token() })).status).toBe(200);
    h.conexaoPedida.length = 0;
    h.ler.mockClear();
    const res = await pedir({ token: token() });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(h.conexaoPedida).toEqual([]);
    expect(h.ler).not.toHaveBeenCalled();
  });

  it("o limite é por visitante: outro visitante não paga pelo primeiro", async () => {
    for (let i = 0; i < 7; i++) await pedir({ token: token() });
    expect((await pedir({ token: token(CS, OUTRO_VISITANTE) })).status).toBe(200);
  });

  it("INTERNAL_SECRET ausente dá 500 (defeito de configuração), não 401, e registra", async () => {
    const antes = process.env.INTERNAL_SECRET;
    const t = token();
    process.env.INTERNAL_SECRET = "";
    try {
      const res = await pedir({ token: t });
      expect(res.status).toBe(500);
      expect(h.logErro).toHaveBeenCalled();
    } finally {
      process.env.INTERNAL_SECRET = antes;
    }
  });

  it("erro da leitura vira 500 registrado, sem o token nem texto de mensagem no log ou na resposta", async () => {
    h.ler.mockRejectedValueOnce(new Error("webchat_historico_leitura_falhou"));
    const t = token();
    const res = await pedir({ token: t });
    expect(res.status).toBe(500);
    const registro = JSON.stringify(h.logErro.mock.calls) + (await res.text());
    expect(registro).not.toContain(t.split(".")[0]);
    expect(registro).not.toContain(VISITANTE);
  });
});
