import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { adaptadorAppmax } from "./appmax";
import { adaptadorDeRecebimento } from "./index";
import { nadaFoiCriado, type ContextoDoRecebimento, type PedidoDeCobranca } from "./porta";

const CRED_TESTE = JSON.stringify({
  ambiente: "teste",
  client_id: "merchant-test-id",
  client_secret: "merchant-test-secret",
});
const CRED_PRODUCAO = JSON.stringify({
  ambiente: "producao",
  client_id: "merchant-prod-id",
  client_secret: "merchant-prod-secret",
});
const SEGREDO = "segredo-do-apphook-appmax";
const CONTATO = "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const CPF = "249.715.637-92";
/** Exemplo público do manual do Banco Central (CRC confere). */
const PIX =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";

type Resposta = { status?: number; corpo?: unknown } | "rede_caiu";
type Chamada = {
  rota: string;
  headers: Headers;
  corpo: Record<string, unknown> | undefined;
};

function appmax(rotas: Record<string, Resposta>, extraCtx: Partial<ContextoDoRecebimento> = {}) {
  const chamadas: Chamada[] = [];
  const falso: typeof fetch = async (entrada, init) => {
    const url = new URL(String(entrada));
    const rota = `${init?.method ?? "GET"} ${url.pathname}`;
    const headers = new Headers(init?.headers);
    const corpo = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    chamadas.push({ rota, headers, corpo });
    const r = rotas[rota];
    if (r === "rede_caiu") throw new TypeError("fetch failed");
    if (r === undefined) return new Response(null, { status: 404 });
    return Response.json(r.corpo ?? {}, { status: r.status ?? 200 });
  };
  const ctx: ContextoDoRecebimento = {
    chave: CRED_TESTE,
    marca: "a1b2",
    fetch: falso,
    esperar: async () => {},
    ...extraCtx,
  };
  return { ctx, chamadas, rotas: () => chamadas.map((c) => c.rota) };
}

const pedido: PedidoDeCobranca = {
  pagador: { contatoRef: CONTATO, nome: "Maria", documento: CPF },
  valorCents: 15010,
  venceNoDia: "2027-01-10",
  descricao: "Consulta",
  referencia: "REF12345678901234567",
};
const pix = adaptadorAppmax.instrumentos.pix_cobranca!;

const assinar = (corpo: string, segredo = SEGREDO) =>
  createHmac("sha256", segredo).update(corpo, "utf8").digest("hex");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("credencial e conexão", () => {
  it("modoDaChave reconhece JSON válido de teste e produção e recusa formatos inválidos", () => {
    expect(adaptadorAppmax.modoDaChave(CRED_TESTE)).toBe("teste");
    expect(adaptadorAppmax.modoDaChave(CRED_PRODUCAO)).toBe("producao");
    expect(adaptadorAppmax.modoDaChave("nao-e-json")).toBeNull();
    expect(adaptadorAppmax.modoDaChave(JSON.stringify({ ambiente: "teste", client_id: "x" }))).toBeNull();
  });

  it("testarConexao troca token OAuth2 e devolve prontidão nao_lido", async () => {
    const { ctx } = appmax({ "POST /oauth2/token": { corpo: { access_token: "tok_123" } } });
    expect(await adaptadorAppmax.testarConexao(ctx)).toEqual({
      ok: true,
      modo: "teste",
      conta: { id: "merchant-test-id", nome: null },
      prontidao: {
        conta_aprovada: "nao_lido",
        chave_pix: "nao_lido",
        limite_diario: "nao_lido",
      },
    });
  });

  it.each([
    [{ status: 401 }, "chave_invalida"],
    [{ status: 403 }, "sem_permissao"],
    [{ status: 503 }, "provedor_fora"],
    ["rede_caiu" as const, "provedor_fora"],
  ])("testarConexao mapeia falha %j → %s", async (resposta, motivo) => {
    const { ctx } = appmax({ "POST /oauth2/token": resposta });
    expect(await adaptadorAppmax.testarConexao(ctx)).toEqual({ ok: false, motivo });
  });

  it("recusa credencial de produção quando baseUrl de loopback está configurada", async () => {
    const { ctx, chamadas } = appmax({}, { chave: CRED_PRODUCAO, baseUrl: "http://127.0.0.1:4010" });
    expect(await adaptadorAppmax.testarConexao(ctx)).toEqual({ ok: false, motivo: "chave_invalida" });
    expect(chamadas).toHaveLength(0);
  });
});

