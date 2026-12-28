import { afterEach, describe, expect, it, vi } from "vitest";

import { ErroDoProvedor } from "@/lib/cobranca/provedores/contrato";

import { adaptadorAsaas } from "./asaas";
import { adaptadorDeRecebimento } from "./index";
import { nadaFoiCriado, type ContextoDoRecebimento, type PedidoDeCobranca } from "./porta";

/** Contra um Asaas de mentira, nas formas gravadas na conta de teste em 17/12/2026. */

const CHAVE = ["$aact", "hmlg", "000ChaveDeMentiraDoSandbox00"].join("_");
const CONTATO = "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const CPF = "249.715.637-92";
/** Exemplo público do manual do Banco Central (CRC confere). */
const PIX =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";

type Resposta = { status?: number; corpo?: unknown } | "rede_caiu";
type Chamada = { rota: string; url: URL; corpo: Record<string, unknown> | undefined };

function asaas(rotas: Record<string, Resposta>) {
  const chamadas: Chamada[] = [];
  const falso: typeof fetch = async (entrada, init) => {
    const url = new URL(String(entrada));
    const rota = `${init?.method ?? "GET"} ${url.pathname.replace(/^\/v3/, "")}`;
    chamadas.push({ rota, url, corpo: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const r = rotas[rota];
    if (r === "rede_caiu") throw new TypeError("fetch failed");
    // Rota não declarada responde como o Asaas de verdade: 404 SEM corpo.
    if (r === undefined) return new Response(null, { status: 404 });
    return Response.json(r.corpo ?? {}, { status: r.status ?? 200 });
  };
  const ctx: ContextoDoRecebimento = { chave: CHAVE, marca: "a1b2", fetch: falso, esperar: async () => {} };
  return { ctx, chamadas, rotas: () => chamadas.map((c) => c.rota) };
}

const lista = (...data: unknown[]): Resposta => ({ corpo: { data } });
const cobranca = (extra: Record<string, unknown> = {}) => ({
  id: "pay_1",
  status: "PENDING",
  deleted: false,
  value: 150.1,
  dueDate: "2026-12-30",
  externalReference: "REF1",
  invoiceUrl: "https://sandbox.asaas.com/i/1",
  ...extra,
});
const CLIENTE = { id: "cus_1", cpfCnpj: "24971563792", externalReference: CONTATO, deleted: false };
const QR = { "GET /payments/pay_1/pixQrCode": { corpo: { payload: PIX, expirationDate: "2027-12-30 23:59:59" } } };
const pedido: PedidoDeCobranca = {
  pagador: { contatoRef: CONTATO, nome: "Maria", documento: CPF },
  valorCents: 15010,
  venceNoDia: "2026-12-30",
  descricao: "Consulta",
  referencia: "REF1",
};
const pix = adaptadorAsaas.instrumentos.pix_cobranca!;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("criar a cobrança", () => {
  it("⭐ cadastra o pagador sem notificação do Asaas e devolve link e copia e cola", async () => {
    const { ctx, chamadas } = asaas({
      "GET /customers": lista(),
      "POST /customers": { corpo: { id: "cus_1" } },
      "POST /payments": { corpo: cobranca() },
      ...QR,
    });
    const r = await pix.criarCobranca(ctx, pedido);
    expect(r).toMatchObject({ provedorRef: "pay_1", situacao: "pendente", cobradoCents: 15010, pagoCents: 0, pixCopiaECola: PIX });
    expect(r.linkUrl).toBe("https://sandbox.asaas.com/i/1");
    expect(chamadas.find((c) => c.rota === "POST /customers")?.corpo).toEqual({
      name: "Maria",
      cpfCnpj: "24971563792",
      externalReference: CONTATO,
      notificationDisabled: true,
    });
    expect(chamadas.find((c) => c.rota === "POST /payments")?.corpo).toMatchObject({ billingType: "PIX", value: 150.1, externalReference: "REF1" });
  });

  it("cadastro que já tem documento é reusado, e o CPF não é pedido de novo", async () => {
    const { ctx, rotas } = asaas({ "GET /customers": lista(CLIENTE), "POST /payments": { corpo: cobranca() }, ...QR });
    const pagador = { ...pedido.pagador, documento: null };
    expect(await pix.faltaDoPagador(ctx, pagador)).toBeNull();
    await pix.criarCobranca(ctx, { ...pedido, pagador });
    expect(rotas()).not.toContain("POST /customers");
  });

  it("cadastro de outra referência não é adotado, mesmo que o gateway o devolva", async () => {
    const { ctx } = asaas({ "GET /customers": lista({ ...CLIENTE, externalReference: "de-outro-sistema" }) });
    expect(await pix.faltaDoPagador(ctx, { ...pedido.pagador, documento: null })).toBe("documento");
  });

  it("documento com dígito errado para antes de qualquer chamada", async () => {
    const { ctx, chamadas } = asaas({});
    expect(await pix.faltaDoPagador(ctx, { ...pedido.pagador, documento: "111.111.111-11" })).toBe("documento_invalido");
    expect(chamadas).toHaveLength(0);
  });

  it("⭐ código Pix indisponível não perde a cobrança que já existe", async () => {
    const { ctx } = asaas({ "GET /customers": lista(CLIENTE), "POST /payments": { corpo: cobranca() } });
    expect(await pix.criarCobranca(ctx, pedido)).toMatchObject({ provedorRef: "pay_1", pixCopiaECola: null });
  });

  it.each([
    ["que não confere", { payload: PIX.slice(0, -1) + "0", expirationDate: "2027-12-30 23:59:59" }],
    ["que morre antes do vencimento (conta sem chave Pix)", { payload: PIX, expirationDate: "2026-12-28 23:59:59" }],
  ])("código %s não sai; o link sai", async (_nome, corpo) => {
    const { ctx } = asaas({ "GET /payments/pay_1": { corpo: cobranca() }, "GET /payments/pay_1/pixQrCode": { corpo } });
    expect(await pix.lerMeiosDePagar(ctx, "pay_1")).toEqual({ linkUrl: "https://sandbox.asaas.com/i/1", pixCopiaECola: null });
  });

  it("link que não é https não sai", async () => {
    const { ctx } = asaas({ "GET /payments/pay_1": { corpo: cobranca({ invoiceUrl: "javascript:alert(1)" }) }, ...QR });
    expect((await pix.lerMeiosDePagar(ctx, "pay_1")).linkUrl).toBeNull();
  });

  it("⭐ rede que cai no POST: não repete, e o erro é inconclusivo", async () => {
    const { ctx, rotas } = asaas({ "GET /customers": lista(CLIENTE), "POST /payments": "rede_caiu" });
    const erro = await pix.criarCobranca(ctx, pedido).catch((e: unknown) => e);
    expect(rotas().filter((r) => r === "POST /payments")).toHaveLength(1);
    expect(nadaFoiCriado(erro)).toBe(false);
  });

  it.each([
    [new ErroDoProvedor(400, "invalid_object", false), true],
    [new ErroDoProvedor(429, "rate_limit", true), true],
    [new ErroDoProvedor(null, "documento_obrigatorio", false), true],
    [new ErroDoProvedor(null, "sem_resposta", true), false],
    [new ErroDoProvedor(408, "recusado", false), false],
    [new ErroDoProvedor(502, "provedor_fora", true), false],
    [new ErroDoProvedor(200, "resposta_invalida", false), false],
    [new Error("outro"), false],
  ])("nadaFoiCriado(%s) = %s", (erro, esperado) => {
    expect(nadaFoiCriado(erro)).toBe(esperado);
  });
});

describe("ler a cobrança", () => {
  const lerCom = async (extra: Record<string, unknown>) =>
    pix.lerCobranca(asaas({ "GET /payments/pay_1": { corpo: cobranca(extra) } }).ctx, "pay_1");

  it.each([
    ["PENDING", "pendente", 0],
    ["OVERDUE", "atrasada", 0],
    ["RECEIVED", "paga", 15010],
    ["CONFIRMED", "paga", 15010],
    ["RECEIVED_IN_CASH", "paga", 15010],
    ["REFUND_IN_PROGRESS", "em_estorno", 15010],
    ["REFUNDED", "estornada", 15010],
    ["CHARGEBACK_REQUESTED", "contestada", 15010],
    ["ALGO_NOVO", "desconhecida", 0],
  ])("%s → %s", async (status, situacao, pagoCents) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await lerCom({ status })).toMatchObject({ situacao, pagoCents });
  });

  it("⭐ apagada continua PENDING no Asaas: `deleted` vence a situação", async () => {
    expect(await lerCom({ deleted: true })).toMatchObject({ situacao: "cancelada", pagoCents: 0 });
  });

  it("valor pago diferente do cobrado aparece nos dois campos", async () => {
    expect(await lerCom({ status: "RECEIVED", value: 100, originalValue: 150.1 })).toMatchObject({ cobradoCents: 15010, pagoCents: 10000 });
  });

  it("devolução em parte: segue paga, só com o que foi concluído", async () => {
    const refunds = [{ status: "DONE", value: 20 }, { status: "PENDING", value: 30 }];
    expect(await lerCom({ status: "RECEIVED", refunds })).toMatchObject({ situacao: "paga", estornadoCents: 2000 });
  });

  it("id que a conta não conhece (404 sem corpo) → null; chave recusada sobe", async () => {
    expect(await pix.lerCobranca(asaas({}).ctx, "pay_1")).toBeNull();
    const { ctx } = asaas({ "GET /payments/pay_1": { status: 401 } });
    await expect(pix.lerCobranca(ctx, "pay_1")).rejects.toMatchObject({ status: 401, credencialInvalida: true });
  });

  it("busca pela referência: só a exata, da mais antiga para a mais nova", async () => {
    const { ctx } = asaas({
      "GET /payments": lista(
        cobranca({ id: "pay_2", dateCreated: "2026-12-29" }),
        cobranca({ id: "pay_1", dateCreated: "2026-12-28" }),
        cobranca({ id: "pay_x", externalReference: "REF10" }),
      ),
    });
    expect((await pix.buscarPorReferencia(ctx, "REF1")).map((c) => c.provedorRef)).toEqual(["pay_1", "pay_2"]);
  });
});

