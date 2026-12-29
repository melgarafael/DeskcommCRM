import { generateKeyPairSync, sign } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { argumentos, bancoFalso, operacao, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({ confirmar: vi.fn() }));
vi.mock("./confirmar", () => ({ confirmarPagamento: h.confirmar }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { criarLinkDaMono, processarAvisoDaMono } from "./monobank-cobranca";
import { provedorDoPais } from "./vocabulario";

const par = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const chave = Buffer.from(par.publicKey.export({ type: "spki", format: "pem" })).toString("base64");
const corpo = Buffer.from('{"invoiceId":"inv-do-corpo","status":"success","amount":1}');
const assinatura = sign("sha256", corpo, par.privateKey).toString("base64");

const recebimento = {
  id: "rec-1",
  organization_id: "org-1",
  conversation_id: "conv-1",
  lead_id: null,
  provedor: "monobank",
  external_id: "inv-gravada",
  valor_cents: 4200,
  moeda: "UAH",
  status: "pendente" as const,
  pago_em: null,
};

let fiscal: Record<string, unknown>;
let banco: ReturnType<typeof bancoFalso>;

const responder = (c: Cadeia): Resposta => {
  if (c.tabela === "tenant_integrations" && operacao(c) === "select") {
    return { data: { oauth_access_token_encrypted: "\\x01", status: "healthy", store_metadata: { chave_publica: chave, fiscal } } };
  }
  return { data: [{ id: "rec-1" }] };
};
const mono = (status: string) =>
  vi.fn().mockImplementation(async (url: string) =>
    url.includes("/invoice/create")
      ? new Response(JSON.stringify({ invoiceId: "inv-nova", pageUrl: "https://pay.mbnk.biz/inv-nova" }))
      : url.includes("/pubkey")
        ? new Response(JSON.stringify({ key: chave }))
        : new Response(JSON.stringify({ invoiceId: "inv-gravada", status, amount: 4200, ccy: 980, reference: "rec-1" })),
  );
const escritas = () => banco.cadeias.filter((c) => c.tabela === "pagamento_recebimentos" && operacao(c) === "update");

beforeEach(() => {
  fiscal = { ativa: false, item_nome: "Оплата замовлення", item_codigo: "1", taxas: [] };
  banco = bancoFalso(responder, () => ({ data: "token-claro" }));
  h.confirmar.mockReset().mockResolvedValue({ ok: true, efeito: "duplicado", status: "paga" });
});

describe("provedorDoPais", () => {
  it("Ucrânia cobra pela monobank; o resto segue na InfinitePay", () => {
    expect(provedorDoPais("UA")).toBe("monobank");
    expect(provedorDoPais("BR")).toBe("infinitepay");
    expect(provedorDoPais(null)).toBe("infinitepay");
  });
});

describe("criarLinkDaMono", () => {
  it("cria a fatura e guarda o id dela no recebimento da empresa", async () => {
    const r = await criarLinkDaMono(banco.cliente as never, recebimento, "https://crm.example/a", mono("created"));

    expect(r).toEqual({ ok: true, link: "https://pay.mbnk.biz/inv-nova" });
    expect(argumentos(escritas()[0]!, "update")![0]).toEqual({ external_id: "inv-nova" });
  });

  it("com fiscalização ligada manda um item com o valor inteiro", async () => {
    fiscal = { ativa: true, item_nome: "Послуга", item_codigo: "A1", taxas: [8] };
    const fetcher = mono("created");

    await criarLinkDaMono(banco.cliente as never, recebimento, "https://crm.example/a", fetcher);

    expect(JSON.parse(fetcher.mock.calls[0]![1].body).merchantPaymInfo.basketOrder).toEqual([
      { name: "Послуга", qty: 1, sum: 4200, total: 4200, code: "A1", tax: [8] },
    ]);
  });

  it("cancela o recebimento quando o banco recusa", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("{}", { status: 400 }));

    const r = await criarLinkDaMono(banco.cliente as never, recebimento, "https://crm.example/a", fetcher);

    expect(r).toEqual({ ok: false, motivo: "pedido_recusado" });
    expect(argumentos(escritas()[0]!, "update")![0]).toEqual({ status: "cancelada" });
  });
});

describe("processarAvisoDaMono", () => {
  const aviso = (fetcher: ReturnType<typeof mono>, xSign: string | null = assinatura) =>
    processarAvisoDaMono(banco.cliente as never, recebimento, corpo, xSign, fetcher);

  it("sem assinatura válida não consulta a fatura nem marca nada", async () => {
    const fetcher = mono("success");

    await expect(aviso(fetcher, "Zm9yamFkYQ==")).resolves.toEqual({ efeito: "assinatura_invalida" });
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/status"))).toBe(false);
    expect(h.confirmar).not.toHaveBeenCalled();
  });

  it("confirma com o id gravado e o valor lido no banco, não os do corpo", async () => {
    await aviso(mono("success"));

    expect(h.confirmar.mock.calls[0]![1]).toMatchObject({ idNoProvedor: "inv-gravada", valorAvisadoCents: 4200 });
  });

  it("encerra o recebimento expirado só se ainda estiver pendente", async () => {
    await expect(aviso(mono("expired"))).resolves.toEqual({ efeito: "encerrado", status: "expirada" });

    expect(argumentos(escritas()[0]!, "update")![0]).toEqual({ status: "expirada" });
    expect(escritas()[0]!.passos).toContainEqual({ metodo: "eq", args: ["status", "pendente"] });
    expect(h.confirmar).not.toHaveBeenCalled();
  });

  it("situação intermediária não muda nada", async () => {
    await expect(aviso(mono("processing"))).resolves.toEqual({ efeito: "ignorado" });
    expect(escritas()).toHaveLength(0);
  });
});
