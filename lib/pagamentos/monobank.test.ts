import { generateKeyPairSync, sign } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { ErroDaMono, assinaturaValida, chavePublica, consultarFatura, criarFatura, situacaoDaMono } from "./monobank";

const resposta = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status });
const TOKEN = "token-de-teste";

describe("criarFatura", () => {
  const entrada = {
    valorCents: 4200,
    referencia: "rec-1",
    destino: "Оплата замовлення",
    urlDoAviso: "https://crm.example/aviso?r=1&t=2",
  };

  it("manda o valor em copiykas, em UAH, com o token só no cabeçalho", async () => {
    const fetcher = vi.fn().mockResolvedValue(resposta(200, { invoiceId: "inv-1", pageUrl: "https://pay.mbnk.biz/inv-1" }));

    const r = await criarFatura(TOKEN, entrada, fetcher);

    expect(r).toEqual({ faturaId: "inv-1", linkDePagamento: "https://pay.mbnk.biz/inv-1" });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.monobank.ua/api/merchant/invoice/create");
    expect(url).not.toContain(TOKEN);
    expect(init.headers["X-Token"]).toBe(TOKEN);
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body)).toEqual({
      amount: 4200,
      ccy: 980,
      merchantPaymInfo: { reference: "rec-1", destination: "Оплата замовлення" },
      webHookUrl: entrada.urlDoAviso,
    });
  });

  it.each([429, 500, 502])("não repete o POST depois de HTTP %i", async (status) => {
    const fetcher = vi.fn().mockResolvedValue(resposta(status, {}));

    await expect(criarFatura(TOKEN, entrada, fetcher)).rejects.toMatchObject({ motivo: "indisponivel" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("não repete o POST quando a rede cai", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error(`falhou ${TOKEN}`));

    const erro = await criarFatura(TOKEN, entrada, fetcher).catch((e) => e);

    expect(erro).toBeInstanceOf(ErroDaMono);
    expect(erro.message).not.toContain(TOKEN);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("distingue token recusado", async () => {
    const fetcher = vi.fn().mockResolvedValue(resposta(403, { errCode: "FORBIDDEN" }));

    await expect(criarFatura(TOKEN, entrada, fetcher)).rejects.toMatchObject({ motivo: "token_recusado" });
  });

  it("recusa resposta sem link https", async () => {
    const fetcher = vi.fn().mockResolvedValue(resposta(200, { invoiceId: "inv-1", pageUrl: "javascript:alert(1)" }));

    await expect(criarFatura(TOKEN, entrada, fetcher)).rejects.toMatchObject({ motivo: "resposta_invalida" });
  });
});

describe("consultarFatura", () => {
  it("relê situação, valor e referência no banco", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      resposta(200, { invoiceId: "inv/1", status: "success", amount: 4200, ccy: 980, reference: "rec-1" }),
    );

    const r = await consultarFatura(TOKEN, "inv/1", fetcher);

    expect(r).toEqual({ faturaId: "inv/1", situacao: "paga", valorCents: 4200, moeda: "UAH", referencia: "rec-1" });
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.monobank.ua/api/merchant/invoice/status?invoiceId=inv%2F1");
  });

  it("recusa resposta de outra fatura", async () => {
    const fetcher = vi.fn().mockResolvedValue(resposta(200, { invoiceId: "outra", status: "success", amount: 1, ccy: 980 }));

    await expect(consultarFatura(TOKEN, "inv-1", fetcher)).rejects.toMatchObject({ motivo: "resposta_invalida" });
  });
});

describe("situacaoDaMono", () => {
  it.each([
    ["success", "paga"],
    ["expired", "expirada"],
    ["reversed", "estornada"],
    ["created", "pendente"],
    ["processing", "pendente"],
    ["hold", "pendente"],
    ["failure", "pendente"],
    ["estado-novo", "pendente"],
  ])("%s → %s", (daMono, nossa) => {
    expect(situacaoDaMono(daMono)).toBe(nossa);
  });
});

describe("fiscalização", () => {
  it("manda a cesta quando há itens, e não a manda sem eles", async () => {
    const fetcher = vi.fn().mockImplementation(async () => resposta(200, { invoiceId: "i", pageUrl: "https://pay.mbnk.biz/i" }));
    const base = { valorCents: 4200, referencia: "r", destino: "d", urlDoAviso: "https://crm.example/a" };
    const item = { name: "Послуга", qty: 1, sum: 4200, code: "1", tax: [8] };

    await criarFatura(TOKEN, { ...base, itens: [item] }, fetcher);
    await criarFatura(TOKEN, base, fetcher);

    expect(JSON.parse(fetcher.mock.calls[0]![1].body).merchantPaymInfo.basketOrder).toEqual([item]);
    expect(JSON.parse(fetcher.mock.calls[1]![1].body).merchantPaymInfo).not.toHaveProperty("basketOrder");
  });
});

describe("assinatura do aviso", () => {
  const par = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const chave = Buffer.from(par.publicKey.export({ type: "spki", format: "pem" })).toString("base64");
  const corpo = Buffer.from('{"invoiceId":"i","status":"success"}');
  const assinatura = sign("sha256", corpo, par.privateKey).toString("base64");

  it("aceita o corpo assinado pelo banco", () => {
    expect(assinaturaValida(chave, assinatura, corpo)).toBe(true);
  });

  it("recusa corpo alterado, assinatura ausente e chave ilegível", () => {
    expect(assinaturaValida(chave, assinatura, Buffer.from("{}"))).toBe(false);
    expect(assinaturaValida(chave, null, corpo)).toBe(false);
    expect(assinaturaValida("lixo", assinatura, corpo)).toBe(false);
  });

  it("busca a chave pública do lojista", async () => {
    const fetcher = vi.fn().mockResolvedValue(resposta(200, { key: chave }));

    await expect(chavePublica(TOKEN, fetcher)).resolves.toBe(chave);
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.monobank.ua/api/merchant/pubkey");
  });
});