describe("cancelar", () => {
  it("⭐ já paga: não cancela, e devolve o que foi relido", async () => {
    const { ctx } = asaas({
      "DELETE /payments/pay_1": { status: 400, corpo: { errors: [{ code: "invalid_action" }] } },
      "GET /payments/pay_1": { corpo: cobranca({ status: "RECEIVED" }) },
    });
    expect(await pix.cancelarCobranca(ctx, "pay_1")).toMatchObject({ cancelada: false, lida: { situacao: "paga" } });
  });

  it("apagada antes, ou inexistente, conta como cancelada; rede fora sobe", async () => {
    expect(await pix.cancelarCobranca(asaas({}).ctx, "pay_1")).toEqual({ cancelada: true });
    await expect(pix.cancelarCobranca(asaas({ "DELETE /payments/pay_1": "rede_caiu" }).ctx, "pay_1")).rejects.toMatchObject({ transitorio: true });
  });
});

describe("conectar a conta", () => {
  const CONTA = { "GET /myAccount/status/": { corpo: { id: "conta-1", general: "APPROVED" } } };

  it("lê identidade, modo e prontidão", async () => {
    const { ctx } = asaas({
      ...CONTA,
      "GET /myAccount/commercialInfo/": { corpo: { companyName: "Clínica Sol", name: "Sol LTDA" } },
      "GET /pix/addressKeys": lista(),
      "GET /payments/limits": { corpo: { creation: { daily: { limit: 10, used: 1, wasReached: false } } } },
    });
    expect(await adaptadorAsaas.testarConexao(ctx)).toEqual({
      ok: true,
      modo: "teste",
      conta: { id: "conta-1", nome: "Clínica Sol" },
      prontidao: { conta_aprovada: "ok", chave_pix: "falta", limite_diario: "ok" },
    });
  });

  it("⭐ leitura sem permissão é `nao_lido`, não `falta`, e não impede conectar", async () => {
    const { ctx } = asaas({ ...CONTA, "GET /pix/addressKeys": { status: 403 }, "GET /payments/limits": { status: 403 } });
    expect(await adaptadorAsaas.testarConexao(ctx)).toMatchObject({
      ok: true,
      conta: { nome: null },
      prontidao: { chave_pix: "nao_lido", limite_diario: "nao_lido" },
    });
  });

  it("chave recusada, sem permissão, fora do ar e fora do formato", async () => {
    const com = (r: Resposta) => adaptadorAsaas.testarConexao(asaas({ "GET /myAccount/status/": r }).ctx);
    expect(await com({ status: 401 })).toEqual({ ok: false, motivo: "chave_invalida" });
    expect(await com({ status: 403 })).toEqual({ ok: false, motivo: "sem_permissao" });
    expect(await com("rede_caiu")).toEqual({ ok: false, motivo: "provedor_fora" });
    const { ctx, chamadas } = asaas({});
    expect(await adaptadorAsaas.testarConexao({ ...ctx, chave: "qualquer" })).toEqual({ ok: false, motivo: "chave_invalida" });
    expect(chamadas).toHaveLength(0);
  });
});

