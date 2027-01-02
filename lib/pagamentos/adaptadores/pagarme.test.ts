import { afterEach, describe, expect, it, vi } from "vitest";

import { adaptadorDeRecebimento } from "./index";
import { adaptadorPagarme, USUARIO_DO_AVISO } from "./pagarme";
import { nadaFoiCriado, type ContextoDoRecebimento, type PedidoDeCobranca } from "./porta";

/** Contra um Pagar.me de mentira, nas formas da DOCUMENTAÇÃO da API v5 (30/12/2026). Nada aqui foi medido numa conta. */

const CHAVE = ["sk", "test", "ChaveDeMentira00"].join("_");
const CHAVE_REAL = ["sk", "ChaveDeMentira00"].join("_");
const CONTATO = "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
/** Exemplo público do manual do Banco Central (CRC confere). */
const PIX =
  "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D";

type Resposta = { status?: number; corpo?: unknown } | "rede_caiu";

/** Lista de respostas = uma por chamada; a última se repete. */
function pagarme(rotas: Record<string, Resposta | Resposta[]>, extra: Partial<ContextoDoRecebimento> = {}) {
  const chamadas: { rota: string; url: URL; corpo: Record<string, unknown> | undefined; auth: string | null }[] = [];
  const falso: typeof fetch = async (entrada, init) => {
    const url = new URL(String(entrada));
    const rota = `${init?.method ?? "GET"} ${url.pathname.replace(/^\/core\/v5/, "")}`;
    const vez = chamadas.filter((c) => c.rota === rota).length;
    chamadas.push({ rota, url, corpo: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, auth: new Headers(init?.headers).get("authorization") });
    const declarada = rotas[rota];
    const r = Array.isArray(declarada) ? declarada[Math.min(vez, declarada.length - 1)] : declarada;
    if (r === "rede_caiu") throw new TypeError("fetch failed");
    if (r === undefined) return Response.json({ message: "Not found" }, { status: 404 });
    return Response.json(r.corpo ?? {}, { status: r.status ?? 200 });
  };
  const ctx: ContextoDoRecebimento = { chave: CHAVE, marca: "a1b2", fetch: falso, esperar: async () => {}, ...extra };
  return { ctx, chamadas, rotas: () => chamadas.map((c) => c.rota) };
}

const pedidoLido = (charge: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  corpo: {
    id: "or_1",
    code: "REF1",
    created_at: "2026-12-30T12:00:00Z",
    metadata: { vence_em: "2027-01-05" },
    charges: [{ id: "ch_1", status: "pending", amount: 15010, last_transaction: { qr_code: PIX, qr_code_url: "https://api.pagar.me/qr.png" }, ...charge }],
    ...extra,
  },
});
const lista = (...data: unknown[]) => ({ corpo: { data } });
const pedido: PedidoDeCobranca = {
  pagador: { contatoRef: CONTATO, nome: "Maria", documento: "249.715.637-92", telefone: "+5511987654321" },
  valorCents: 15010,
  venceNoDia: "2027-01-05",
  descricao: "Consulta",
  referencia: "REF1",
};
const pix = adaptadorPagarme.instrumentos.pix_cobranca!;

afterEach(() => vi.restoreAllMocks());

