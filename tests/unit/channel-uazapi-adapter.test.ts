import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  admin: null as unknown as Record<string, unknown>,
  marcarConversaComMensagem: vi.fn(async (..._a: unknown[]) => undefined),
  aplicarEfeitosPosEntrada: vi.fn(async (..._a: unknown[]) => undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async (_admin: unknown, cifrado: string) =>
    cifrado.startsWith("cifrado:") ? Buffer.from(cifrado.slice("cifrado:".length), "base64").toString("utf8") : null,
  encryptWebhookSecret: async (_admin: unknown, plain: string) =>
    `cifrado:${Buffer.from(plain, "utf8").toString("base64")}`,
}));
vi.mock("@/lib/channels/marcar-conversa", () => ({
  marcarConversaComMensagem: (...a: unknown[]) => h.marcarConversaComMensagem(...a),
}));
vi.mock("@/lib/channels/pos-entrada", () => ({
  aplicarEfeitosPosEntrada: (...a: unknown[]) => h.aplicarEfeitosPosEntrada(...a),
}));

import { getAdapter } from "@/lib/channels";
import { abrirArquivoDoWebhook } from "@/lib/channels/arquivo-de-webhook";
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
  canalUazapiLigado,
  criarSessaoUazapi,
  resolveUazapiCreds,
  UAZAPI_PRIVACY_NOTE,
  uazapiServerUrl,
} from "@/lib/channels/uazapi/credentials";
import {
  instanciaDoPayloadUazapi,
  lerEventoUazapi,
  sanitizarCorpoUazapi,
  verifyUazapiOrigin,
} from "@/lib/channels/uazapi/webhook";
import { RECURSOS_OPCIONAIS } from "@/lib/recursos-opcionais/catalogo";

const TOKEN = "123e4567-e89b-12d3-a456-426614174000";
const OUTRO_TOKEN = "999e4567-e89b-12d3-a456-426614174999";
const BASE = "https://uazapi.exemplo";
const INSTANCIA = "inst-1";
const TELEFONE = "14155550100";
const cifradoDe = (plain: string) => `cifrado:${Buffer.from(plain, "utf8").toString("base64")}`;

const ENVELOPE = {
  organizationId: "org-1",
  sessionRef: INSTANCIA,
  to: "+1 (415) 555-0100",
  kind: "text" as const,
  body: "Olá, seu orçamento está pronto",
};

/**
 * Exemplo publicado da "mensagem de texto recebida" (documentação do provedor,
 * seção 3.1.5): `EventType: "messages"`, conteúdo em `message.chatid`,
 * `message.messageid` e `message.text`, com o token da instância na raiz.
 */
const EXEMPLO_DOC_3_1_5 = {
  BaseUrl: "https://api.uazapi.com",
  EventType: "messages",
  chat: { id: `${TELEFONE}@s.whatsapp.net`, name: "Ana", wa_chatid: `${TELEFONE}@s.whatsapp.net` },
  instanceName: "Atendimento",
  message: {
    id: "id-interno-1",
    messageid: "3EB0DOCEXAMPLE",
    chatid: `${TELEFONE}@s.whatsapp.net`,
    sender: TELEFONE,
    senderName: "Ana",
    fromMe: false,
    wasSentByApi: false,
    isGroup: false,
    messageType: "Conversation",
    text: "Oi, quero um orçamento",
    messageTimestamp: 1766000000,
    content: { text: "Oi, quero um orçamento" },
    status: "Delivered",
  },
  owner: "5511900000000",
  token: "INSTANCE_TOKEN",
};

function responder(status: number, corpo: unknown) {
  const f = vi.fn(async () => new Response(JSON.stringify(corpo), { status }));
  vi.stubGlobal("fetch", f);
  return f;
}

type LinhaSessao = {
  id: string;
  organization_id?: string;
  provider?: string;
  uazapi_instance_id?: string | null;
  webhook_secret_encrypted?: string | null;
  archived_at?: string | null;
};

type AdminOpcoes = {
  sessao?: LinhaSessao | null;
  sessoes?: LinhaSessao[];
  erroSessao?: { code?: string; message?: string } | null;
  erroLista?: { code?: string; message?: string } | null;
  erroNoInsert?: { code?: string } | null;
  insertId?: string;
};