describe("o aviso", () => {
  const AVISO = { url: "https://crm.exemplo.com.br/api/v1/webhooks/pagamento/asaas?l=abc", segredo: "segredo-de-teste", email: "dono@exemplo.com.br" };

  it("cadastra sem ordem e devolve só o id, nunca o segredo que o Asaas ecoa", async () => {
    const { ctx, chamadas } = asaas({ "POST /webhooks": { corpo: { id: "wh_1", authToken: AVISO.segredo } } });
    expect(await adaptadorAsaas.prepararAviso(ctx, AVISO)).toEqual({ avisoId: "wh_1" });
    expect(chamadas[0]?.corpo).toMatchObject({ url: AVISO.url, authToken: AVISO.segredo, sendType: "NON_SEQUENTIALLY" });
  });

  it("recusa definitiva vira passo manual; chave inválida sobe", async () => {
    expect(await adaptadorAsaas.prepararAviso(asaas({ "POST /webhooks": { status: 400 } }).ctx, AVISO)).toMatchObject({ manual: { url: AVISO.url } });
    await expect(adaptadorAsaas.prepararAviso(asaas({ "POST /webhooks": { status: 401 } }).ctx, AVISO)).rejects.toMatchObject({ status: 401 });
  });

  it("fila interrompida e aviso apagado são coisas diferentes", async () => {
    const { ctx } = asaas({ "GET /webhooks/wh_1": { corpo: { enabled: true, interrupted: true } } });
    expect(await adaptadorAsaas.lerAviso(ctx, "wh_1")).toEqual({ ligado: true, filaInterrompida: true });
    expect(await adaptadorAsaas.lerAviso(asaas({}).ctx, "wh_1")).toBeNull();
  });

  it("⭐ só o segredo certo passa; o id do evento sai inteiro", () => {
    const corpo = JSON.stringify({ id: "evt_abc&123", event: "PAYMENT_RECEIVED", payment: { id: "pay_1", externalReference: "REF1", status: "RECEIVED" } });
    const com = (token: string, c = corpo) => adaptadorAsaas.verificarAviso(c, new Headers({ "asaas-access-token": token }), AVISO.segredo);
    expect(com(AVISO.segredo)).toEqual({ eventoId: "evt_abc&123", tipo: "PAYMENT_RECEIVED", provedorRef: "pay_1", referencia: "REF1" });
    expect(com("errado")).toBeNull();
    expect(adaptadorAsaas.verificarAviso(corpo, new Headers(), AVISO.segredo)).toBeNull();
    // Autêntico e ilegível: pista vazia (200), senão o Asaas para a fila.
    expect(com(AVISO.segredo, "<html>")).toMatchObject({ provedorRef: null, referencia: null });
  });
});

it("o registro conhece o Asaas e não inventa os outros", () => {
  expect(adaptadorDeRecebimento("asaas")).toBe(adaptadorAsaas);
  expect(adaptadorDeRecebimento("stripe")).toBeNull();
  expect(adaptadorDeRecebimento("toString")).toBeNull();
});
