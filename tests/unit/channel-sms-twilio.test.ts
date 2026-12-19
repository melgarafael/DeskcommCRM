import { describe, expect, it, vi } from "vitest";

import {
  acharNumeroNaConta,
  apontarRecebimentoDoNumero,
  assinaturaDoSmsValida,
  enviarSms,
  formularioDoWebhook,
  lerSmsRecebido,
  motivoDaRecusa,
  partesDoSms,
  recebimentoDoNumero,
  SmsRecusado,
  usoDoMes,
} from "@/lib/channels/sms/twilio";

// Montado em pedaços de propósito: o literal inteiro tem a forma de um id de
// conta real e o scanner de segredos do GitHub recusa o push. É falso.
const CONTA = "AC" + "0123456789abcdef".repeat(2);
const CREDS = { accountSid: CONTA, authToken: "test_auth_token_123" };

describe("assinatura do webhook de SMS", () => {
  // Vetor de referência gerado pela biblioteca OFICIAL do fornecedor
  // (twilio@5, getExpectedTwilioSignature + validateRequest === true) — não
  // pela própria função testada, que provaria só que ela concorda consigo.
  const URL_PUBLICA = "https://crm.exemplo.com/api/v1/webhooks/channel/abc123";
  const PARAMS = {
    MessageSid: "SM0123456789abcdef0123456789abcdef",
    AccountSid: CONTA,
    From: "+14155550100",
    To: "+14155550199",
    Body: "Hi, quote for deck repair?",
    NumMedia: "0",
  };
  const ESPERADA = "kLdxkDVXA6LsughrFJGUA/D8uzc=";

  it("aceita a assinatura que a biblioteca oficial calcula", () => {
    expect(assinaturaDoSmsValida(CREDS.authToken, URL_PUBLICA, PARAMS, ESPERADA)).toBe(true);
  });

  it("recusa quando um parâmetro muda depois de assinado", () => {
    expect(
      assinaturaDoSmsValida(CREDS.authToken, URL_PUBLICA, { ...PARAMS, Body: "outro texto" }, ESPERADA),
    ).toBe(false);
  });

  it("recusa quando a URL não é a configurada no fornecedor", () => {
    expect(assinaturaDoSmsValida(CREDS.authToken, URL_PUBLICA + "x", PARAMS, ESPERADA)).toBe(false);
  });

  it("recusa com a chave errada", () => {
    expect(assinaturaDoSmsValida("outra_chave", URL_PUBLICA, PARAMS, ESPERADA)).toBe(false);
  });

  it("falha fechado sem chave ou sem cabeçalho", () => {
    expect(assinaturaDoSmsValida(null, URL_PUBLICA, PARAMS, ESPERADA)).toBe(false);
    expect(assinaturaDoSmsValida(CREDS.authToken, URL_PUBLICA, PARAMS, null)).toBe(false);
    expect(assinaturaDoSmsValida(CREDS.authToken, URL_PUBLICA, PARAMS, "")).toBe(false);
  });

  it("lê o corpo form-urlencoded do jeito que o fornecedor manda", () => {
    const raw = new URLSearchParams(PARAMS).toString();
    expect(formularioDoWebhook(raw)).toEqual(PARAMS);
    expect(assinaturaDoSmsValida(CREDS.authToken, URL_PUBLICA, formularioDoWebhook(raw), ESPERADA)).toBe(true);
  });
});

describe("leitura do SMS recebido", () => {
  const BASE = {
    MessageSid: "SM0123456789abcdef0123456789abcdef",
    AccountSid: CONTA,
    From: "+14155550100",
    To: "+14155550199",
    Body: "Need a quote",
    NumMedia: "0",
  };

  it("traduz para o vocabulário do CRM", () => {
    expect(lerSmsRecebido(BASE)).toEqual({
      ok: true,
      sms: {
        externalId: BASE.MessageSid,
        contaId: CONTA,
        de: "+14155550100",
        para: "+14155550199",
        texto: "Need a quote",
        quantidadeDeMidias: 0,
        midias: [],
      },
    });
  });

  it("aceita mensagem sem corpo (só mídia)", () => {
    const r = lerSmsRecebido({ ...BASE, Body: "", NumMedia: "1", MessageSid: "MM0123456789abcdef0123456789abcdef" });
    expect(r.ok && r.sms.texto === "" && r.sms.quantidadeDeMidias === 1).toBe(true);
  });

  it("aponta os campos fora do contrato em vez de aceitar", () => {
    const r = lerSmsRecebido({ ...BASE, From: "4155550100", MessageSid: "xx" });
    expect(r).toEqual({ ok: false, campos: expect.arrayContaining(["From", "MessageSid"]) });
  });
});