function sessaoPadrao(): LinhaSessao {
  return {
    id: "sess-1",
    organization_id: "org-1",
    provider: "uazapi",
    uazapi_instance_id: INSTANCIA,
    webhook_secret_encrypted: cifradoDe(TOKEN),
  };
}

function adminFake(opcoes: AdminOpcoes = {}) {
  const insertChamadas: Array<{ tabela: string; row: Record<string, unknown> }> = [];

  const resultadoInsert = (tabela: string) => {
    if (opcoes.erroNoInsert) return { data: null, error: opcoes.erroNoInsert };
    if (tabela === "messages") return { data: { id: "linha-msg-1" }, error: null };
    if (tabela === "channel_sessions") return { data: { id: opcoes.insertId ?? "sess-nova" }, error: null };
    if (tabela === "webhook_events_log") return { data: { id: "evento-1" }, error: null };
    return { data: { id: "x" }, error: null };
  };

  const from = vi.fn((tabela: string) => {
    if (tabela !== "channel_sessions" && tabela !== "messages" && tabela !== "webhook_events_log") {
      throw new Error(`tabela inesperada: ${tabela}`);
    }
    const filtros: Array<[string, unknown]> = [];

    const q: Record<string, unknown> = {};
    q.select = vi.fn(() => q);
    q.eq = vi.fn((col: string, val: unknown) => {
      filtros.push([col, val]);
      return q;
    });
    q.is = vi.fn((col: string, val: unknown) => {
      filtros.push([col, val]);
      return q;
    });
    q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
      const base = tabela === "channel_sessions" ? (opcoes.sessoes ?? []) : [];
      const linhas = base.filter((linha) =>
        filtros.every(([col, val]) => {
          if (col === "archived_at") return (linha.archived_at ?? null) === val;
          return (linha as Record<string, unknown>)[col] === val;
        }),
      );
      const resultado =
        tabela === "channel_sessions"
          ? { data: linhas, error: opcoes.erroLista ?? null }
          : { data: [], error: null };
      return Promise.resolve(resultado).then(resolve, reject);
    };
    q.maybeSingle = vi.fn(async () => {
      if (tabela === "channel_sessions") {
        const sessao = opcoes.sessao === undefined ? sessaoPadrao() : opcoes.sessao;
        if (opcoes.erroSessao) return { data: null, error: opcoes.erroSessao };
        if (!sessao) return { data: null, error: null };
        const bate = filtros.every(([col, val]) => {
          if (col === "archived_at") return (sessao.archived_at ?? null) === val;
          return (
            (sessao as Record<string, unknown>)[col] === undefined ||
            (sessao as Record<string, unknown>)[col] === val
          );
        });
        return { data: bate ? sessao : null, error: null };
      }
      return { data: null, error: null };
    });
    q.insert = vi.fn((row: Record<string, unknown>) => {
      insertChamadas.push({ tabela, row });
      const ins: Record<string, unknown> = {};
      ins.select = vi.fn(() => ({
        maybeSingle: vi.fn(async () => resultadoInsert(tabela)),
      }));
      return ins;
    });
    q.update = vi.fn(() => ({
      eq: vi.fn(async () => ({ data: null, error: null })),
    }));
    return q;
  });

  const rpc = vi.fn(async (nome: string) => {
    if (nome === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
    if (nome === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
    return { data: null, error: null };
  });

  return { from, rpc, insertChamadas };
}

describe("adapter do provedor hospedado de QR (uazapi)", () => {
  const adapter = getAdapter("uazapi");
  const envAntigo = { ...process.env };

  beforeEach(() => {
    process.env.UAZAPI_SERVER_URL = BASE;
    process.env.UAZAPI_ENABLED = "true";
    h.admin = adminFake();
    h.marcarConversaComMensagem.mockClear();
    h.aplicarEfeitosPosEntrada.mockClear();
  });

  afterEach(() => {
    for (const chave of [
      "UAZAPI_ENABLED",
      "UAZAPI_SERVER_URL",
      "UAZAPI_TOKEN",
      "UAZAPI_API_BASE_URL",
    ]) {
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

  it("módulo opcional: só `true` literal liga; desligado não tem webhook e o adaptador não se declara configurado", () => {
    expect(canalUazapiLigado("true")).toBe(true);
    expect(canalUazapiLigado(" TRUE ")).toBe(true);
    for (const desligado of ["", "1", "sim", "false"]) {
      expect(canalUazapiLigado(desligado)).toBe(false);
    }
    delete process.env.UAZAPI_ENABLED;
    expect(adapter.isConfigured()).toBe(false);
    process.env.UAZAPI_ENABLED = "true";
    expect(adapter.isConfigured()).toBe(true);
    process.env.UAZAPI_ENABLED = "1";
    expect(adapter.isConfigured()).toBe(false);
    expect(acceptsInboundWebhook("uazapi")).toBe(false);
    process.env.UAZAPI_ENABLED = "true";
    expect(acceptsInboundWebhook("uazapi")).toBe(true);
  });

  it("servidor inválido ou vazio falha fechado e não aceita credencial na URL", () => {
    expect(uazapiServerUrl("https://api.uazapi.com/")).toBe("https://api.uazapi.com");
    expect(uazapiServerUrl("")).toBeNull();
    expect(uazapiServerUrl("ftp://api.uazapi.com")).toBeNull();
    expect(uazapiServerUrl("https://user:senha@api.uazapi.com")).toBeNull();
  });

  it("lê a credencial cifrada da SESSÃO da organização (não de env) e falha fechado sem ela", async () => {
    const creds = await resolveUazapiCreds(h.admin as never, { organizationId: "org-1", sessionRef: INSTANCIA });
    expect(creds).toEqual({
      channelSessionId: "sess-1",
      instanceId: INSTANCIA,
      baseUrl: BASE,
      token: TOKEN,
    });
    expect(JSON.stringify(creds)).not.toContain("cifrado:");

    // Outra organização não enxerga a sessão desta: o filtro por organization_id
    // é a fronteira (o client de serviço ignora RLS).
    const outraOrg = await resolveUazapiCreds(h.admin as never, {
      organizationId: "org-2",
      sessionRef: INSTANCIA,
    });
    expect(outraOrg).toBeNull();

    h.admin = adminFake({ erroSessao: { code: "PGRST116", message: "duas linhas" } });
    await expect(
      resolveUazapiCreds(h.admin as never, { organizationId: "org-1", sessionRef: INSTANCIA }),
    ).rejects.toThrow(/uazapi_creds_lookup_failed: PGRST116/);
  });

  it("envia texto pelo endpoint do provedor com o token da sessão no cabeçalho e devolve o id", async () => {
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

  it("com o módulo desligado, nada sai: send recusa sem fetch e sem tocar no banco", async () => {
    process.env.UAZAPI_ENABLED = "";
    const f = responder(200, { id: "x" });
    const antes = (h.admin.from as ReturnType<typeof vi.fn>).mock.calls.length;
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^uazapi_not_configured:/);
    expect(f).not.toHaveBeenCalled();
    expect((h.admin.from as ReturnType<typeof vi.fn>).mock.calls.length).toBe(antes);
  });

  it("sessão sem credencial é notConfigured (fica na fila), sem chamar o provedor; token de ambiente não serve", async () => {
    process.env.UAZAPI_TOKEN = TOKEN;
    h.admin = adminFake({ sessao: null });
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
    const f2 = vi.mocked(fetch);
    const [, init2] = f2.mock.calls[0] as unknown as [string, RequestInit];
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

    h.admin = adminFake({ sessao: null });
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: INSTANCIA })).toEqual({
      reachable: false,
      status: null,
      detail: "sem_credencial_para_a_sessao",
    });

    process.env.UAZAPI_ENABLED = "";
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: INSTANCIA })).toEqual({
      reachable: false,
      status: null,
      detail: "canal_desligado_na_instalacao",
    });
  });

  it("desconecta a instância no provedor", async () => {
    const f = responder(200, { ok: true });
    await adapter.disconnectSession!({ organizationId: "org-1", sessionRef: INSTANCIA });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/instance/disconnect`);
    expect(init.method).toBe("POST");

    process.env.UAZAPI_ENABLED = "";
    await expect(adapter.disconnectSession!({ organizationId: "org-1", sessionRef: INSTANCIA })).rejects.toThrow(
      /^uazapi_not_configured:/,
    );
  });

  describe("credential da organização", () => {
    it("cria a sessão com o token CIFRADO e nunca grava o token em texto puro", async () => {
      const admin = adminFake({ sessoes: [] });
      const r = await criarSessaoUazapi(admin as never, {
        organizationId: "org-1",
        instanceId: INSTANCIA,
        token: TOKEN,
      });
      expect(r).toEqual({ error: null, channelSessionId: "sess-nova" });
      const chamada = admin.insertChamadas.find((c) => c.tabela === "channel_sessions");
      expect(chamada).toBeDefined();
      expect(chamada!.row).toMatchObject({
        organization_id: "org-1",
        provider: "uazapi",
        uazapi_instance_id: INSTANCIA,
        webhook_secret_encrypted: cifradoDe(TOKEN),
      });
      expect(JSON.stringify(chamada!.row)).not.toContain(TOKEN);
      expect(chamada!.row.webhook_secret_encrypted).not.toContain(TOKEN);
    });

    it("uma sessão por credencial da organização: recusa mesmo token ou mesma instância em outra sessão", async () => {
      const mesmaCredencial = adminFake({
        sessoes: [
          {
            id: "sess-antiga",
            organization_id: "org-1",
            provider: "uazapi",
            uazapi_instance_id: "inst-outra",
            webhook_secret_encrypted: cifradoDe(TOKEN),
          },
        ],
      });
      expect(
        await criarSessaoUazapi(mesmaCredencial as never, {
          organizationId: "org-1",
          instanceId: INSTANCIA,
          token: TOKEN,
        }),
      ).toEqual({ error: "uazapi_credencial_em_uso", channelSessionId: null });
      expect(mesmaCredencial.insertChamadas).toHaveLength(0);

      const mesmaInstancia = adminFake({
        sessoes: [
          {
            id: "sess-antiga",
            organization_id: "org-1",
            provider: "uazapi",
            uazapi_instance_id: INSTANCIA,
            webhook_secret_encrypted: cifradoDe(OUTRO_TOKEN),
          },
        ],
      });
      expect(
        await criarSessaoUazapi(mesmaInstancia as never, {
          organizationId: "org-1",
          instanceId: INSTANCIA,
          token: TOKEN,
        }),
      ).toEqual({ error: "uazapi_credencial_em_uso", channelSessionId: null });
      expect(mesmaInstancia.insertChamadas).toHaveLength(0);
    });

    it("a mesma credencial em OUTRA organização não é conflito, e com o módulo desligado não cria sessão", async () => {
      const outraOrg = adminFake({
        sessoes: [
          {
            id: "sess-de-org-1",
            organization_id: "org-1",
            provider: "uazapi",
            uazapi_instance_id: INSTANCIA,
            webhook_secret_encrypted: cifradoDe(TOKEN),
          },
        ],
      });
      const criada = await criarSessaoUazapi(outraOrg as never, {
        organizationId: "org-2",
        instanceId: INSTANCIA,
        token: TOKEN,
      });
      expect(criada).toEqual({ error: null, channelSessionId: "sess-nova" });

      process.env.UAZAPI_ENABLED = "";
      const desligado = adminFake({ sessoes: [] });
      expect(
        await criarSessaoUazapi(desligado as never, {
          organizationId: "org-1",
          instanceId: INSTANCIA,
          token: TOKEN,
        }),
      ).toEqual({ error: "uazapi_canal_desligado", channelSessionId: null });
      expect(desligado.insertChamadas).toHaveLength(0);
    });
  });

  describe("webhook de entrada", () => {
    it("é aceito pela rota genérica e prova a origem pelo token da instância no corpo", () => {
      expect(acceptsInboundWebhook("uazapi")).toBe(true);
      const raw = JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: TOKEN });
      const semCabecalho = new Headers();
      expect(verifyUazapiOrigin(raw, TOKEN)).toBe(true);
      expect(verifyUazapiOrigin(raw, OUTRO_TOKEN)).toBe(false);
      expect(verifyUazapiOrigin(raw, null)).toBe(false);
      expect(verifyUazapiOrigin("não é json", TOKEN)).toBe(false);
      expect(verifyUazapiOrigin(JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: undefined }), TOKEN)).toBe(false);
      expect(verifyInboundWebhookSignature("uazapi", raw, semCabecalho, TOKEN)).toBe(true);

      // Sem o módulo, a entrada recusa mesmo o envelope legítimo.
      process.env.UAZAPI_ENABLED = "false";
      expect(acceptsInboundWebhook("uazapi")).toBe(false);
      expect(verifyInboundWebhookSignature("uazapi", raw, semCabecalho, TOKEN)).toBe(false);
    });

    it("lê o envelope publicado da documentação 3.1.5: EventType, message.chatid, message.messageid e message.text", () => {
      const ok = lerEventoUazapi(EXEMPLO_DOC_3_1_5);
      expect(ok).toEqual({
        ok: true,
        mensagem: {
          instanceId: "Atendimento",
          externalId: "3EB0DOCEXAMPLE",
          telefone: "+14155550100",
          chatId: `${TELEFONE}@c.us`,
          nome: "Ana",
          texto: "Oi, quero um orçamento",
          sentAt: new Date(1766000000 * 1000).toISOString(),
        },
      });
      expect(instanciaDoPayloadUazapi(JSON.stringify(EXEMPLO_DOC_3_1_5))).toBe("Atendimento");
    });

    it("ignora eco (fromMe/wasSentByApi), grupo e mídia; recusa contrato sem texto", () => {
      const base = EXEMPLO_DOC_3_1_5;
      expect(lerEventoUazapi({ ...base, EventType: "connection" })).toEqual({
        ok: false,
        motivo: "evento_sem_interesse",
      });
      expect(lerEventoUazapi({ ...base, message: { ...base.message, fromMe: true } })).toEqual({
        ok: false,
        motivo: "evento_sem_interesse",
      });
      expect(lerEventoUazapi({ ...base, message: { ...base.message, wasSentByApi: true } })).toEqual({
        ok: false,
        motivo: "evento_sem_interesse",
      });
      expect(lerEventoUazapi({ ...base, message: { ...base.message, isGroup: true } })).toEqual({
        ok: false,
        motivo: "evento_sem_interesse",
      });
      expect(
        lerEventoUazapi({ ...base, message: { ...base.message, chatid: "123456789@g.us" } }),
      ).toEqual({ ok: false, motivo: "evento_sem_interesse" });
      expect(
        lerEventoUazapi({
          ...base,
          message: { ...base.message, text: undefined, content: { media: "https://x" }, messageType: "ImageMessage" },
        }),
      ).toEqual({ ok: false, motivo: "evento_sem_interesse" });
      expect(
        lerEventoUazapi({ ...base, message: { ...base.message, text: undefined, content: {} } }),
      ).toEqual({ ok: false, motivo: "contrato_violado", campos: ["texto"] });
    });

    it("a entrada só aceita o token da sessão; token errado não ingere", async () => {
      const admin = adminFake();
      const raw = JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: TOKEN });
      const base = {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: new Headers(),
        secret: TOKEN,
      };
      expect(await inboundPayloadBelongsToSession(admin as never, base)).toBe(true);

      const errado = JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: OUTRO_TOKEN });
      expect(await inboundPayloadBelongsToSession(admin as never, { ...base, rawBody: errado })).toBe(false);
      const negado = await handleInboundWebhook(admin as never, { ...base, rawBody: errado });
      expect(negado).toEqual({ ok: false, code: "unauthorized", message: "bad_signature" });
      expect(admin.rpc).not.toHaveBeenCalled();
    });

    it("com o módulo desligado, o webhook recusa a entrega e não toca no banco", async () => {
      process.env.UAZAPI_ENABLED = "";
      const admin = adminFake();
      const raw = JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: TOKEN });
      const r = await handleInboundWebhook(admin as never, {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: new Headers(),
        secret: TOKEN,
      });
      expect(r).toEqual({ ok: false, code: "unauthorized", message: "bad_signature" });
      expect(admin.rpc).not.toHaveBeenCalled();
      expect(admin.insertChamadas).toHaveLength(0);
    });

    it("recebe a mensagem pelo mesmo caminho de entrada: contato, conversa whatsapp e linha na conversa", async () => {
      const admin = adminFake();
      const raw = JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: TOKEN });
      const r = await handleInboundWebhook(admin as never, {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: new Headers(),
        secret: TOKEN,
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
          p_chat_id: `${TELEFONE}@c.us`,
          p_notify: "Ana",
        }),
      );
      expect(admin.rpc).toHaveBeenCalledWith("fn_upsert_wa_conversation", {
        p_org: "org-1",
        p_contact: "contato-1",
        p_session: "sess-1",
      });
      const chamada = admin.insertChamadas.find((c) => c.tabela === "messages");
      expect(chamada!.row).toMatchObject({
        organization_id: "org-1",
        conversation_id: "conversa-1",
        contact_id: "contato-1",
        channel_session_id: "sess-1",
        external_id: "3EB0DOCEXAMPLE",
        direction: "inbound",
        type: "text",
        body: "Oi, quero um orçamento",
      });
      expect(h.marcarConversaComMensagem).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          organizationId: "org-1",
          conversationId: "conversa-1",
          direction: "inbound",
          canal: "whatsapp",
        }),
      );
      expect(h.aplicarEfeitosPosEntrada).toHaveBeenCalledWith(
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
      const raw = JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: TOKEN });
      const duplicado = adminFake({ erroNoInsert: { code: "23505" } });
      const r = await handleInboundWebhook(duplicado as never, {
        session: { id: "sess-1", organization_id: "org-1", provider: "uazapi" },
        rawBody: raw,
        headers: new Headers(),
        secret: TOKEN,
      });
      expect(r).toEqual({ ok: true, body: { status: "duplicate", conversationId: "conversa-1" } });
      expect(h.marcarConversaComMensagem).not.toHaveBeenCalled();
      expect(h.aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
    });
  });

  describe("corpo do aviso não guarda credencial", () => {
    it("o token da raiz é redigido e o resto do envelope permanece", () => {
      const raw = JSON.stringify(EXEMPLO_DOC_3_1_5);
      const limpo = sanitizarCorpoUazapi(raw);
      expect(limpo).not.toContain("INSTANCE_TOKEN");
      const parsed = JSON.parse(limpo) as { token: string; message: { text: string }; EventType: string };
      expect(parsed.token).toBe("[removido]");
      expect(parsed.message.text).toBe("Oi, quero um orçamento");
      expect(parsed.EventType).toBe("messages");

      expect(sanitizarCorpoUazapi("não é json")).toBe("não é json");
      expect(sanitizarCorpoUazapi("[1,2]")).toBe("[1,2]");
    });

    it("o arquivo do webhook grava raw_body e payload_parsed sem a credencial", async () => {
      const admin = adminFake();
      const raw = JSON.stringify({ ...EXEMPLO_DOC_3_1_5, token: TOKEN });
      const id = await abrirArquivoDoWebhook(admin as never, {
        organizationId: "org-1",
        channelSessionId: "sess-1",
        provider: "uazapi",
        rawBody: raw,
        headers: new Headers(),
      });
      expect(id).toBe("evento-1");
      const chamada = admin.insertChamadas.find((c) => c.tabela === "webhook_events_log");
      expect(chamada).toBeDefined();
      expect(chamada!.row.raw_body).not.toContain(TOKEN);
      expect(JSON.stringify(chamada!.row.payload_parsed)).not.toContain(TOKEN);
      expect(chamada!.row.payload_parsed).toMatchObject({
        token: "[removido]",
        EventType: "messages",
        message: { text: "Oi, quero um orçamento" },
      });
    });
  });

  it("nota de privacidade do módulo aparece no catálogo de recursos opcionais, desligado por padrão", () => {
    const recurso = RECURSOS_OPCIONAIS.find((r) => r.id === "whatsapp_qr_hospedado");
    expect(recurso).toBeDefined();
    expect(recurso!.padrao).toBe("desligado");
    expect(recurso!.oQueFaz).toContain("servidor de terceiro");
    expect(UAZAPI_PRIVACY_NOTE).toContain("servidor de terceiro");
  });
});
