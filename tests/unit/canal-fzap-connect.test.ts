import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  encrypt: vi.fn(async (_db: unknown, valor: string): Promise<string | null> => `enc:${valor}`),
  decrypt: vi.fn(async (_db: unknown, valor: string) => valor.replace(/^enc:/, "")),
  reactivar: vi.fn(async (_db: unknown, _target: unknown, _patch: unknown, _ator: unknown) => ({
    error: null,
    schemaOutdated: false,
    reactivated: true,
  })),
  fecharPausa: vi.fn(async (_db: unknown, _canal: unknown): Promise<string> => "fechado"),
  resolverSaude: vi.fn(
    async (_db: unknown, _sessao: unknown): Promise<string> => "resolvido",
  ),
}));

vi.mock("@/lib/automation/outbound-ip", () => ({
  assertDestinoResolvidoSeguro: async () => [{ address: "93.184.216.34", family: 4 }],
}));
vi.mock("@/lib/automation/outbound-fetch", () => ({
  fetchNoEnderecoConferido: (u: string | URL, init: RequestInit) => fetch(u, init),
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: (...a: unknown[]) => m.encrypt(...(a as [unknown, string])),
  decryptWebhookSecret: (...a: unknown[]) => m.decrypt(...(a as [unknown, string])),
}));
vi.mock("@/lib/channels/reactivate", () => ({
  reactivateChannelSession: (...a: unknown[]) =>
    m.reactivar(...(a as [unknown, unknown, unknown, unknown])),
}));
vi.mock("@/lib/channels/central-de-pausa", () => ({
  fecharAvisoDePausaDoCanalArquivado: (...a: unknown[]) =>
    m.fecharPausa(...(a as [unknown, unknown])),
}));
vi.mock("@/lib/channels/health", () => ({
  resolverSaudeDaConexaoRemovida: (...a: unknown[]) =>
    m.resolverSaude(...(a as [unknown, unknown])),
}));

import { logger } from "@/lib/logger";
import {
  conectarFzapGerenciado,
  conectarFzapManual,
  desconectarFzap,
  estadoDasConexoesFzap,
  limparWebhookFzapDaConexao,
  listarConexoesFzap,
  mapearStatusFzap,
  reconectarFzap,
  statusVivoFzap,
} from "@/lib/channels/whatsapp-qr";

type Linha = Record<string, unknown>;
type Filtro = [string, unknown];

function casa(row: Linha, filtros: Filtro[]): boolean {
  return filtros.every(([col, val]) => {
    if (col === "__nulo__") return (row[val as string] ?? null) === null;
    return row[col] === val;
  });
}

function fakeAdmin(
  opts: {
    sessao?: Linha | null;
    linhas?: Linha[];
    erroInsert?: { code?: string; message: string } | null;
    erroUpdate?: { code?: string; message: string } | null;
    idInserido?: string;
  } = {},
) {
  const linhas: Linha[] =
    opts.linhas?.map((l) => ({ ...l })) ?? (opts.sessao ? [{ ...opts.sessao }] : []);
  const escritas: Array<{ tipo: "insert" | "update"; payload: Linha; filtros: Filtro[] }> = [];

  function from(tabela: string) {
    if (tabela !== "channel_sessions") throw new Error(`tabela inesperada: ${tabela}`);
    let modo: "select" | "insert" | "update" = "select";
    let payload: Linha = {};
    const filtros: Filtro[] = [];
    const ordens: Array<{ col: string; opts: unknown }> = [];
    let limite: number | null = null;

    function executar() {
      if (modo === "insert") {
        escritas.push({ tipo: "insert", payload: { ...payload }, filtros: [...filtros] });
        if (opts.erroInsert) return { data: null, error: opts.erroInsert };
        const criada = { ...payload, id: (payload.id as string | undefined) ?? opts.idInserido ?? "sess-nova" };
        linhas.push(criada);
        return { data: criada, error: null };
      }
      if (modo === "update") {
        escritas.push({ tipo: "update", payload: { ...payload }, filtros: [...filtros] });
        if (opts.erroUpdate) return { data: null, error: opts.erroUpdate };
        for (const row of linhas) {
          if (casa(row, filtros)) Object.assign(row, payload);
        }
        return { data: null, error: null };
      }
      let achadas = linhas.filter((r) => casa(r, filtros));
      for (const o of [...ordens].reverse()) {
        const dir = (o.opts as { ascending?: boolean } | undefined)?.ascending === false ? -1 : 1;
        achadas = [...achadas].sort((a, b) => {
          const av = a[o.col];
          const bv = b[o.col];
          if (av === bv) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          return String(av).localeCompare(String(bv)) * dir;
        });
      }
      if (limite !== null) achadas = achadas.slice(0, limite);
      return { data: achadas, error: null };
    }

    const q: Record<string, unknown> = {
      select() {
        return q;
      },
      insert(p: Linha) {
        modo = "insert";
        payload = { ...p };
        return q;
      },
      update(p: Linha) {
        modo = "update";
        payload = { ...p };
        return q;
      },
      eq(col: string, val: unknown) {
        filtros.push([col, val]);
        return q;
      },
      is(col: string, val: unknown) {
        filtros.push([val === null ? "__nulo__" : col, val === null ? col : val]);
        return q;
      },
      order(col: string, o: unknown) {
        ordens.push({ col, opts: o });
        return q;
      },
      limit(n: number) {
        limite = n;
        return q;
      },
      async maybeSingle() {
        const r = executar();
        if (modo === "insert") return r;
        const arr = r.data as Linha[] | null;
        return { data: arr?.[0] ?? null, error: r.error };
      },
      async single() {
        return (q.maybeSingle as () => Promise<unknown>)();
      },
      then(onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
        return Promise.resolve(executar()).then(onFulfilled, onRejected);
      },
    };
    return q;
  }

  return { db: { from } as never, escritas, linhas };
}