describe("criar a cobrança em duas chamadas com Idempotency-Key", () => {
  it("valida falta ou invalidez do CPF antes de chamar a API", async () => {
    const { ctx, chamadas } = appmax({});
    expect(await pix.faltaDoPagador(ctx, { ...pedido.pagador, documento: null })).toBe("documento");
    expect(await pix.faltaDoPagador(ctx, { ...pedido.pagador, documento: "111.111.111-11" })).toBe("documento_invalido");
    expect(await pix.faltaDoPagador(ctx, pedido.pagador)).toBeNull();
    expect(chamadas).toHaveLength(0);
  });

  it("cria pedido via POST /v1/orders e Pix via POST /v1/payments/pix com metadata e expiração", async () => {
    const { ctx, chamadas } = appmax({
      "POST /oauth2/token": { corpo: { access_token: "tok_abc" } },
      "POST /v1/orders": { corpo: { id: 99042, status: "pendente", total: 150.1 } },
      "POST /v1/payments/pix": { corpo: { pix_emv: PIX } },
    });

    const r = await pix.criarCobranca(ctx, pedido);
    expect(r).toMatchObject({
      provedorRef: "99042",
      referencia: pedido.referencia,
      situacao: "pendente",
      cobradoCents: 15010,
      pagoCents: 0,
      linkUrl: null,
      pixCopiaECola: PIX,
      venceNoDia: "2027-01-10",
    });

    const orderCall = chamadas.find((c) => c.rota === "POST /v1/orders")!;
    expect(orderCall.headers.get("Idempotency-Key")).toBe(`appmax-order-${pedido.referencia}`);
    expect(orderCall.headers.get("authorization")).toBe("Bearer tok_abc");
    expect(orderCall.corpo?.metadata).toEqual({
      referencia: pedido.referencia,
      contato_ref: CONTATO,
    });

    const pixCall = chamadas.find((c) => c.rota === "POST /v1/payments/pix")!;
    expect(pixCall.headers.get("Idempotency-Key")).toBe(`appmax-pix-${pedido.referencia}`);
    expect(pixCall.corpo).toEqual({
      order_id: 99042,
      document_number: "24971563792",
      expiration_date: "2027-01-10 23:59:59",
    });
  });

  it("código Pix ausente ou inválido não perde o provedorRef do pedido já criado", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx } = appmax({
      "POST /oauth2/token": { corpo: { access_token: "tok_abc" } },
      "POST /v1/orders": { corpo: { id: 99042, status: "pendente", total: 150.1 } },
      "POST /v1/payments/pix": { corpo: { pix_emv: PIX.slice(0, -1) + "0" } },
    });

    const r = await pix.criarCobranca(ctx, pedido);
    expect(r).toMatchObject({ provedorRef: "99042", pixCopiaECola: null });
  });

  it("409 IDEMPOTENCY_KEY_IN_PROGRESS sobe como inconclusivo (nadaFoiCriado === false)", async () => {
    const { ctx } = appmax({
      "POST /oauth2/token": { corpo: { access_token: "tok_abc" } },
      "POST /v1/orders": { status: 409, corpo: { code: "IDEMPOTENCY_KEY_IN_PROGRESS" } },
    });

    const erro = await pix.criarCobranca(ctx, pedido).catch((e: unknown) => e);
    expect(erro).toMatchObject({ codigo: "idempotencia_em_andamento", transitorio: true });
    expect(nadaFoiCriado(erro)).toBe(false);
  });

  it("queda de rede em POST /v1/orders não repete e sobe como inconclusivo", async () => {
    const { ctx, rotas } = appmax({
      "POST /oauth2/token": { corpo: { access_token: "tok_abc" } },
      "POST /v1/orders": "rede_caiu",
    });

    const erro = await pix.criarCobranca(ctx, pedido).catch((e: unknown) => e);
    expect(rotas().filter((r) => r === "POST /v1/orders")).toHaveLength(1);
    expect(nadaFoiCriado(erro)).toBe(false);
  });
});