describe("criar", () => {
  it("⭐ manda o pagador, o valor em centavos e a referência; devolve só o código Pix", async () => {
    const { ctx, chamadas } = pagarme({ "GET /customers": lista(), "POST /orders": pedidoLido() });
    expect(await pix.criarCobranca(ctx, pedido)).toMatchObject({
      provedorRef: "or_1", referencia: "REF1", situacao: "pendente", cobradoCents: 15010, pagoCents: 0, venceNoDia: "2027-01-05", pixCopiaECola: PIX, linkUrl: null,
    });
    const post = chamadas.find((c) => c.rota === "POST /orders")!;
    expect(post.auth).toBe(`Basic ${btoa(`${CHAVE}:`)}`);
    expect(post.corpo).toEqual({
      code: "REF1",
      items: [{ amount: 15010, description: "Consulta", quantity: 1, code: "REF1" }],
      customer: {
        name: "Maria", code: CONTATO, document: "24971563792", document_type: "CPF", type: "individual",
        phones: { mobile_phone: { country_code: "55", area_code: "11", number: "987654321" } },
      },
      payments: [{ payment_method: "pix", pix: { expires_at: "2027-02-04T23:59:59" } }],
      metadata: { vence_em: "2027-01-05" },
    });
  });

  it("cliente já cadastrado com documento é reusado; o de outra referência não", async () => {
    const semDocumento = { ...pedido.pagador, documento: null };
    const nosso = pagarme({ "GET /customers": lista({ id: "cus_1", code: CONTATO, document: "24971563792" }), "POST /orders": pedidoLido() });
    expect(await pix.faltaDoPagador(nosso.ctx, semDocumento)).toBeNull();
    await pix.criarCobranca(nosso.ctx, { ...pedido, pagador: semDocumento });
    expect(nosso.chamadas.at(-1)?.corpo).toMatchObject({ customer_id: "cus_1" });
    const alheio = pagarme({ "GET /customers": lista({ id: "cus_9", code: "outro", document: "24971563792" }) });
    expect(await pix.faltaDoPagador(alheio.ctx, semDocumento)).toBe("documento");
  });

  it("⭐ Pix que nasce recusado com 200 é recusa, e a reserva pode ser encerrada", async () => {
    const { ctx } = pagarme({ "GET /customers": lista(), "POST /orders": pedidoLido({ status: "failed" }) });
    const erro = await pix.criarCobranca(ctx, pedido).catch((e: unknown) => e);
    expect(erro).toMatchObject({ codigo: "pix_recusado" });
    expect(nadaFoiCriado(erro)).toBe(true);
  });

  it.each<[string, Resposta]>([["rede caiu", "rede_caiu"], ["500", { status: 500 }]])("⭐ %s ao criar: não repete e fica inconclusivo", async (_n, resposta) => {
    const { ctx, rotas } = pagarme({ "GET /customers": lista(), "POST /orders": resposta });
    const erro = await pix.criarCobranca(ctx, pedido).catch((e: unknown) => e);
    expect(nadaFoiCriado(erro)).toBe(false);
    expect(rotas().filter((r) => r === "POST /orders")).toHaveLength(1);
  });

  it("código que não confere não sai; sobra a imagem do QR, só se for https", async () => {
    const ruim = (url: string) => pagarme({ "GET /orders/or_1": pedidoLido({ last_transaction: { qr_code: `${PIX.slice(0, -1)}0`, qr_code_url: url } }) }).ctx;
    expect(await pix.lerMeiosDePagar(ruim("https://api.pagar.me/qr.png"), "or_1")).toEqual({ linkUrl: "https://api.pagar.me/qr.png", pixCopiaECola: null });
    expect(await pix.lerMeiosDePagar(ruim("http://localhost/qr.png"), "or_1")).toEqual({ linkUrl: null, pixCopiaECola: null });
  });
});

describe("ler a situação", () => {
  it.each([
    ["pending", {}, "pendente", 0, 0],
    ["paid", { paid_amount: 15010 }, "paga", 15010, 0],
    ["paid", {}, "paga", 15010, 0],
    ["underpaid", { paid_amount: 100 }, "paga", 100, 0],
    ["overpaid", { paid_amount: 20000 }, "paga", 20000, 0],
    ["underpaid", {}, "desconhecida", 0, 0],
    ["paid", { paid_amount: 15010, canceled_amount: 10 }, "paga", 15010, 10],
    ["canceled", {}, "cancelada", 0, 0],
    ["canceled", { paid_amount: 15010, canceled_amount: 15010 }, "estornada", 15010, 15010],
    ["failed", {}, "cancelada", 0, 0],
    ["chargedback", { paid_amount: 15010 }, "contestada", 15010, 0],
    ["inventada", {}, "desconhecida", 0, 0],
  ])("%s %o → %s", async (status, extra, situacao, pagoCents, estornadoCents) => {
    const { ctx } = pagarme({ "GET /orders/or_1": pedidoLido({ status, ...extra }) });
    expect(await pix.lerCobranca(ctx, "or_1")).toMatchObject({ situacao, pagoCents, estornadoCents });
  });

  it("busca pela referência devolve só as nossas, da mais antiga para a mais nova", async () => {
    const { ctx } = pagarme({
      "GET /orders": lista({ id: "or_2", code: "REF1", created_at: "2026-12-30T13:00:00Z" }, { id: "or_1", code: "REF1", created_at: "2026-12-30T12:00:00Z" }, { id: "or_3", code: "OUTRA" }),
      "GET /orders/or_1": pedidoLido(),
      "GET /orders/or_2": pedidoLido({}, { id: "or_2" }),
    });
    expect((await pix.buscarPorReferencia(ctx, "REF1")).map((c) => c.provedorRef)).toEqual(["or_1", "or_2"]);
  });
});