describe("envio de SMS", () => {
  function respostaFalsa(status: number, corpo: unknown) {
    return vi.fn(async () => new Response(JSON.stringify(corpo), { status }));
  }

  it("manda o formulário certo, com autenticação no cabeçalho, e devolve o id", async () => {
    const f = respostaFalsa(201, { sid: "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    const r = await enviarSms(CREDS, { de: "+14155550199", para: "+14155550100", texto: "Hello" }, f);
    expect(r).toEqual({ sid: "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });

    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${CONTA}/Messages.json`);
    expect(url).not.toContain(CREDS.authToken);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      "Basic " + Buffer.from(`${CONTA}:${CREDS.authToken}`).toString("base64"),
    );
    const form = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(form)).toEqual({ From: "+14155550199", To: "+14155550100", Body: "Hello" });
  });

  it("STOP do destinatário vira recusa com a categoria certa, sem a chave no texto", async () => {
    const f = respostaFalsa(400, { code: 21610, message: "Attempt to send to unsubscribed recipient" });
    const erro = await enviarSms(CREDS, { de: "+14155550199", para: "+14155550100", texto: "Hi" }, f).catch(
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(SmsRecusado);
    expect((erro as SmsRecusado).motivo).toBe("destinatario_descadastrado");
    expect((erro as SmsRecusado).message).not.toContain(CREDS.authToken);
  });

  it("não chama o fornecedor com dado fora do formato", async () => {
    const f = respostaFalsa(201, { sid: "SMx" });
    await expect(enviarSms({ ...CREDS, accountSid: "../../x" }, { de: "+14155550199", para: "+14155550100", texto: "a" }, f)).rejects.toThrow(
      "sms_account_invalid",
    );
    await expect(enviarSms(CREDS, { de: "4155550199", para: "+14155550100", texto: "a" }, f)).rejects.toThrow(
      "sms_from_invalid",
    );
    await expect(enviarSms(CREDS, { de: "+14155550199", para: "+14155550100", texto: "   " }, f)).rejects.toThrow(
      "sms_empty_body",
    );
    const semChave = await enviarSms({ ...CREDS, authToken: "" }, { de: "+14155550199", para: "+14155550100", texto: "a" }, f).catch(
      (e: unknown) => e,
    );
    expect(semChave).toBeInstanceOf(SmsRecusado);
    expect((semChave as SmsRecusado).motivo).toBe("credencial");
    const destino = await enviarSms(CREDS, { de: "+14155550199", para: "123", texto: "a" }, f).catch((e: unknown) => e);
    expect((destino as SmsRecusado).motivo).toBe("destino_invalido");
    expect(f).not.toHaveBeenCalled();
  });

  it("resposta aceita sem id é erro, não sucesso silencioso", async () => {
    const f = respostaFalsa(201, {});
    await expect(enviarSms(CREDS, { de: "+14155550199", para: "+14155550100", texto: "a" }, f)).rejects.toThrow(
      "sms_send_without_id",
    );
  });
});

describe("categoria da recusa", () => {
  it("usa o código quando conhece, e o status HTTP quando não", () => {
    expect(motivoDaRecusa(21610, 400)).toBe("destinatario_descadastrado");
    expect(motivoDaRecusa(30034, 400)).toBe("remetente_nao_registrado");
    expect(motivoDaRecusa(30002, 0)).toBe("conta_suspensa");
    expect(motivoDaRecusa(null, 429)).toBe("desacelerar");
    expect(motivoDaRecusa(99999, 401)).toBe("credencial");
    expect(motivoDaRecusa(99999, 500)).toBe("outro");
  });
});

describe("partes do SMS", () => {
  it("até 160 caracteres GSM é uma parte; 161 são duas", () => {
    expect(partesDoSms("a".repeat(160))).toEqual({ partes: 1, codificacao: "gsm7" });
    expect(partesDoSms("a".repeat(161))).toEqual({ partes: 2, codificacao: "gsm7" });
    expect(partesDoSms("a".repeat(306))).toEqual({ partes: 2, codificacao: "gsm7" });
    expect(partesDoSms("a".repeat(307))).toEqual({ partes: 3, codificacao: "gsm7" });
  });

  it("caractere da extensão ocupa duas posições", () => {
    expect(partesDoSms("€".repeat(80))).toEqual({ partes: 1, codificacao: "gsm7" });
    expect(partesDoSms("€".repeat(81))).toEqual({ partes: 2, codificacao: "gsm7" });
  });

  it("emoji ou acento fora da tabela derruba para 70 por parte", () => {
    expect(partesDoSms("ã" + "a".repeat(69))).toEqual({ partes: 1, codificacao: "ucs2" });
    expect(partesDoSms("ã" + "a".repeat(70))).toEqual({ partes: 2, codificacao: "ucs2" });
    expect(partesDoSms("👍")).toEqual({ partes: 1, codificacao: "ucs2" });
  });

  it("texto vazio não custa nada", () => {
    expect(partesDoSms("")).toEqual({ partes: 0, codificacao: "gsm7" });
  });
});

describe("conexão do número", () => {
  const NUMERO_ID = "PN" + "c".repeat(32);

  it("acha o número na conta e devolve o id dele", async () => {
    const f = vi.fn(async () =>
      new Response(
        JSON.stringify({ incoming_phone_numbers: [{ sid: NUMERO_ID, phone_number: "+14155550199", friendly_name: "Loja" }] }),
        { status: 200 },
      ),
    );
    const r = await acharNumeroNaConta(CREDS, "+14155550199", f);
    expect(r).toEqual({ ok: true, numeroId: NUMERO_ID, numero: "+14155550199", nome: "Loja" });
    const [url] = f.mock.calls[0] as unknown as [string];
    expect(url).toContain(`/Accounts/${CONTA}/IncomingPhoneNumbers.json?PhoneNumber=%2B14155550199`);
  });

  it("chave errada é credencial; número de outra conta é numero_fora_da_conta", async () => {
    const recusa = vi.fn(async () => new Response(JSON.stringify({ message: "Authenticate" }), { status: 401 }));
    expect(await acharNumeroNaConta(CREDS, "+14155550199", recusa)).toMatchObject({ ok: false, motivo: "credencial" });
    const vazio = vi.fn(async () => new Response(JSON.stringify({ incoming_phone_numbers: [] }), { status: 200 }));
    expect(await acharNumeroNaConta(CREDS, "+14155550199", vazio)).toMatchObject({
      ok: false,
      motivo: "numero_fora_da_conta",
    });
  });

  it("aponta o recebimento do número para a URL https do CRM, por POST", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    const url = "https://crm.exemplo.com/api/v1/webhooks/channel/tok12345";
    expect(await apontarRecebimentoDoNumero(CREDS, NUMERO_ID, url, f)).toEqual({ ok: true });
    const [destino, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(destino).toBe(`https://api.twilio.com/2010-04-01/Accounts/${CONTA}/IncomingPhoneNumbers/${NUMERO_ID}.json`);
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({ SmsUrl: url, SmsMethod: "POST" });
  });

  it("recusa URL sem https sem chamar o fornecedor", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    expect(await apontarRecebimentoDoNumero(CREDS, NUMERO_ID, "http://localhost:3000/x", f)).toMatchObject({ ok: false });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("uso de mensagens da conta no mês", () => {
  const registros = (linhas: Array<Record<string, unknown>>, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify({ usage_records: linhas }), { status }));
  const base = { start_date: "2026-12-01", end_date: "2026-12-16", as_of: "2026-12-16T12:00:00+00:00", price_unit: "usd" };

  it("lê o mês corrente da conta numa chamada só e soma SMS, MMS, taxas das operadoras e do registro", async () => {
    const f = registros([
      { ...base, category: "sms", count: "120", price: "1.02" },
      { ...base, category: "mms", count: "4", price: "0.08" },
      { ...base, category: "sms-messages-carrierfees", count: "120", price: "0.36" },
      { ...base, category: "mms-messages-carrierfees", count: "4", price: "0.04" },
      { ...base, category: "a2p-registration-fees", count: "1", price: "15" },
      // Outras categorias da conta (voz, por exemplo) ficam fora do uso de SMS.
      { ...base, category: "calls", count: "30", price: "9.99" },
      { ...base, category: "sms-outbound", count: "70", price: "0.6" },
    ]);
    const r = await usoDoMes(CREDS, f);
    expect(r).toEqual({
      ok: true,
      uso: {
        inicio: "2026-12-01",
        fim: "2026-12-16",
        atualizadoEm: "2026-12-16T12:00:00+00:00",
        moeda: "USD",
        sms: { mensagens: 120, preco: 1.02 },
        mms: { mensagens: 4, preco: 0.08 },
        taxasDasOperadoras: 0.4,
        registroA2p: 15,
        total: 16.5,
      },
    });
    const [destino, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(destino).toBe(`https://api.twilio.com/2010-04-01/Accounts/${CONTA}/Usage/Records/ThisMonth.json?PageSize=1000`);
    expect(init.method).toBe("GET");
  });

  it("preço negativo vale pelo valor cobrado, e categoria ausente é zero", async () => {
    const r = await usoDoMes(CREDS, registros([{ ...base, category: "sms", count: 3, price: "-0.0249" }]));
    expect(r).toMatchObject({ ok: true, uso: { sms: { mensagens: 3, preco: 0.0249 }, mms: { mensagens: 0, preco: 0 }, total: 0.0249 } });
  });

  it("conta que recusa ou não responde volta ok: false, e id fora do formato nem chama", async () => {
    expect(await usoDoMes(CREDS, vi.fn(async () => new Response(JSON.stringify({ message: "Authenticate" }), { status: 401 })))).toMatchObject({ ok: false });
    expect(await usoDoMes(CREDS, vi.fn(async () => { throw new Error("ECONNRESET"); }))).toMatchObject({ ok: false });
    const naoChama = registros([]);
    expect(await usoDoMes({ ...CREDS, accountSid: "AC123" }, naoChama)).toMatchObject({ ok: false });
    expect(naoChama).not.toHaveBeenCalled();
  });
});

describe("para onde o número entrega o SMS que chega", () => {
  const NUMERO_ID = "PN" + "c".repeat(32);
  const URL_DO_CRM = "https://crm.exemplo.com/api/v1/webhooks/channel/tok12345";
  const numeroCom = (corpo: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(corpo), { status }));

  it("apontado quando o sms_url do número é a URL deste CRM, lido por GET na conta da conexão", async () => {
    const f = numeroCom({ phone_number: "+14155550199", sms_url: URL_DO_CRM });
    expect(await recebimentoDoNumero(CREDS, NUMERO_ID, URL_DO_CRM, f)).toBe("apontado");
    const [destino, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(destino).toBe(`https://api.twilio.com/2010-04-01/Accounts/${CONTA}/IncomingPhoneNumbers/${NUMERO_ID}.json`);
    expect(init.method).toBe("GET");
  });

  it("outro_endereco quando o número entrega noutro lugar ou em lugar nenhum", async () => {
    expect(
      await recebimentoDoNumero(CREDS, NUMERO_ID, URL_DO_CRM, numeroCom({ sms_url: "https://demo.twilio.com/welcome/sms/reply" })),
    ).toBe("outro_endereco");
    expect(await recebimentoDoNumero(CREDS, NUMERO_ID, URL_DO_CRM, numeroCom({ sms_url: "" }))).toBe("outro_endereco");
    expect(await recebimentoDoNumero(CREDS, NUMERO_ID, URL_DO_CRM, numeroCom({ sms_url: null }))).toBe("outro_endereco");
    // A URL de outra conexão (token antigo, de antes de reconectar) não conta como apontada.
    expect(
      await recebimentoDoNumero(CREDS, NUMERO_ID, URL_DO_CRM, numeroCom({ sms_url: `${URL_DO_CRM}-antigo` })),
    ).toBe("outro_endereco");
  });

  it("sem_resposta quando não dá para perguntar: chave recusada, rede, id fora do formato", async () => {
    expect(await recebimentoDoNumero(CREDS, NUMERO_ID, URL_DO_CRM, numeroCom({ message: "Authenticate" }, 401))).toBe(
      "sem_resposta",
    );
    const semRede = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    expect(await recebimentoDoNumero(CREDS, NUMERO_ID, URL_DO_CRM, semRede)).toBe("sem_resposta");
    const naoChama = vi.fn(async () => new Response("{}", { status: 200 }));
    expect(await recebimentoDoNumero(CREDS, "PN123", URL_DO_CRM, naoChama)).toBe("sem_resposta");
    expect(naoChama).not.toHaveBeenCalled();
  });
});
