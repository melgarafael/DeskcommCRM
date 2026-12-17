import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  marcarConversaComMensagem: vi.fn(async (..._a: unknown[]) => undefined),
  aplicarEfeitosPosEntrada: vi.fn(async (..._a: unknown[]) => undefined),
}));

vi.mock("@/lib/channels/marcar-conversa", () => ({
  marcarConversaComMensagem: (...a: unknown[]) => mocks.marcarConversaComMensagem(...a),
}));
vi.mock("@/lib/channels/pos-entrada", () => ({
  aplicarEfeitosPosEntrada: (...a: unknown[]) => mocks.aplicarEfeitosPosEntrada(...a),
}));

import { getAdapter } from "@/lib/channels";
import { capabilitiesOf, PROVIDERS_DE_MENSAGEM, PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
import {
  acceptsInboundWebhook,
  handleInboundWebhook,
  inboundPayloadBelongsToSession,
  verifyInboundWebhookSignature,
} from "@/lib/channels/inbound";
import { channelBrand } from "@/lib/channels/presentation";
import { resolveSessionRef } from "@/lib/channels/session-ref";
import {
  instanciaDoPayloadUazapi,
  lerEventoUazapi,
  UAZAPI_SIGNATURE_HEADER,
  verifyUazapiSignature,
} from "@/lib/channels/uazapi/webhook";

const TOKEN = "token-de-teste-uazapi-123456";
const SEGREDO = "segredo-de-teste-1234567890";
const BASE = "https://uazapi.exemplo";
const INSTANCIA = "inst-1";

const ENVELOPE = {
  organizationId: "org-1",
  sessionRef: INSTANCIA,
  to: "+1 (415) 555-0100",
  kind: "text" as const,
  body: "Olá, seu orçamento está pronto",
};

const PAYLOAD = {
  event: "message",
  instance: INSTANCIA,
  data: {
    id: "msg-1",
    chatid: "14155550100@s.whatsapp.net",
    senderName: "Ana",
    text: "Oi, quero um orçamento",
    messageTimestamp: 1766000000,
  },
};

function responder(status: number, corpo: unknown) {
  const f = vi.fn(async () => new Response(JSON.stringify(corpo), { status }));
  vi.stubGlobal("fetch", f);
  return f;
}

function assinatura(raw: string, segredo = SEGREDO): string {
  return createHmac("sha256", segredo).update(raw, "utf8").digest("hex");
}

function headersAssinados(raw: string, segredo = SEGREDO): Headers {
  return new Headers({ [UAZAPI_SIGNATURE_HEADER]: assinatura(raw, segredo) });
}

function adminFake(opcoes: { erroNoInsert?: { code?: string } } = {}) {
  const maybeSingleSessao = vi.fn(async () => ({
    data: { uazapi_instance_id: INSTANCIA },
    error: null,
  }));
  const eq2 = vi.fn(() => ({ maybeSingle: maybeSingleSessao }));
  const eq1 = vi.fn(() => ({ eq: eq2 }));
  const select = vi.fn(() => ({ eq: eq1 }));

  const maybeSingleInsert = vi.fn(async () => ({
    data: opcoes.erroNoInsert ? null : { id: "linha-msg-1" },
    error: opcoes.erroNoInsert ?? null,
  }));
  const selectInsert = vi.fn(() => ({ maybeSingle: maybeSingleInsert }));
  const insert = vi.fn(() => ({ select: selectInsert }));

  const rpc = vi.fn(async (nome: string) => {
    if (nome === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
    if (nome === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
    return { data: null, error: null };
  });

  const from = vi.fn((tabela: string) => {
    if (tabela === "channel_sessions") return { select };
    if (tabela === "messages") return { insert };
    throw new Error(`tabela inesperada: ${tabela}`);
  });

  return { from, rpc, insert, eq1, eq2 };
}

describe("adapter do provedor hospedado de QR (uazapi)", () => {
  const adapter = getAdapter("uazapi");
  const envAntigo = { ...process.env };

  beforeEach(() => {
    process.env.UAZAPI_SERVER_URL = BASE;
    process.env.UAZAPI_TOKEN = TOKEN;
    mocks.marcarConversaComMensagem.mockClear();
    mocks.aplicarEfeitosPosEntrada.mockClear();
  });

  afterEach(() => {
    for (const chave of ["UAZAPI_SERVER_URL", "UAZAPI_TOKEN", "UAZAPI_API_BASE_URL"]) {
      const valor = envAntigo[chave];
      if (valor === undefined) delete process.env[chave];
      else process.env[chave] = valor;
    }
    vi.unstubAllGlobals();
  });

  it("está registrado, é canal de mensagem e de telefone, e resolve a sessão pela instância", () => {
    expect(adapter.provider).toBe("uazapi");
    expect(PROVIDERS_DE_MENSAGEM).toContain("uazapi");
    expect(PROVIDERS_DE_TELEFONE).toContain("uazapi");
    expect(capabilitiesOf("uazapi")).toMatchObject({
      freeformOutsideWindow: true,
      requiresTemplates: false,
      banRisk: true,
      groups: "none",
      reportaConversao: false,
    });
    expect(channelBrand({ provider: "uazapi" })).toBe("whatsapp");
    expect(resolveSessionRef({ provider: "uazapi", uazapi_instance_id: INSTANCIA })).toBe(INSTANCIA);
  });

  it("endereça pelo telefone e recusa grupo ou contato sem número", () => {
    const base = { groupChatId: null, waIdentity: null };
    expect(adapter.resolveRecipient({ ...base, isGroup: false, phoneNumber: "+1 (415) 555-0100" })).toBe("14155550100");
    expect(adapter.resolveRecipient({ ...base, isGroup: true, phoneNumber: "+1 (415) 555-0100" })).toBeNull();
    expect(adapter.resolveRecipient({ ...base, isGroup: false, phoneNumber: null })).toBeNull();
  });

  it("isConfigured lê o ambiente e falha fechado sem credencial", () => {
    expect(adapter.isConfigured()).toBe(true);
    delete process.env.UAZAPI_TOKEN;
    expect(adapter.isConfigured()).toBe(false);
  });

  it("envia texto pelo endpoint do provedor com token no cabeçalho e devolve o id", async () => {
    const f = responder(200, { id: "msg-enviada-1" });
    const r = await adapter.send(ENVELOPE);
    expect(r).toEqual({ externalId: "msg-enviada-1" });

    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/send/text`);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).token).toBe(TOKEN);
    expect(JSON.parse(String(init.body))).toEqual({
      number: "14155550100",
      text: "Olá, seu orçamento está pronto",
    });
  });

  it("chama o beforeSend antes de sair e aceita id em data.key.id", async () => {
    responder(200, { data: { key: { id: "msg-enviada-2" } } });
    const ordem: string[] = [];
    const r = await adapter.send({ ...ENVELOPE, beforeSend: async () => void ordem.push("antes") });
    expect(ordem).toEqual(["antes"]);
    expect(r).toEqual({ externalId: "msg-enviada-2" });
  });

  it("recusa mídia e texto vazio antes de chamar o provedor", async () => {
    const f = responder(200, { id: "x" });
    await expect(adapter.send({ ...ENVELOPE, kind: "image" as never })).rejects.toThrow(/^uazapi_error: .*image/);
    await expect(adapter.send({ ...ENVELOPE, body: "   " })).rejects.toThrow(/^uazapi_error: .*sem corpo/);
    expect(f).not.toHaveBeenCalled();
  });

  it("sem credencial é notConfigured (fica na fila), sem chamar o provedor", async () => {
    delete process.env.UAZAPI_TOKEN;
    const f = responder(200, { id: "x" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^uazapi_not_configured:/);
    expect(f).not.toHaveBeenCalled();
  });

  it("429 vira throttled; 401 vira notConfigured; 500 vira erro sem vazar o token", async () => {
    responder(429, { message: "rate limit" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^uazapi_throttled:/);

    responder(401, { message: `token ${TOKEN} inválido` });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^uazapi_not_configured:/);

    responder(500, { message: `falha com ${TOKEN}` });
    const erro = await adapter.send(ENVELOPE).then(
      () => new Error("esperava recusa"),
      (e: unknown) => e as Error,
    );
    expect(erro.message).toMatch(/^uazapi_error:/);
    expect(erro.message).not.toContain(TOKEN);
  });

  it("pede QR Code e código de pareamento no endpoint de conexão", async () => {
    const f = responder(200, {
      qrcode: "data:image/png;base64,AAAA",
      paircode: "ABCD-1234",
      status: "connecting",
    });
    const r = await adapter.connectQr!({ organizationId: "org-1", sessionRef: INSTANCIA });
    expect(r).toEqual({
      qr: "data:image/png;base64,AAAA",
      pairCode: "ABCD-1234",
      status: "SCAN_QR_CODE",
      detail: null,
    });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/instance/connect`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({});

    responder(200, { qrcode: null, paircode: "WXYZ-9876", status: "pairing" });
    await adapter.connectQr!({ organizationId: "org-1", sessionRef: INSTANCIA, phoneNumber: "+1 415 555 0100" });
    const [, init2] = (vi.mocked(fetch).mock.calls[0] as unknown) as [string, RequestInit];
    expect(JSON.parse(String(init2.body))).toEqual({ phone: "14155550100" });
  });

  it("saúde da conexão: conectado → WORKING, desconectado → STOPPED, credencial recusada → FAILED, rede fora → inalcançável", async () => {
    responder(200, { instance: { status: "connected" } });
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: INSTANCIA })).toEqual({
      reachable: true,
      status: "WORKING",
      detail: null,
    });

    responder(200, { status: "disconnected" });
    expect((await adapter.checkHealth!({ organizationId: "org-1", sessionRef: INSTANCIA })).status).toBe("STOPPED");

    responder(401, {});
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: INSTANCIA })).toEqual({
      reachable: true,
      status: "FAILED",
      detail: "HTTP 401",
    });

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("rede fora"))));
    const r = await adapter.checkHealth!({ organizationId: "org-1", sessionRef: INSTANCIA });
    expect(r.reachable).toBe(false);
    expect(r.status).toBeNull();

    delete process.env.UAZAPI_TOKEN;
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: INSTANCIA })).toEqual({
      reachable: false,
      status: null,
      detail: "sem_credencial_para_a_sessao",
    });
  });

  it("desconecta a instância no provedor", async () => {
    const f = responder(200, { ok: true });
    await adapter.disconnectSession!({ organizationId: "org-1", sessionRef: INSTANCIA });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/instance/disconnect`);
    expect(init.method).toBe("POST");

    delete process.env.UAZAPI_TOKEN;
    await expect(adapter.disconnectSession!({ organizationId: "org-1", sessionRef: INSTANCIA })).rejects.toThrow(
      /^uazapi_not_configured:/,
    );
  });

  describe("webhook de entrada", () => {
    it("é aceito pela rota genérica e confere HMAC-SHA256 do corpo cru", () => {
      expect(acceptsInboundWebhook("uazapi")).toBe(true);
      const raw = JSON.stringify(PAYLOAD);
      expect(verifyUazapiSignature(raw, assinatura(raw), SEGREDO)).toBe(true);
      expect(verifyUazapiSignature(raw, `sha256=${assinatura(raw)}`, SEGREDO)).toBe(true);
      expect(verifyUazapiSignature(raw, assinatura(raw), "outro-segredo-qualquer")).toBe(false);
      expect(verifyUazapiSignature(raw, null, SEGREDO)).toBe(false);
      expect(verifyInboundWebhookSignature("uazapi", raw, headersAssinados(raw), SEGREDO)).toBe(true);
      expect(
        verifyInboundWebhookSignature(
          "uazapi",
          raw,
          new Headers({ [UAZAPI_SIGNATURE_HEADER]: assinatura(raw, "segredo-errado-123456") }),
          SEGREDO,
        ),
      ).toBe(false);
    });

    it("lê mensagem de texto de pessoa; ignora eco, grupo e mídia; recusa contrato quebrado", () => {
      const ok = lerEventoUazapi(PAYLOAD);
      expect(ok).toEqual({
        ok: true,
        mensagem: {
          instanceId: INSTANCIA,
          externalId: "msg-1",
          telefone: "+14155550100",
          chatId: "14155550100@c.us",
          nome: "Ana",
          texto: "Oi, quero um orçamento",
          sentAt: new Date(1766000000 * 1000).toISOString(),
        },
      });

      expect(lerEventoUazapi({ ...PAYLOAD, event: "message.status" })).toEqual({
        ok: false,
        motivo: "evento_sem_interesse",
      });
      expect(
        lerEventoUazapi({ ...PAYLOAD, data: { ...PAYLOAD.data, fromMe: true } }),
      ).toEqual({ ok: false, motivo: "evento_sem_interesse" });
      expect(
        lerEventoUazapi({ ...PAYLOAD, data: { ...PAYLOAD.data, chatid: "123456789@g.us" } }),
      ).toEqual({ ok: false, motivo: "evento_sem_interesse" });
      expect(
        lerEventoUazapi({ ...PAYLOAD, data: { ...PAYLOAD.data, text: undefined, media: { url: "https://x" } } }),
      ).toEqual({ ok: false, motivo: "evento_sem_interesse" });
      expect(lerEventoUazapi({ ...PAYLOAD, data: { ...PAYLOAD.data, text: undefined } })).toEqual({
        ok: false,
        motivo: "contrato_violado",
        campos: ["texto"],
      });
      expect(instanciaDoPayloadUazapi(JSON.stringify(PAYLOAD))).toBe(INSTANCIA);
      expect(instanciaDoPayloadUazapi("não é json")).toBeNull();
    });

    it("o evento tem de ser da instância da sessão", async () => {
      const admin = adminFake();
      const raw = JSON.stringify(PAYLOAD);
      const base = {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: headersAssinados(raw),
        secret: SEGREDO,
      };
      expect(await inboundPayloadBelongsToSession(admin as never, base)).toBe(true);
      expect(admin.eq2).toHaveBeenCalledWith("id", "sess-1");

      const outra = JSON.stringify({ ...PAYLOAD, instance: "inst-outra" });
      expect(
        await inboundPayloadBelongsToSession(admin as never, {
          ...base,
          rawBody: outra,
          headers: headersAssinados(outra),
        }),
      ).toBe(false);
    });

    it("recebe a mensagem pelo mesmo caminho de entrada: contato, conversa whatsapp e linha na conversa", async () => {
      const admin = adminFake();
      const raw = JSON.stringify(PAYLOAD);
      const r = await handleInboundWebhook(admin as never, {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: headersAssinados(raw),
        secret: SEGREDO,
      });

      expect(r).toEqual({
        ok: true,
        body: { status: "ingested", conversationId: "conversa-1", messageId: "linha-msg-1" },
      });
      expect(admin.rpc).toHaveBeenCalledWith(
        "fn_upsert_wa_contact",
        expect.objectContaining({
          p_org: "org-1",
          p_kind: "phone",
          p_phone: "+14155550100",
          p_chat_id: "14155550100@c.us",
          p_notify: "Ana",
        }),
      );
      expect(admin.rpc).toHaveBeenCalledWith("fn_upsert_wa_conversation", {
        p_org: "org-1",
        p_contact: "contato-1",
        p_session: "sess-1",
      });
      expect(admin.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          organization_id: "org-1",
          conversation_id: "conversa-1",
          contact_id: "contato-1",
          channel_session_id: "sess-1",
          external_id: "msg-1",
          direction: "inbound",
          type: "text",
          body: "Oi, quero um orçamento",
        }),
      );
      expect(mocks.marcarConversaComMensagem).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          organizationId: "org-1",
          conversationId: "conversa-1",
          direction: "inbound",
          canal: "whatsapp",
        }),
      );
      expect(mocks.aplicarEfeitosPosEntrada).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          organizationId: "org-1",
          contactId: "contato-1",
          conversationId: "conversa-1",
          messageId: "linha-msg-1",
          origem: "uazapi_webhook",
          canal: "whatsapp",
        }),
      );
    });

    it("assinatura errada não ingere; reentrega do mesmo id vira duplicate", async () => {
      const raw = JSON.stringify(PAYLOAD);
      const admin = adminFake();
      const negado = await handleInboundWebhook(admin as never, {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: new Headers({ [UAZAPI_SIGNATURE_HEADER]: assinatura(raw, "segredo-errado-123456") }),
        secret: SEGREDO,
      });
      expect(negado).toEqual({ ok: false, code: "unauthorized", message: "bad_signature" });
      expect(admin.rpc).not.toHaveBeenCalled();

      const duplicado = adminFake({ erroNoInsert: { code: "23505" } });
      const r = await handleInboundWebhook(duplicado as never, {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: headersAssinados(raw),
        secret: SEGREDO,
      });
      expect(r).toEqual({ ok: true, body: { status: "duplicate", conversationId: "conversa-1" } });
      expect(mocks.marcarConversaComMensagem).not.toHaveBeenCalled();
      expect(mocks.aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
    });
  });
});
