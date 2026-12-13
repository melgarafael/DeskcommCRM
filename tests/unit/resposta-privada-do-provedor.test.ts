import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { credsMock, baseUrlMock } = vi.hoisted(() => ({
  credsMock: vi.fn(),
  baseUrlMock: vi.fn(() => "https://zernio.test/api"),
}));

vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<typeof import("@/lib/channels/zernio/credentials")>()),
  zernioCredsForAccountId: credsMock,
  zernioBaseUrl: baseUrlMock,
}));

import { logger } from "@/lib/logger";
import { enviarRespostaPrivadaComentario } from "@/lib/channels/social/resposta-privada";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESSAO = "22222222-2222-4222-8222-222222222222";
const CONTA = "conta-instagram-a";
const POST = "17890000000000001";
const COMENTARIO = "comentario-1";

function adminDaSessao(metadata: Record<string, unknown> = {}) {
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => ({
      data: {
        id: SESSAO,
        provider: "zernio_social",
        status: "WORKING",
        archived_at: null,
        metadata,
        zernio_account_id: CONTA,
      },
      error: null,
    }),
  };
  return { from: () => q } as never;
}

function respostaDoProvedor() {
  return enviarRespostaPrivadaComentario(adminDaSessao(), {
    organizationId: ORG,
    channelSessionId: SESSAO,
    postId: POST,
    commentId: COMENTARIO,
    message: "Oi, mandei no direct.",
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  credsMock.mockReset();
  credsMock.mockResolvedValue({ accountId: CONTA, apiKey: "chave-de-teste", baseUrl: "https://zernio.test/api" });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("o contrato de sucesso do provedor", () => {
  it("200 com status success e messageId: envia de verdade", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ status: "success", messageId: "msg-1", commentId: COMENTARIO, platform: "instagram" }),
        { status: 200 },
      ),
    );
    const r = await respostaDoProvedor();
    expect(r).toMatchObject({ enviado: true, messageId: "msg-1" });
  });

  it("200 com corpo vazio/ilegível: resultado incerto, nunca sucesso", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 200 }));
    const r = await respostaDoProvedor();
    expect(r).toMatchObject({ enviado: false, motivo: "resultado_incerto", statusHttp: 200 });
  });

  it("200 cujo corpo é cortado no meio: resultado incerto", async () => {
    const fluxo = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"status":"success","messageId":"msg-1"'));
        c.error(new Error("connection reset"));
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(fluxo, { status: 200 }));
    const r = await respostaDoProvedor();
    expect(r).toMatchObject({ enviado: false, motivo: "resultado_incerto", statusHttp: 200 });
  });

  it("200 com status diferente de success: resultado incerto", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "sent", messageId: "msg-1" }), { status: 200 }),
    );
    const r = await respostaDoProvedor();
    expect(r).toMatchObject({ enviado: false, motivo: "resultado_incerto" });
  });

  it("429 not_sent guarda o Retry-After em segundos", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ details: { privateReplyOutcome: "not_sent" } }), {
        status: 429,
        headers: { "retry-after": "120" },
      }),
    );
    const r = await respostaDoProvedor();
    expect(r).toMatchObject({
      enviado: false,
      motivo: "limite_do_provedor",
      statusHttp: 429,
      retryAfterSeconds: 120,
    });
  });
});

describe("o log não guarda dado pessoal do provedor", () => {
  it("400 com e-mail e telefone na mensagem crua: só códigos e status no log", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: 100, message: "Cliente ana.sintetica@example.test +5511999990000" },
          platformError: {
            code: 100,
            error_subcode: 2534024,
            message: "telefone +5511999990000 e e-mail ana.sintetica@example.test",
          },
        }),
        { status: 400 },
      ),
    );
    const r = await respostaDoProvedor();
    expect(r).toMatchObject({ enviado: false, motivo: "janela_de_7_dias_expirada" });
    const registro = JSON.stringify(warn.mock.calls);
    expect(registro).not.toContain("ana.sintetica@example.test");
    expect(registro).not.toContain("+5511999990000");
    expect(registro).not.toContain("provider_message");
    expect(registro).toContain("platform_subcode");
    expect(registro).toContain("2534024");
  });
});