function stubFetch(
  handler: (req: { url: string; method: string; headers: Record<string, string>; body: unknown }) =>
    | Response
    | Promise<Response>,
) {
  const chamadas: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];
  const f = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers as HeadersInit).entries());
    const body = init.body ? (JSON.parse(String(init.body)) as unknown) : null;
    const req = { url: String(url), method: String(init.method ?? "GET"), headers, body };
    chamadas.push(req);
    return handler(req);
  });
  vi.stubGlobal("fetch", f);
  return { chamadas, f };
}

function ok(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: true, data }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function err(status: number, error: string): Response {
  return new Response(JSON.stringify({ success: false, error }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const BASE = "https://fzap.exemplo.com";
const CRM = "https://crm.exemplo.com";
const TOKEN = "token-da-instancia-12345678";
const SEGREDO = /^[a-f0-9]{64}$/;
const PATH_TOKEN = /^[a-f0-9]{48}$/;

function sessaoBase(over: Linha = {}): Linha {
  return {
    id: "sess-1",
    organization_id: "org-1",
    provider: "fzap",
    display_name: "Atendimento",
    phone_number: "+5511999998888",
    status: "WORKING",
    fzap_instance_id: "inst-1",
    fzap_base_url: BASE,
    fzap_token_encrypted: "enc:tok",
    webhook_secret_encrypted: "enc:segredo",
    fzap_webhook_id: "wh-1",
    webhook_path_token: "path-1",
    created_at: "2026-12-23T10:00:00.000Z",
    archived_at: null,
    ...over,
  };
}

const envOriginal = {
  base: process.env.FZAP_BASE_URL,
  admin: process.env.FZAP_ADMIN_TOKEN,
};

beforeEach(() => {
  delete process.env.FZAP_BASE_URL;
  delete process.env.FZAP_ADMIN_TOKEN;
  m.encrypt.mockClear();
  m.encrypt.mockImplementation(async (_db: unknown, valor: string) => `enc:${valor}`);
  m.decrypt.mockClear();
  m.decrypt.mockImplementation(async (_db: unknown, valor: string) => valor.replace(/^enc:/, ""));
  m.reactivar.mockClear();
  m.reactivar.mockResolvedValue({ error: null, schemaOutdated: false, reactivated: true });
  m.fecharPausa.mockClear();
  m.fecharPausa.mockResolvedValue("fechado");
  m.resolverSaude.mockClear();
  m.resolverSaude.mockResolvedValue("resolvido");
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (envOriginal.base === undefined) delete process.env.FZAP_BASE_URL;
  else process.env.FZAP_BASE_URL = envOriginal.base;
  if (envOriginal.admin === undefined) delete process.env.FZAP_ADMIN_TOKEN;
  else process.env.FZAP_ADMIN_TOKEN = envOriginal.admin;
});

describe("mapa de status FZAP", () => {
  it("só loggedIn true é WORKING; connected sem loggedIn é STARTING ou SCAN_QR_CODE", () => {
    expect(mapearStatusFzap({ connected: true, loggedIn: true, qrCode: null })).toEqual({
      status: "WORKING",
      qrCode: null,
    });
    expect(
      mapearStatusFzap({
        connected: true,
        loggedIn: false,
        qrCode: "data:image/png;base64,QR",
      }),
    ).toEqual({ status: "SCAN_QR_CODE", qrCode: "data:image/png;base64,QR" });
    expect(mapearStatusFzap({ connected: true, loggedIn: false, qrCode: null })).toEqual({
      status: "STARTING",
      qrCode: null,
    });
    expect(mapearStatusFzap({ connected: false, loggedIn: false, qrCode: null })).toEqual({
      status: "STOPPED",
      qrCode: null,
    });
  });

  it("não devolve QR em WORKING nem em STOPPED", () => {
    expect(mapearStatusFzap({ connected: true, loggedIn: true, qrCode: "data:qr" })).toEqual({
      status: "WORKING",
      qrCode: null,
    });
    expect(mapearStatusFzap({ connected: false, loggedIn: false, qrCode: "data:qr" })).toEqual({
      status: "STOPPED",
      qrCode: null,
    });
  });
});

describe("desconexão FZAP", () => {
  it("remove SÓ o webhook criado e nunca chama logout/reset/exclusão de instância", async () => {
    const { chamadas } = stubFetch(() => ok(null));
    const admin = fakeAdmin({ sessao: sessaoBase() });
    const r = await limparWebhookFzapDaConexao(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
    });
    expect(r).toBe("removido");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(`${BASE}/webhook/wh-1`);
    expect(chamadas[0]!.method).toBe("DELETE");
    expect(chamadas[0]!.headers.token).toBe("tok");
    expect(chamadas[0]!.headers.authorization).toBeUndefined();
    expect(chamadas.map((c) => c.url).join(" ")).not.toMatch(/logout|reset|admin\/users/);
  });

  it("sem webhook id não chama a rede e responde nada_a_remover", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({
      sessao: sessaoBase({
        fzap_instance_id: null,
        fzap_webhook_id: null,
      }),
    });
    expect(
      await limparWebhookFzapDaConexao(admin.db, {
        organizationId: "org-1",
        channelSessionId: "sess-1",
      }),
    ).toBe("nada_a_remover");
    expect(f).not.toHaveBeenCalled();
  });

  it("404 na remoção é sucesso idempotente e rede caída é falhou, sem ação destrutiva", async () => {
    stubFetch(() => err(404, "not found"));
    const admin = fakeAdmin({ sessao: sessaoBase() });
    expect(
      await limparWebhookFzapDaConexao(admin.db, {
        organizationId: "org-1",
        channelSessionId: "sess-1",
      }),
    ).toBe("removido");

    stubFetch(() => Promise.reject(new Error("ECONNREFUSED")));
    const admin2 = fakeAdmin({ sessao: sessaoBase() });
    expect(
      await limparWebhookFzapDaConexao(admin2.db, {
        organizationId: "org-1",
        channelSessionId: "sess-1",
      }),
    ).toBe("falhou");
  });

  it("limpa webhook de linha já arquivada (não filtra archived_at)", async () => {
    const { chamadas } = stubFetch(() => ok(null));
    const admin = fakeAdmin({
      sessao: sessaoBase({ archived_at: "2026-08-01T10:00:00.000Z" }),
    });
    expect(
      await limparWebhookFzapDaConexao(admin.db, {
        organizationId: "org-1",
        channelSessionId: "sess-1",
      }),
    ).toBe("removido");
    expect(chamadas).toHaveLength(1);
  });

  it("cai para a credencial ativa da instância quando o token da própria linha não decifra", async () => {
    m.decrypt.mockResolvedValueOnce(null as unknown as string);
    const { chamadas } = stubFetch(() => ok(null));
    const ativa = sessaoBase({
      id: "sess-ativa",
      fzap_instance_id: "inst-1",
      fzap_base_url: BASE,
      fzap_token_encrypted: "enc:tok-ativo",
      fzap_webhook_id: "wh-ativa",
      archived_at: null,
    });
    const alvo = sessaoBase({
      id: "sess-1",
      fzap_instance_id: "inst-1",
      fzap_base_url: BASE,
      fzap_token_encrypted: "enc:quebrado",
      fzap_webhook_id: "wh-1",
      archived_at: "2026-08-01T10:00:00.000Z",
    });
    const admin = fakeAdmin({ linhas: [ativa, alvo] });
    const r = await limparWebhookFzapDaConexao(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
    });
    expect(r).toBe("removido");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(`${BASE}/webhook/wh-1`);
    expect(chamadas[0]!.headers.token).toBe("tok-ativo");
  });

  it("prefere base/token da própria linha mesmo com outra ativa do mesmo instanceId", async () => {
    const { chamadas } = stubFetch(() => ok(null));
    const outra = sessaoBase({
      id: "sess-2",
      fzap_instance_id: "inst-1",
      fzap_base_url: "https://outro.exemplo.com",
      fzap_token_encrypted: "enc:outro-token",
      fzap_webhook_id: "wh-2",
      archived_at: null,
    });
    const alvo = sessaoBase({
      fzap_instance_id: "inst-1",
      fzap_base_url: BASE,
      fzap_token_encrypted: "enc:tok",
      fzap_webhook_id: "wh-1",
      archived_at: "2026-08-01T10:00:00.000Z",
    });
    // A outra linha vem PRIMEIRO: se a busca caísse por instanceId, pegaria
    // a credencial errada.
    const admin = fakeAdmin({ linhas: [outra, alvo] });
    const r = await limparWebhookFzapDaConexao(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
    });
    expect(r).toBe("removido");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(`${BASE}/webhook/wh-1`);
    expect(chamadas[0]!.headers.token).toBe("tok");
  });
});