describe("ler cobrança, meios e cancelamento", () => {
  it.each([
    ["pendente", "pendente", 0],
    ["aprovado", "paga", 15010],
    ["integrado", "paga", 15010],
    ["cancelado", "cancelada", 0],
    ["estorno_pendente", "em_estorno", 15010],
    ["estornado", "estornada", 15010],
    ["chargeback", "contestada", 15010],
    ["status_futuro", "desconhecida", 0],
  ])("status %s → %s", async (status, situacao, pagoCents) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx } = appmax({
      "POST /oauth2/token": { corpo: { access_token: "tok_abc" } },
      "GET /v1/orders/99042": {
        corpo: { id: 99042, status, total: 150.1, paid_at: "2027-01-02T12:00:00Z", expiration_date: "2027-01-10" },
      },
    });
    expect(await pix.lerCobranca(ctx, "99042")).toMatchObject({ situacao, pagoCents });
  });

  it("404 na leitura devolve null", async () => {
    const { ctx } = appmax({ "POST /oauth2/token": { corpo: { access_token: "tok_abc" } } });
    expect(await pix.lerCobranca(ctx, "inexistente")).toBeNull();
  });

  it("buscarPorReferencia devolve [] enquanto aguarda decisão do método de recuperação", async () => {
    const { ctx, chamadas } = appmax({});
    expect(await pix.buscarPorReferencia(ctx, pedido.referencia)).toEqual([]);
    expect(chamadas).toHaveLength(0);
  });
});

describe("aviso (Apphook HMAC-SHA256) e registro", () => {
  it("prepararAviso devolve instrução manual com URL e eventos", async () => {
    const { ctx } = appmax({});
    const aviso = await adaptadorAppmax.prepararAviso(ctx, {
      url: "https://crm.exemplo.com/api/v1/webhooks/pagamentos/appmax?l=1",
      segredo: SEGREDO,
      email: "a@b.com",
    });
    expect(aviso).toMatchObject({
      manual: {
        url: "https://crm.exemplo.com/api/v1/webhooks/pagamentos/appmax?l=1",
        eventos: expect.arrayContaining(["OrderPaid", "OrderApproved", "OrderRefunded"]),
      },
    });
  });

  it("verificarAviso valida HMAC-SHA256 em Signature e extrai pista do pedido", () => {
    const corpo = JSON.stringify({
      event_id: "evt_123",
      event: "OrderPaid",
      data: { id: 99042, metadata: { referencia: pedido.referencia } },
    });
    expect(adaptadorAppmax.verificarAviso(corpo, new Headers({ signature: assinar(corpo) }), SEGREDO)).toEqual({
      eventoId: "evt_123",
      tipo: "OrderPaid",
      provedorRef: "99042",
      referencia: pedido.referencia,
    });
    expect(adaptadorAppmax.verificarAviso(corpo, new Headers({ signature: assinar(corpo, "outro") }), SEGREDO)).toBeNull();
    expect(adaptadorAppmax.verificarAviso(corpo, new Headers(), SEGREDO)).toBeNull();
    expect(adaptadorAppmax.verificarAviso("{invalido", new Headers({ signature: assinar("{invalido") }), SEGREDO)).toEqual({
      eventoId: "",
      tipo: "DESCONHECIDO",
      provedorRef: null,
      referencia: null,
    });
  });

  it("registro expõe appmax", () => {
    expect(adaptadorDeRecebimento("appmax")).toBe(adaptadorAppmax);
  });
});