describe("cancelar", () => {
  it("⭐ cobrança paga NUNCA é cancelada: lá isso devolve o dinheiro", async () => {
    const { ctx, rotas } = pagarme({ "GET /orders/or_1": pedidoLido({ status: "paid", paid_amount: 15010 }), "DELETE /charges/ch_1": {} });
    expect(await pix.cancelarCobranca(ctx, "or_1")).toMatchObject({ cancelada: false, lida: { situacao: "paga" } });
    expect(rotas()).not.toContain("DELETE /charges/ch_1");
  });

  it("pendente é cancelada e relida; paga no meio do caminho aparece como devolvida", async () => {
    const limpa = pagarme({ "GET /orders/or_1": [pedidoLido(), pedidoLido({ status: "canceled" })], "DELETE /charges/ch_1": {} });
    expect(await pix.cancelarCobranca(limpa.ctx, "or_1")).toEqual({ cancelada: true });
    const corrida = pagarme({ "GET /orders/or_1": [pedidoLido(), pedidoLido({ status: "canceled", paid_amount: 15010, canceled_amount: 15010 })], "DELETE /charges/ch_1": {} });
    expect(await pix.cancelarCobranca(corrida.ctx, "or_1")).toMatchObject({ cancelada: false, lida: { situacao: "estornada" } });
  });

  it("sem resposta ao cancelar, o erro sobe e nada é repetido", async () => {
    const { ctx, rotas } = pagarme({ "GET /orders/or_1": pedidoLido(), "DELETE /charges/ch_1": "rede_caiu" });
    await expect(pix.cancelarCobranca(ctx, "or_1")).rejects.toMatchObject({ transitorio: true });
    expect(rotas().filter((r) => r.startsWith("DELETE"))).toHaveLength(1);
  });
});

describe("conexão", () => {
  it("o modo sai do prefixo, e a mesma chave é sempre a mesma conta", async () => {
    const { ctx } = pagarme({ "GET /orders": lista() });
    const a = await adaptadorPagarme.testarConexao(ctx);
    expect(a).toMatchObject({ ok: true, modo: "teste" });
    expect(await adaptadorPagarme.testarConexao(ctx)).toEqual(a);
    expect(JSON.stringify(a)).not.toContain(CHAVE);
    expect(adaptadorPagarme.modoDaChave(CHAVE_REAL)).toBe("producao");
    expect(adaptadorPagarme.modoDaChave("pk_test_ChaveDeMentira00")).toBeNull();
    expect(adaptadorDeRecebimento("pagarme")).toBe(adaptadorPagarme);
  });

  it.each([[401, "chave_invalida"], [403, "sem_permissao"], [500, "provedor_fora"]])("%i → %s", async (status, motivo) => {
    expect(await adaptadorPagarme.testarConexao(pagarme({ "GET /orders": { status } }).ctx)).toEqual({ ok: false, motivo });
  });

  it("⭐ chave de produção nunca vai para outro endereço", async () => {
    const { ctx, chamadas } = pagarme({}, { chave: CHAVE_REAL, baseUrl: "http://127.0.0.1:9" });
    expect(await adaptadorPagarme.testarConexao(ctx)).toEqual({ ok: false, motivo: "chave_invalida" });
    expect(chamadas).toHaveLength(0);
  });
});

describe("aviso", () => {
  const com = (senha: string) => new Headers({ authorization: `Basic ${btoa(`${USUARIO_DO_AVISO}:${senha}`)}` });
  it("⭐ só com a senha certa, e aponta para o pedido nos dois formatos", () => {
    const deCobranca = JSON.stringify({ id: "hook_1", type: "charge.paid", data: { id: "ch_1", code: "REF1", order: { id: "or_1", code: "REF1" } } });
    const dePedido = JSON.stringify({ id: "hook_2", type: "order.canceled", data: { id: "or_1", code: "REF1" } });
    expect(adaptadorPagarme.verificarAviso(deCobranca, com("s3"), "s3")).toEqual({ eventoId: "hook_1", tipo: "charge.paid", provedorRef: "or_1", referencia: "REF1" });
    expect(adaptadorPagarme.verificarAviso(dePedido, com("s3"), "s3")).toMatchObject({ provedorRef: "or_1" });
    expect(adaptadorPagarme.verificarAviso(deCobranca, com("outra"), "s3")).toBeNull();
    expect(adaptadorPagarme.verificarAviso(deCobranca, new Headers(), "s3")).toBeNull();
    expect(adaptadorPagarme.verificarAviso(deCobranca, com(""), "")).toBeNull();
    expect(adaptadorPagarme.verificarAviso("{", com("s3"), "s3")).toMatchObject({ eventoId: "", provedorRef: null });
  });

  it("o cadastro é sempre à mão, com usuário", async () => {
    expect(await adaptadorPagarme.prepararAviso(pagarme({}).ctx, { url: "https://x/y", segredo: "s", email: "e" })).toMatchObject({ manual: { url: "https://x/y", usuario: USUARIO_DO_AVISO } });
  });
});
