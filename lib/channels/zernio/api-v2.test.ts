import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O transporte da v2 do parceiro. O que se vigia aqui é o que, errado, mudaria
 * em silêncio o destino ou o texto de toda chamada migrada:
 *   - para ONDE vai (o host próprio da v2, ou o override em `/v2`);
 *   - o que se lê da recusa (o corpo único `error.{…}`, com a Meta em `details`);
 *   - a chave de idempotência nova a cada chamada;
 *   - a paginação por cursor.
 */

import {
  BASE_V2_PADRAO,
  baseDaV2,
  chamarV2,
  detalheDoErro,
  erroDaV2,
  marcaDaPlataforma,
  proximoCursor,
} from "./api-v2";

describe("baseDaV2", () => {
  it("sem override, a v2 vai ao host próprio dela", () => {
    expect(baseDaV2("https://zernio.com/api")).toBe(BASE_V2_PADRAO);
    expect(baseDaV2("https://zernio.com/api/")).toBe(BASE_V2_PADRAO);
    expect(baseDaV2("")).toBe(BASE_V2_PADRAO);
    expect(baseDaV2(null)).toBe(BASE_V2_PADRAO);
  });

  it("qualquer endereço do próprio fornecedor é a v1 dele — a v2 vai ao host próprio, nunca a …/api/v2", () => {
    expect(baseDaV2("https://www.zernio.com/api")).toBe(BASE_V2_PADRAO);
    expect(baseDaV2("https://ZERNIO.com/api/v1")).toBe(BASE_V2_PADRAO);
    expect(baseDaV2("https://api.zernio.com")).toBe(BASE_V2_PADRAO);
    // Um host que só TERMINA parecido não é do fornecedor.
    expect(baseDaV2("https://naozernio.com/api")).toBe("https://naozernio.com/api/v2");
  });

  it("com ZERNIO_API_BASE_URL apontando para outro lugar, a v2 fica no mesmo lugar, em /v2", () => {
    expect(baseDaV2("http://127.0.0.1:4010")).toBe("http://127.0.0.1:4010/v2");
    expect(baseDaV2("https://homolog.exemplo/api/")).toBe("https://homolog.exemplo/api/v2");
  });
});

describe("erroDaV2", () => {
  it("lê o corpo único da v2, com a recusa da Meta em error.details", () => {
    const e = erroDaV2({
      error: {
        code: "platform_api_error",
        type: "api_error",
        message: "Re-engagement message",
        retryable: false,
        requestId: "req_9",
        details: { phase: "send", platformError: { code: 131047, message: "Re-engagement message" } },
      },
    });
    expect(e).toEqual({
      codigo: "platform_api_error",
      mensagem: "Re-engagement message",
      repetivel: false,
      requestId: "req_9",
      codigoDaPlataforma: "131047",
      fase: "send",
    });
    expect(detalheDoErro(e, "Bad Request")).toBe("platform_api_error: Re-engagement message");
    expect(marcaDaPlataforma(e)).toBe(" [plataforma:131047]");
  });

  it("corpo que não é da v2 (HTML de proxy, vazio, a forma da v1) não inventa nada", () => {
    for (const corpo of [null, "<html>502</html>", {}, { error: "texto solto", code: "X" }]) {
      const e = erroDaV2(corpo);
      expect(e.codigo).toBeNull();
      expect(e.codigoDaPlataforma).toBeNull();
      expect(detalheDoErro(e, "Bad Gateway")).toBe("Bad Gateway");
      expect(marcaDaPlataforma(e)).toBe("");
    }
  });
});

describe("proximoCursor", () => {
  it("só devolve cursor quando a v2 diz que há mais", () => {
    expect(proximoCursor({ data: [], pagination: { nextCursor: "c2", hasMore: true } })).toBe("c2");
    expect(proximoCursor({ data: [], pagination: { nextCursor: "c2", hasMore: false } })).toBeNull();
    expect(proximoCursor({ data: [], pagination: { hasMore: true } })).toBeNull();
    expect(proximoCursor(null)).toBeNull();
  });
});

describe("chamarV2", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const CRED = { apiKey: "sk_test", baseUrl: "https://zernio.com/api" };
  const init = () => fetchMock.mock.calls.at(-1)![1] as RequestInit & { headers: Record<string, string> };

  it("monta a URL com a consulta, sem levar parâmetro vazio — a v2 recusa campo desconhecido", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    await chamarV2(CRED, "GET", "/channels/whatsapp/acc/templates", {
      consulta: { limit: 100, cursor: null, name: undefined, language: "" },
    });
    expect(String(fetchMock.mock.calls[0]![0])).toBe("https://api.zernio.com/v2/channels/whatsapp/acc/templates?limit=100");
    expect(init().headers.Authorization).toBe("Bearer sk_test");
    expect(init().headers).not.toHaveProperty("Content-Type");
    expect(init().headers).not.toHaveProperty("Idempotency-Key");
  });

  it("escrita idempotente leva corpo JSON e uma chave NOVA por chamada", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    await chamarV2(CRED, "POST", "/messages", { corpo: { a: 1 }, idempotente: true });
    const primeira = init().headers["Idempotency-Key"];
    expect(init().headers["Content-Type"]).toBe("application/json");
    expect(init().body).toBe('{"a":1}');
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    await chamarV2(CRED, "POST", "/messages", { corpo: { a: 1 }, idempotente: true });
    expect(primeira).toMatch(/^[0-9a-f-]{36}$/);
    expect(init().headers["Idempotency-Key"]).not.toBe(primeira);
  });

  it("recusa volta como ok:false com o erro lido e o cabeçalho à mão — não lança", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: "rate_limited", message: "slow down", retryable: true } }), {
        status: 429,
        statusText: "Too Many Requests",
        headers: { "retry-after": "12" },
      }),
    );
    const r = await chamarV2(CRED, "POST", "/messages", { corpo: {} });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(429);
    expect(r.json).toBeNull();
    expect(r.erro).toMatchObject({ codigo: "rate_limited", repetivel: true });
    expect(r.cabecalho("retry-after")).toBe("12");
  });

  it("sem resposta (rede caiu), lança — quem chama decide se é transitório", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(chamarV2(CRED, "GET", "/accounts/x")).rejects.toThrow(/fetch failed/);
  });

  it("dublê sem headers não quebra a leitura do cabeçalho", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, statusText: "x", json: async () => ({}) });
    const r = await chamarV2(CRED, "GET", "/accounts/x");
    expect(r.cabecalho("retry-after")).toBeNull();
  });
});