describe("conectar FZAP manual", () => {
  it("valida status com o token da instância, registra webhook, cifra e grava sem expor segredo", async () => {
    process.env.FZAP_ADMIN_TOKEN = "admin-secreto";
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "GET" && url.endsWith("/session/status")) {
        return ok({
          connected: true,
          loggedIn: false,
          qrCode: null,
          jid: "5511999998888@s.whatsapp.net",
          instanceId: "inst-1",
          token: "nao-pode-vazar",
        });
      }
      if (method === "POST" && url.endsWith("/webhook")) return ok({ id: "wh-1" });
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [] });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: `${BASE}/`,
      token: ` ${TOKEN} `,
      webhookUrlBase: `${CRM}/`,
      userId: "user-1",
      requestId: "req-1",
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.channelSessionId).toBe("sess-nova");
    expect(r.instanceId).toBe("inst-1");
    expect(r.webhookUrl).toMatch(new RegExp(`^${CRM}/api/v1/webhooks/channel/[a-f0-9]{48}$`));
    expect(r.displayName).toBe("WhatsApp +5511999998888");
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(JSON.stringify(r)).not.toContain("enc:");

    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]!.url).toBe(`${BASE}/session/status`);
    expect(chamadas[0]!.headers.token).toBe(TOKEN);
    expect(chamadas[0]!.headers.authorization).toBeUndefined();
    expect(chamadas.some((c) => c.url.includes("/admin/users"))).toBe(false);
    expect(chamadas.some((c) => c.headers.authorization === "admin-secreto")).toBe(false);

    const webhook = chamadas[1]!;
    expect(webhook.url).toBe(`${BASE}/webhook`);
    expect(webhook.headers.token).toBe(TOKEN);
    expect(webhook.headers.authorization).toBeUndefined();
    const body = webhook.body as Record<string, unknown>;
    expect(body.url).toBe(r.webhookUrl);
    expect(body.label).toBe("DeskcommCRM");
    expect(body.events).toEqual(["Message", "Receipt", "ReadReceipt", "Connected", "Disconnected", "MediaRetry"]);
    expect(body.headers).toEqual({ "x-fzap-secret": expect.stringMatching(SEGREDO) });
    expect("active" in body).toBe(false);
    const segredo = (body.headers as Record<string, string>)["x-fzap-secret"]!;
    expect(segredo).not.toBe(TOKEN);

    expect(m.encrypt).toHaveBeenCalledWith(admin.db, TOKEN);
    expect(m.encrypt).toHaveBeenCalledWith(admin.db, segredo);
    expect(admin.escritas).toHaveLength(1);
    const escrita = admin.escritas[0]!;
    expect(escrita.tipo).toBe("insert");
    expect(escrita.payload).toMatchObject({
      organization_id: "org-1",
      provider: "fzap",
      fzap_base_url: BASE,
      fzap_instance_id: "inst-1",
      fzap_token_encrypted: `enc:${TOKEN}`,
      webhook_secret_encrypted: `enc:${segredo}`,
      fzap_webhook_id: "wh-1",
      phone_number: "+5511999998888",
      display_name: "WhatsApp +5511999998888",
      status: "STARTING",
    });
    expect(String(escrita.payload.webhook_path_token)).toMatch(PATH_TOKEN);
    expect(r.webhookUrl).toContain(String(escrita.payload.webhook_path_token));
    expect(escrita.payload.metadata).toMatchObject({ ai_gate: "allowlist" });
    expect(escrita.payload.fzap_token_encrypted).toBe(`enc:${TOKEN}`);
  });

  it("token recusado (401/422) não grava nada nem registra webhook", async () => {
    for (const status of [401, 422]) {
      const { chamadas } = stubFetch(() => err(status, "unauthorized"));
      const admin = fakeAdmin({ linhas: [] });
      const r = await conectarFzapManual(admin.db, {
        organizationId: "org-1",
        baseUrl: BASE,
        token: TOKEN,
        webhookUrlBase: CRM,
        userId: "user-1",
        requestId: "req-1",
      });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.status).toBe(422);
        expect(r.code).toBe("invalid_request");
      }
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]!.method).toBe("GET");
      expect(admin.escritas).toHaveLength(0);
      expect(m.encrypt).not.toHaveBeenCalled();
    }
  });

  it("recusa base URL inválida e token curto sem tocar a rede", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({ linhas: [] });
    const baseInvalida = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: "ftp://fzap.exemplo.com",
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(baseInvalida.ok).toBe(false);
    const tokenCurto = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: "curto",
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(tokenCurto.ok).toBe(false);
    if (!tokenCurto.ok) expect(tokenCurto.status).toBe(422);
    expect(f).not.toHaveBeenCalled();
  });

  it("reconecta sessão manual existente atualizando o webhook por PUT, sem orfanar o antigo", async () => {
    const existente = sessaoBase({ archived_at: null, status: "STOPPED", fzap_webhook_id: "wh-1" });
    const { chamadas } = stubFetch(({ method, url, body }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "PUT" && url.endsWith("/webhook/wh-1")) {
        const b = body as Record<string, unknown>;
        expect(b.url).toContain("/api/v1/webhooks/channel/");
        return ok({ id: "wh-1" });
      }
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [existente] });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      displayName: "Meu número",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.channelSessionId).toBe("sess-1");
    expect(r.displayName).toBe("Meu número");
    // Nenhum POST /webhook: a operação de webhook foi só o PUT no id existente.
    const opsWebhook = chamadas.filter((c) => c.url.includes("/webhook"));
    expect(opsWebhook).toHaveLength(1);
    expect(opsWebhook[0]!.method).toBe("PUT");
    expect(opsWebhook[0]!.url).toBe(`${BASE}/webhook/wh-1`);
    expect(chamadas.some((c) => c.url.endsWith("/webhook") && c.method === "POST")).toBe(false);

    const escritas = admin.escritas.filter((e) => e.tipo === "update");
    expect(escritas).toHaveLength(1);
    expect(escritas[0]!.payload).not.toHaveProperty("organization_id");
    expect(escritas[0]!.payload).not.toHaveProperty("provider");
    expect(escritas[0]!.payload).toMatchObject({
      fzap_webhook_id: "wh-1",
      status: "STARTING",
      display_name: "Meu número",
    });
    expect(m.reactivar).not.toHaveBeenCalled();
  });

  it("PUT 404 no webhook existente cai para POST /webhook e grava o id novo", async () => {
    const existente = sessaoBase({ archived_at: null, status: "STOPPED", fzap_webhook_id: "wh-orfao" });
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "PUT" && url.endsWith("/webhook/wh-orfao")) return err(404, "not found");
      if (method === "POST" && url.endsWith("/webhook")) return ok({ id: "wh-novo" });
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [existente] });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(true);
    expect(chamadas.filter((c) => c.url.includes("/webhook")).map((c) => `${c.method} ${c.url}`)).toEqual([
      `PUT ${BASE}/webhook/wh-orfao`,
      `POST ${BASE}/webhook`,
    ]);
    const update = admin.escritas.find((e) => e.tipo === "update")!;
    expect(update.payload).toMatchObject({ fzap_webhook_id: "wh-novo" });
  });

  it("PUT 404 cai para POST e, se gravar falhar, remove só o webhook recém-criado", async () => {
    const existente = sessaoBase({ archived_at: null, status: "STOPPED", fzap_webhook_id: "wh-1" });
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "PUT" && url.endsWith("/webhook/wh-1")) return err(404, "not found");
      if (method === "POST" && url.endsWith("/webhook")) return ok({ id: "wh-novo" });
      if (method === "DELETE" && url.endsWith("/webhook/wh-novo")) return ok(null);
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [existente], erroUpdate: { message: "banco fora" } });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(500);
    expect(chamadas.some((c) => c.method === "DELETE" && c.url.endsWith("/webhook/wh-novo"))).toBe(true);
    expect(chamadas.some((c) => c.method === "DELETE" && c.url.endsWith("/webhook/wh-1"))).toBe(false);
  });

  it("POST /webhook sem data.id falha 502 sem gravar", async () => {
    stubFetch(({ method, url }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "POST" && url.endsWith("/webhook")) return ok({});
      throw new Error("inesperado");
    });
    const admin = fakeAdmin({ linhas: [] });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(502);
    expect(admin.escritas).toHaveLength(0);
  });

  it("falha ao cifrar na conexão manual não registra webhook nem grava", async () => {
    m.encrypt.mockResolvedValueOnce(null);
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "GET" && url.endsWith("/session/status")) {
        return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      }
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [] });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(422);
    expect(chamadas.filter((c) => c.url.includes("/webhook"))).toHaveLength(0);
    expect(chamadas.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${BASE}/session/status`]);
    expect(admin.escritas).toHaveLength(0);
  });

  it("PUT no webhook existente com falha ao gravar NÃO remove o webhook vivo", async () => {
    const existente = sessaoBase({ archived_at: null, status: "STOPPED", fzap_webhook_id: "wh-1" });
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "PUT" && url.endsWith("/webhook/wh-1")) return ok({ id: "wh-1" });
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [existente], erroUpdate: { message: "falha ao gravar" } });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(500);
      expect(r.code).toBe("internal_error");
    }
    expect(chamadas.some((c) => c.method === "DELETE")).toBe(false);
    expect(chamadas.filter((c) => c.url.includes("/webhook")).map((c) => `${c.method} ${c.url}`)).toEqual([
      `PUT ${BASE}/webhook/wh-1`,
    ]);
  });

  it("POST de webhook novo com falha ao gravar compensa removendo o recém-criado", async () => {
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "POST" && url.endsWith("/webhook")) return ok({ id: "wh-novo" });
      if (method === "DELETE" && url.endsWith("/webhook/wh-novo")) return ok(null);
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [], erroInsert: { code: "XX000", message: "falha ao gravar" } });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(500);
    expect(chamadas.some((c) => c.method === "DELETE" && c.url === `${BASE}/webhook/wh-novo`)).toBe(true);
  });

  it("reativa sessão arquivada via reactivateChannelSession", async () => {
    const arquivada = sessaoBase({
      archived_at: "2026-08-01T10:00:00.000Z",
      fzap_token_encrypted: "enc:antigo",
    });
    stubFetch(({ method, url }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "PUT" && url.endsWith("/webhook/wh-1")) return err(404, "not found");
      if (method === "POST" && url.endsWith("/webhook")) return ok({ id: "wh-3" });
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [arquivada] });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.channelSessionId).toBe("sess-1");
    expect(m.reactivar).toHaveBeenCalledTimes(1);
    const chamada = m.reactivar.mock.calls[0]!;
    expect(chamada[1]).toMatchObject({
      organizationId: "org-1",
      channelSessionId: "sess-1",
      archivedAt: "2026-08-01T10:00:00.000Z",
    });
    expect((chamada[2] as Record<string, unknown>).fzap_webhook_id).toBe("wh-3");
  });

  it("conflito 23505 devolve 409 conflict e compensa removendo o webhook recém-criado", async () => {
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      if (method === "POST" && url.endsWith("/webhook")) return ok({ id: "wh-1" });
      if (method === "DELETE" && url.endsWith("/webhook/wh-1")) return ok(null);
      throw new Error("inesperado");
    });
    const admin = fakeAdmin({
      linhas: [],
      erroInsert: { code: "23505", message: "duplicate key" },
    });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toEqual({
      ok: false,
      status: 409,
      code: "conflict",
      message: "Já existe uma conexão ativa para esta instância.",
    });
    expect(chamadas.some((c) => c.method === "DELETE" && c.url === `${BASE}/webhook/wh-1`)).toBe(true);
    expect(chamadas.map((c) => c.url).join(" ")).not.toMatch(/logout|reset|admin\/users/);
  });

  it("se o registro do webhook falha, não grava sessão", async () => {
    stubFetch(({ method }) => {
      if (method === "GET") return ok({ connected: true, loggedIn: false, jid: null, instanceId: "inst-1" });
      return err(500, "falha");
    });
    const admin = fakeAdmin({ linhas: [] });
    const r = await conectarFzapManual(admin.db, {
      organizationId: "org-1",
      baseUrl: BASE,
      token: TOKEN,
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(502);
    expect(admin.escritas).toHaveLength(0);
  });
});

describe("conectar FZAP gerenciado", () => {
  it("falha 422 com mensagem exata sem as duas envs", async () => {
    const { f } = stubFetch(() => ok(null));
    process.env.FZAP_BASE_URL = "https://fzap.gerenciado";
    const admin = fakeAdmin({ linhas: [] });
    const r = await conectarFzapGerenciado(admin.db, {
      organizationId: "org-1",
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toEqual({
      ok: false,
      status: 422,
      code: "invalid_request",
      message: "O modo gerenciado não está habilitado nesta instalação.",
    });
    expect(f).not.toHaveBeenCalled();
    expect(admin.escritas).toHaveLength(0);
  });

  it("cria instância com admin token, conecta e registra webhook com token da instância", async () => {
    process.env.FZAP_BASE_URL = "https://fzap.gerenciado";
    process.env.FZAP_ADMIN_TOKEN = "admin-token-secreto";
    let tokenInstancia = "";
    const { chamadas } = stubFetch(({ method, url, headers, body }) => {
      if (method === "POST" && url === "https://fzap.gerenciado/admin/users") {
        expect(headers.authorization).toBe("admin-token-secreto");
        expect(headers.token).toBeUndefined();
        const b = body as Record<string, unknown>;
        expect(b.name).toBe("DeskcommCRM");
        tokenInstancia = String(b.token);
        expect(tokenInstancia).toMatch(SEGREDO);
        return ok({ id: "inst-nova" });
      }
      if (method === "POST" && url === "https://fzap.gerenciado/session/connect") {
        expect(headers.token).toBe(tokenInstancia);
        expect(headers.authorization).toBeUndefined();
        expect(body).toEqual({ immediate: true });
        return ok({ connected: true, loggedIn: false });
      }
      if (method === "POST" && url === "https://fzap.gerenciado/webhook") {
        expect(headers.token).toBe(tokenInstancia);
        expect(headers.authorization).toBeUndefined();
        const b = body as Record<string, unknown>;
        expect(b.url).toMatch(/^https:\/\/crm\.exemplo\.com\/api\/v1\/webhooks\/channel\/[a-f0-9]{48}$/);
        expect(b.label).toBe("DeskcommCRM");
        expect(b.events).toEqual(["Message", "Receipt", "ReadReceipt", "Connected", "Disconnected", "MediaRetry"]);
        expect(b.headers).toEqual({ "x-fzap-secret": expect.stringMatching(SEGREDO) });
        expect("active" in b).toBe(false);
        return ok({ id: "wh-9" });
      }
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [] });
    const r = await conectarFzapGerenciado(admin.db, {
      organizationId: "org-1",
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.channelSessionId).toBe("sess-nova");
    expect(r.instanceId).toBe("inst-nova");
    expect(r.displayName).toBe("WhatsApp inst-nova");
    expect(r.webhookUrl).toMatch(/\/api\/v1\/webhooks\/channel\/[a-f0-9]{48}$/);
    expect(JSON.stringify(r)).not.toContain(tokenInstancia);
    expect(JSON.stringify(r)).not.toContain("admin-token-secreto");

    expect(chamadas).toHaveLength(3);
    expect(chamadas.every((c) => !c.url.includes("/session/logout") && !c.url.includes("/session/reset"))).toBe(true);
    expect(chamadas.every((c) => c.method !== "DELETE")).toBe(true);
    expect(m.encrypt).toHaveBeenCalledWith(admin.db, tokenInstancia);
    const escrita = admin.escritas[0]!;
    expect(escrita.payload).toMatchObject({
      organization_id: "org-1",
      provider: "fzap",
      fzap_base_url: "https://fzap.gerenciado",
      fzap_instance_id: "inst-nova",
      fzap_token_encrypted: `enc:${tokenInstancia}`,
      fzap_webhook_id: "wh-9",
      display_name: "WhatsApp inst-nova",
      status: "STARTING",
    });
    expect(escrita.payload.fzap_token_encrypted).toBe(`enc:${tokenInstancia}`);
  });

  it("falha ao cifrar no modo gerenciado não registra webhook nem grava", async () => {
    process.env.FZAP_BASE_URL = "https://fzap.gerenciado";
    process.env.FZAP_ADMIN_TOKEN = "admin-token-secreto";
    m.encrypt.mockResolvedValueOnce(null);
    const { chamadas } = stubFetch(({ method, url }) => {
      if (method === "POST" && url.endsWith("/admin/users")) return ok({ id: "inst-nova" });
      if (method === "POST" && url.endsWith("/session/connect")) return ok({ connected: true });
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ linhas: [] });
    const r = await conectarFzapGerenciado(admin.db, {
      organizationId: "org-1",
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(422);
    expect(chamadas.filter((c) => c.url.includes("/webhook"))).toHaveLength(0);
    expect(chamadas.some((c) => c.method === "DELETE")).toBe(false);
    expect(admin.escritas).toHaveLength(0);
  });

  it("falha depois do webhook compensa com DELETE /webhook/{id} e NUNCA DELETE /admin/users", async () => {
    process.env.FZAP_BASE_URL = "https://fzap.gerenciado";
    process.env.FZAP_ADMIN_TOKEN = "admin-token-secreto";
    let tokenInstancia = "";
    const { chamadas } = stubFetch(({ method, url, headers, body }) => {
      if (url.endsWith("/admin/users")) {
        tokenInstancia = String((body as Record<string, unknown>).token);
        return ok({ id: "inst-nova" });
      }
      if (url.endsWith("/session/connect")) return ok({ connected: true });
      if (url.endsWith("/webhook") && method === "POST") return ok({ id: "wh-tmp" });
      if (url.endsWith("/webhook/wh-tmp") && method === "DELETE") {
        expect(headers.token).toBe(tokenInstancia);
        expect(headers.authorization).toBeUndefined();
        return ok(null);
      }
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({
      linhas: [],
      erroInsert: { code: "XX000", message: "falha ao gravar" },
    });
    const r = await conectarFzapGerenciado(admin.db, {
      organizationId: "org-1",
      webhookUrlBase: CRM,
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(500);
    expect(chamadas.some((c) => c.method === "DELETE" && c.url === "https://fzap.gerenciado/webhook/wh-tmp")).toBe(true);
    expect(chamadas.some((c) => c.url.includes("/admin/users") && c.method === "DELETE")).toBe(false);
    expect(chamadas.map((c) => c.url).join(" ")).not.toMatch(/logout|reset/);
  });
});

describe("reconectar FZAP", () => {
  it("chama POST /session/connect {immediate:true} e atualiza para STARTING, sem logout/reset", async () => {
    const { chamadas } = stubFetch(({ method, url, headers, body }) => {
      if (method === "POST" && url.endsWith("/session/connect")) {
        expect(headers.token).toBe("tok");
        expect(headers.authorization).toBeUndefined();
        expect(body).toEqual({ immediate: true });
        return ok({ connected: true });
      }
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ sessao: sessaoBase({ status: "STOPPED" }) });
    const r = await reconectarFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r).toEqual({ ok: true, status: "STARTING" });
    expect(admin.escritas).toHaveLength(1);
    expect(admin.escritas[0]!.tipo).toBe("update");
    expect(admin.escritas[0]!.payload).toMatchObject({ status: "STARTING", status_reason: null });
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(`${BASE}/session/connect`);
    expect(chamadas.map((c) => c.url).join(" ")).not.toMatch(/logout|reset/);
  });

  it("409/mensagem already connected é sucesso", async () => {
    stubFetch(() => err(409, "already connected"));
    const admin = fakeAdmin({ sessao: sessaoBase({ status: "STARTING" }) });
    const r = await reconectarFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r).toEqual({ ok: true, status: "STARTING" });
  });

  it("sessão inexistente devolve 404 sem chamar a rede", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({ linhas: [] });
    const r = await reconectarFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(404);
      expect(r.code).toBe("not_found");
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("sessão arquivada devolve 404 sem chamar a rede nem gravar", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({
      sessao: sessaoBase({ archived_at: "2026-08-01T10:00:00.000Z" }),
    });
    const r = await reconectarFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(404);
      expect(r.code).toBe("not_found");
      expect(r.message).toBe("Conexão não encontrada.");
    }
    expect(f).not.toHaveBeenCalled();
    expect(admin.escritas).toHaveLength(0);
  });
});

describe("status vivo FZAP", () => {
  it("devolve só os campos normalizados, inclui QR em SCAN_QR_CODE e atualiza o status", async () => {
    const { chamadas } = stubFetch(({ method, url, headers }) => {
      if (method === "GET" && url.endsWith("/session/status")) {
        expect(headers.token).toBe("tok");
        return ok({
          connected: true,
          loggedIn: false,
          qrCode: "data:image/png;base64,QR",
          jid: null,
          token: "segredo-que-nao-sai",
          baseUrl: BASE,
        });
      }
      throw new Error("inesperado");
    });
    const admin = fakeAdmin({ sessao: sessaoBase({ status: "STARTING" }) });
    const r = await statusVivoFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.estado).toEqual({
      session_id: "sess-1",
      display_name: "Atendimento",
      phone_number: "+5511999998888",
      connected: true,
      logged_in: false,
      qr_code: "data:image/png;base64,QR",
      jid: null,
      status: "SCAN_QR_CODE",
      reachable: true,
    });
    expect(Object.keys(r.estado).sort()).toEqual([
      "connected",
      "display_name",
      "jid",
      "logged_in",
      "phone_number",
      "qr_code",
      "reachable",
      "session_id",
      "status",
    ]);
    expect(JSON.stringify(r)).not.toContain("tok");
    expect(JSON.stringify(r)).not.toContain(BASE);
    expect(admin.escritas).toHaveLength(1);
    expect(admin.escritas[0]!.payload).toMatchObject({ status: "SCAN_QR_CODE" });
    expect(chamadas).toHaveLength(1);
  });

  it("não grava WORKING sem loggedIn e não atualiza quando o status não mudou", async () => {
    stubFetch(() =>
      ok({
        connected: true,
        loggedIn: true,
        qrCode: "data:image/png;base64,QR",
        jid: "5511999998888@s.whatsapp.net",
      }),
    );
    const adminJaWorking = fakeAdmin({ sessao: sessaoBase({ status: "WORKING" }) });
    const r = await statusVivoFzap(adminJaWorking.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.estado).toMatchObject({
        status: "WORKING",
        connected: true,
        logged_in: true,
        qr_code: null,
        jid: "5511999998888@s.whatsapp.net",
      });
    }
    expect(adminJaWorking.escritas).toHaveLength(0);
  });

  it("credencial recusada devolve FAILED com connected/logged_in falsos e grava FAILED", async () => {
    stubFetch(() => err(401, "unauthorized"));
    const admin = fakeAdmin({ sessao: sessaoBase({ status: "WORKING" }) });
    const r = await statusVivoFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.estado).toMatchObject({
      status: "FAILED",
      connected: false,
      logged_in: false,
      qr_code: null,
      jid: null,
    });
    expect(admin.escritas).toHaveLength(1);
    expect(admin.escritas[0]!.payload).toMatchObject({ status: "FAILED" });
  });

  it("inalcançável devolve reachable:false e NÃO altera o status do banco", async () => {
    stubFetch(() => Promise.reject(new Error("ECONNREFUSED")));
    const admin = fakeAdmin({ sessao: sessaoBase({ status: "WORKING" }) });
    const r = await statusVivoFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.estado).toMatchObject({
      reachable: false,
      status: "WORKING",
      connected: false,
      logged_in: false,
    });
    expect(admin.escritas).toHaveLength(0);
  });

  it("sessão inexistente devolve 404", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({ linhas: [] });
    const r = await statusVivoFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });

  it("sessão arquivada devolve 404 sem chamar a rede nem gravar", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({
      sessao: sessaoBase({ archived_at: "2026-08-01T10:00:00.000Z" }),
    });
    const r = await statusVivoFzap(admin.db, { organizationId: "org-1", channelSessionId: "sess-1" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(404);
      expect(r.code).toBe("not_found");
    }
    expect(f).not.toHaveBeenCalled();
    expect(admin.escritas).toHaveLength(0);
  });
});

describe("estado das conexões FZAP", () => {
  it("lista só conexões ativas do provider sem decifrar token nem expor base URL", async () => {
    const admin = fakeAdmin({
      linhas: [
        sessaoBase(),
        sessaoBase({
          id: "sess-arquivada",
          archived_at: "2026-08-01T10:00:00.000Z",
          fzap_instance_id: "inst-old",
        }),
        sessaoBase({
          id: "sess-waha",
          provider: "waha",
          fzap_instance_id: "inst-waha",
          created_at: "2026-12-22T10:00:00.000Z",
        }),
        sessaoBase({
          id: "sess-2",
          fzap_instance_id: "inst-2",
          fzap_webhook_id: null,
          webhook_path_token: null,
          display_name: "Sem webhook",
        }),
      ],
    });
    const estado = await estadoDasConexoesFzap(admin.db, "org-1");
    expect(estado.label).toBe("FZAP");
    expect(estado.modes).toEqual({ managed: false, manual: true });
    expect(estado.connections.map((c) => c.id).sort()).toEqual(["sess-1", "sess-2"]);
    const primeira = estado.connections.find((c) => c.id === "sess-1")!;
    expect(primeira).toMatchObject({
      id: "sess-1",
      display_name: "Atendimento",
      phone_number: "+5511999998888",
      status: "WORKING",
      fzap_instance_id: "inst-1",
      fzap_webhook_id: "wh-1",
      created_at: "2026-12-23T10:00:00.000Z",
    });
    expect(primeira.webhook_url).toMatch(/\/api\/v1\/webhooks\/channel\/path-1$/);
    expect(JSON.stringify(estado)).not.toContain("enc:tok");
    expect(JSON.stringify(estado)).not.toContain(BASE);
    expect(m.decrypt).not.toHaveBeenCalled();
    const semWebhook = estado.connections.find((c) => c.id === "sess-2")!;
    expect(semWebhook.webhook_url).toBeNull();
  });

  it("modes.managed liga com as duas envs e listarConexoesFzap devolve array", async () => {
    process.env.FZAP_BASE_URL = "https://fzap.gerenciado";
    process.env.FZAP_ADMIN_TOKEN = "admin";
    const admin = fakeAdmin({ linhas: [sessaoBase()] });
    const estado = await estadoDasConexoesFzap(admin.db, "org-1");
    expect(estado.modes).toEqual({ managed: true, manual: true });
    const lista = await listarConexoesFzap(admin.db, "org-1");
    expect(lista).toHaveLength(1);
  });
});

describe("desconectar FZAP", () => {
  it("remove o webhook, arquiva a linha e rotaciona segredos/path token sem logout/reset", async () => {
    const { chamadas } = stubFetch(({ method, url, headers }) => {
      if (method === "DELETE" && url.endsWith("/webhook/wh-1")) {
        expect(headers.token).toBe("tok");
        return ok(null);
      }
      throw new Error(`inesperado ${method} ${url}`);
    });
    const admin = fakeAdmin({ sessao: sessaoBase() });
    const antes = Date.now();
    const r = await desconectarFzap(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toEqual({ ok: true, webhook: "removido" });
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(`${BASE}/webhook/wh-1`);
    expect(chamadas.map((c) => c.url).join(" ")).not.toMatch(/logout|reset|admin\/users/);

    expect(m.encrypt).toHaveBeenCalledTimes(2);
    const update = admin.escritas.find((e) => e.tipo === "update")!;
    expect(update.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", "org-1"],
        ["id", "sess-1"],
      ]),
    );
    expect(update.payload).toMatchObject({
      status: "STOPPED",
      status_reason: "desconectado_pelo_crm",
      fzap_webhook_id: null,
    });
    expect(update.payload.last_status_change_at).toBe(update.payload.archived_at);
    expect(m.resolverSaude).toHaveBeenCalledWith(admin.db, {
      id: "sess-1",
      organization_id: "org-1",
      status: "STOPPED",
    });
    expect(String(update.payload.webhook_path_token)).toMatch(PATH_TOKEN);
    expect(update.payload.webhook_path_token).not.toBe("path-1");
    expect(update.payload.fzap_token_encrypted).not.toBe("enc:tok");
    expect(String(update.payload.fzap_token_encrypted)).toMatch(/^enc:[a-f0-9]{64}$/);
    expect(String(update.payload.webhook_secret_encrypted)).toMatch(/^enc:[a-f0-9]{64}$/);
    const arquivadaEm = Date.parse(String(update.payload.archived_at));
    expect(arquivadaEm).toBeGreaterThanOrEqual(antes - 1000);
    expect(arquivadaEm).toBeLessThanOrEqual(Date.now() + 1000);
    expect(m.fecharPausa).toHaveBeenCalledWith(admin.db, {
      id: "sess-1",
      organization_id: "org-1",
    });
  });

  it("falha no fechador de pausa não derruba a desconexão", async () => {
    m.fecharPausa.mockRejectedValueOnce(new Error("pausa fora do ar"));
    stubFetch(() => ok(null));
    const admin = fakeAdmin({ sessao: sessaoBase() });
    const r = await desconectarFzap(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toEqual({ ok: true, webhook: "removido" });
    expect(admin.escritas.some((e) => e.tipo === "update")).toBe(true);
  });

  it("falha no fechador de saúde não derruba a desconexão e loga warn", async () => {
    m.resolverSaude.mockRejectedValueOnce(new Error("saude fora do ar"));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    stubFetch(() => ok(null));
    const admin = fakeAdmin({ sessao: sessaoBase() });
    const r = await desconectarFzap(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toEqual({ ok: true, webhook: "removido" });
    expect(admin.escritas.some((e) => e.tipo === "update")).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      "desconexão FZAP: não fechei os avisos de saúde",
      expect.objectContaining({ channel_session_id: "sess-1", organization_id: "org-1" }),
    );
    warn.mockRestore();
  });

  it("falha ao cifrar na desconexão não remove webhook nem altera a linha", async () => {
    m.encrypt.mockResolvedValueOnce(null);
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({ sessao: sessaoBase() });
    const r = await desconectarFzap(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(422);
    expect(f).not.toHaveBeenCalled();
    expect(admin.escritas).toHaveLength(0);
  });

  it("sem webhook id não chama a rede e devolve sem_webhook", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({ sessao: sessaoBase({ fzap_webhook_id: null }) });
    const r = await desconectarFzap(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toEqual({ ok: true, webhook: "sem_webhook" });
    expect(f).not.toHaveBeenCalled();
    expect(admin.escritas.some((e) => e.tipo === "update")).toBe(true);
  });

  it("falha ao remover webhook devolve webhook:falhou e ainda arquiva; 404 conta como removido", async () => {
    stubFetch(() => Promise.reject(new Error("ECONNREFUSED")));
    const admin = fakeAdmin({ sessao: sessaoBase() });
    const r = await desconectarFzap(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r).toEqual({ ok: true, webhook: "falhou" });
    const updateFalha = admin.escritas.find((e) => e.tipo === "update")!;
    expect(updateFalha.payload).toMatchObject({ fzap_webhook_id: "wh-1" });
    // Token válido preservado para a limpeza posterior conseguir autenticar;
    // caminho e segredo do webhook continuam rotacionados.
    expect(updateFalha.payload).not.toHaveProperty("fzap_token_encrypted");
    expect(admin.linhas.find((l) => l.id === "sess-1")?.fzap_token_encrypted).toBe("enc:tok");
    expect(String(updateFalha.payload.webhook_path_token)).not.toBe("path-1");
    expect(String(updateFalha.payload.webhook_secret_encrypted)).not.toBe("enc:segredo");

    stubFetch(() => err(404, "not found"));
    const admin2 = fakeAdmin({ sessao: sessaoBase() });
    const r2 = await desconectarFzap(admin2.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r2).toEqual({ ok: true, webhook: "removido" });
    const updateRemovido = admin2.escritas.find((e) => e.tipo === "update")!;
    expect(updateRemovido.payload).toMatchObject({ fzap_webhook_id: null });
  });

  it("sessão inexistente devolve 404 sem chamar a rede", async () => {
    const { f } = stubFetch(() => ok(null));
    const admin = fakeAdmin({ linhas: [] });
    const r = await desconectarFzap(admin.db, {
      organizationId: "org-1",
      channelSessionId: "sess-1",
      userId: "user-1",
      requestId: "req-1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });
});
