/**
 * Conectar o número oficial pelo SERVIÇO DE CONEXÃO — a rota, com o caminho de gravação
 * de verdade (`gravarCanalOficial`) e só a rede e o banco dublados.
 *
 * O que está em jogo: a chave da pessoa nunca fica gravada; o número que entrega noutro
 * sistema não é tirado de lá sem confirmação; e o desfecho distingue "conectado" de
 * "conectado, mas ainda não recebe".
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "org-1";
const CHAVE = "ec_live_chave-de-teste-0000000000000000";
const TOKEN = "EAAG-token-da-meta-do-numero";
const SEGREDO = "whsec_segredo-do-numero";
const URL_DAQUI = "https://crm.exemplo.com/api/v1/webhooks/meta/tok-do-caminho";

type Linha = Record<string, unknown>;
const escritas: Array<{ op: string; patch: Linha; filtros: Linha }> = [];
const auditoria: Linha[] = [];
const registrarNaMeta = vi.fn();
let ligado: boolean;
let papel: { ok: boolean };
let recusaOrigem: boolean;

function no(op: string, patch: Linha, resultado: () => { data: unknown; error: unknown }) {
  const filtros: Linha = {};
  if (op !== "select") escritas.push({ op, patch, filtros });
  const api = {
    select: () => api,
    eq: (c: string, v: unknown) => ((filtros[c] = v), api),
    is: () => api,
    maybeSingle: async () => resultado(),
    then: (r: (v: unknown) => unknown) => Promise.resolve(resultado()).then(r),
  };
  return api;
}
const admin = {
  from: () => ({
    select: () => no("select", {}, () => ({ data: null, error: null })),
    insert: (p: Linha) => no("insert", p, () => ({ data: { id: "sessao-nova", webhook_path_token: "tok-do-caminho" }, error: null })),
    update: (p: Linha) =>
      no("update", p, () => ({
        data: null,
        error: recusaOrigem && "meta_connection_origin" in p ? { code: "23514", message: "check" } : null,
      })),
  }),
};

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () =>
    papel.ok
      ? { ok: true, org: { orgId: ORG }, user: { id: "u1", idioma: "pt-BR" } }
      : { ok: false, response: new Response(null, { status: 403 }) },
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: async (_db: unknown, modulo: string, org: string) => {
    expect([modulo, org]).toEqual(["conexao_por_servico", ORG]);
    return ligado;
  },
}));
vi.mock("@/lib/channels/meta/validate-credentials", () => ({
  validateMetaCredentials: async () => ({ ok: true, displayPhoneNumber: "5511999998888", verifiedName: "Loja", qualityRating: null }),
}));
vi.mock("@/lib/channels/meta/webhook-da-sessao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  registrarWebhookDaSessao: (...a: unknown[]) => registrarNaMeta(...a),
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: async (_a: unknown, claro: string) => `cifrado(${claro})`,
  decryptWebhookSecret: async () => null,
}));
vi.mock("@/lib/webhooks/url-publica", () => ({ basePublicaDoWebhookMeta: () => "https://crm.exemplo.com" }));
vi.mock("@/lib/audit", () => ({ audit: async (e: Linha) => void auditoria.push(e) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { POST } from "@/app/api/v1/channels/official/connection-service/route";

const NUMERO = {
  id: "c1",
  phone: "+55 11 99999-8888",
  name: "Loja",
  waba_id: "2434045433735175",
  phone_number_id: "1103328999528818",
  status: "connected",
  kind: "coexistence",
  token_ready: true,
};
type Chamada = { metodo: string; caminho: string; auth: string | null; redirect?: string; corpo: Linha | null };
let chamadas: Chamada[];
let respostas: Record<string, () => Response>;
const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status });

beforeEach(() => {
  escritas.length = 0;
  auditoria.length = 0;
  registrarNaMeta.mockReset();
  ligado = true;
  papel = { ok: true };
  recusaOrigem = false;
  chamadas = [];
  respostas = {
    "GET /api/v1/connections": () => json({ data: [NUMERO] }),
    "GET /api/v1/connections/c1?credentials=1": () => json({ ...NUMERO, credentials: { access_token: TOKEN } }),
    "GET /api/v1/connections/c1/inbound": () => json({ mode: "managed", forward_url: null, webhook_url: null }),
    "PUT /api/v1/connections/c1/inbound": () => json({ mode: "managed", forward_url: URL_DAQUI, forward_secret: SEGREDO }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (entrada: string, init: RequestInit = {}) => {
      const u = new URL(entrada);
      expect(u.origin).toBe("https://easycoexistence.com");
      const caminho = u.pathname + u.search;
      const metodo = init.method ?? "GET";
      chamadas.push({
        metodo,
        caminho,
        auth: new Headers(init.headers).get("authorization"),
        redirect: init.redirect,
        corpo: init.body ? (JSON.parse(String(init.body)) as Linha) : null,
      });
      const r = respostas[`${metodo} ${caminho}`];
      if (!r) throw new Error(`sem dublê para ${metodo} ${caminho}`);
      return r();
    }),
  );
});

const pedir = (corpo: Linha) =>
  POST(
    new NextRequest("https://crm.exemplo.com/api/v1/channels/official/connection-service", {
      method: "POST",
      body: JSON.stringify(corpo),
    }),
  );
const conectar = (extra: Linha = {}) => pedir({ acao: "conectar", chave: CHAVE, numero: "c1", ...extra });
const gravado = (coluna: string) => escritas.filter((e) => coluna in e.patch).map((e) => e.patch[coluna]);

describe("a porta", () => {
  it("módulo desligado: 404, sem falar com o serviço", async () => {
    ligado = false;
    expect((await conectar()).status).toBe(404);
    expect(chamadas).toEqual([]);
  });

  it("quem não é admin não passa", async () => {
    papel = { ok: false };
    expect((await conectar()).status).toBe(403);
    expect(chamadas).toEqual([]);
  });

  it("o que não parece chave não sai daqui", async () => {
    // Colar o token da Meta no campo errado não pode mandá-lo a um terceiro.
    const res = await pedir({ acao: "listar", chave: "EAAG-token-da-meta-colado-no-campo-errado" });
    expect(res.status).toBe(422);
    expect(chamadas).toEqual([]);
  });
});

describe("listar", () => {
  it("devolve só o que a tela mostra", async () => {
    respostas["GET /api/v1/connections"] = () =>
      json({ data: [NUMERO, { ...NUMERO, id: "c2", kind: "api_only", token_ready: false }] });
    const res = await pedir({ acao: "listar", chave: ` ${CHAVE} ` });
    const corpo = (await res.json()) as { data: unknown };
    expect(corpo.data).toEqual({
      numeros: [
        { id: "c1", phoneNumberId: NUMERO.phone_number_id, telefone: NUMERO.phone, nome: "Loja", pronto: true, coexistencia: true },
        { id: "c2", phoneNumberId: NUMERO.phone_number_id, telefone: NUMERO.phone, nome: "Loja", pronto: false, coexistencia: false },
      ],
    });
    expect(chamadas).toEqual([
      { metodo: "GET", caminho: "/api/v1/connections", auth: `Bearer ${CHAVE}`, redirect: "error", corpo: null },
    ]);
  });

  it.each([
    [401, 422, /recusou esta chave/],
    [402, 422, /assinatura/],
    [403, 422, /ainda não tem número/],
    [429, 429, /muitas tentativas/],
    [500, 502, /não respondeu/],
  ])("o serviço responde %i: %i, com o que fazer", async (deles, nosso, texto) => {
    respostas["GET /api/v1/connections"] = () => json({ error: { code: "x", message: "y" } }, deles);
    const res = await pedir({ acao: "listar", chave: CHAVE });
    expect(res.status).toBe(nosso);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(texto);
  });

  it("rede caída não vira 'chave errada'", async () => {
    respostas["GET /api/v1/connections"] = () => {
      throw new TypeError("fetch failed");
    };
    const res = await pedir({ acao: "listar", chave: CHAVE });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/chave pode estar certa/);
  });
});

describe("conectar", () => {
  it("grava o canal oficial com a origem do serviço e aponta a entrega para cá", async () => {
    const res = await conectar();
    const corpo = (await res.json()) as { data: Linha };
    expect(res.status).toBe(200);
    expect(corpo.data).toMatchObject({
      connected: true,
      origem: { valor: "easycoexistence" },
      webhookRegistro: { registrado: true, url: URL_DAQUI, erro: null },
    });

    const nova = escritas.find((e) => e.op === "insert")!.patch;
    expect(nova).toMatchObject({
      organization_id: ORG,
      meta_phone_number_id: NUMERO.phone_number_id,
      meta_waba_id: NUMERO.waba_id,
      meta_token_encrypted: `cifrado(${TOKEN})`,
      metadata: { meta_coexistencia: true },
    });
    expect(gravado("meta_connection_origin")).toEqual(["easycoexistence"]);
    expect(chamadas.at(-1)).toMatchObject({
      metodo: "PUT",
      corpo: { mode: "managed", forward_url: URL_DAQUI, rotate_secret: true },
    });
    const doSegredo = escritas.find((e) => e.op === "update" && "webhook_secret_encrypted" in e.patch)!;
    expect(doSegredo.patch).toEqual({ webhook_secret_encrypted: `cifrado(${SEGREDO})` });
    expect(doSegredo.filtros).toEqual({ organization_id: ORG, id: "sessao-nova" });
    // O app da Meta desta instalação não entra nesta porta.
    expect(registrarNaMeta).not.toHaveBeenCalled();
  });

  it("a chave não é gravada, auditada nem devolvida — e o token e o segredo não voltam", async () => {
    const res = await conectar();
    const saida = JSON.stringify([await res.json(), auditoria]);
    expect(JSON.stringify(escritas)).not.toContain(CHAVE);
    for (const segredo of [CHAVE, TOKEN, SEGREDO]) expect(saida).not.toContain(segredo);
    expect(auditoria).toEqual([expect.objectContaining({ action: "channel.connected", resourceId: "sessao-nova" })]);
  });

  it("número que entrega noutro sistema: pergunta antes, mostrando só o servidor", async () => {
    respostas["GET /api/v1/connections/c1/inbound"] = () =>
      json({ mode: "direct", forward_url: null, webhook_url: "https://outro.exemplo.com/hook/segredo-na-url" });
    const res = await conectar();
    const cru = await res.text();
    expect(res.status).toBe(409);
    expect(JSON.parse(cru)).toMatchObject({
      error: { code: "state_conflict", details: { entrega_atual: "outro.exemplo.com" } },
    });
    expect(cru).not.toContain("segredo-na-url");
    expect(escritas).toEqual([]);
    expect(chamadas.some((c) => c.metodo === "PUT")).toBe(false);

    expect((await conectar({ substituir_entrega: true })).status).toBe(200);
    expect(chamadas.at(-1)?.metodo).toBe("PUT");
  });

  it("reconectar o número que já entrega aqui não pergunta nada", async () => {
    respostas["GET /api/v1/connections/c1/inbound"] = () => json({ mode: "managed", forward_url: URL_DAQUI });
    expect((await conectar()).status).toBe(200);
  });

  it("um endereço que só COMEÇA parecido com o nosso é outro sistema", async () => {
    respostas["GET /api/v1/connections/c1/inbound"] = () =>
      json({ mode: "managed", forward_url: "https://crm.exemplo.com.outro.dev/api/v1/webhooks/meta/x" });
    expect((await conectar()).status).toBe(409);
  });

  it("sem o token do número: 422 e nada é gravado", async () => {
    respostas["GET /api/v1/connections/c1?credentials=1"] = () =>
      json({ ...NUMERO, token_ready: false, credentials: { access_token: null } });
    expect((await conectar()).status).toBe(422);
    expect(escritas).toEqual([]);
  });

  it("a entrega falhou: o canal fica conectado, e a tela sabe que ainda não recebe", async () => {
    respostas["PUT /api/v1/connections/c1/inbound"] = () => json({ error: { code: "meta_rejected", message: "x" } }, 502);
    const res = await conectar();
    const corpo = (await res.json()) as { data: { webhookRegistro: { registrado: boolean; erro: string } } };
    expect(res.status).toBe(200);
    expect(corpo.data.webhookRegistro).toMatchObject({ registrado: false, erro: expect.stringMatching(/Meta recusou/) });
    expect(gravado("meta_webhook_override_erro")).toEqual([corpo.data.webhookRegistro.erro]);
  });

  it("banco sem a migration 9827: não tira as mensagens de onde elas chegam hoje", async () => {
    recusaOrigem = true;
    const res = await conectar();
    const corpo = (await res.json()) as { data: { webhookRegistro: { registrado: boolean; erro: string } } };
    expect(corpo.data.webhookRegistro).toMatchObject({ registrado: false, erro: expect.stringMatching(/desatualizado/) });
    expect(chamadas.some((c) => c.metodo === "PUT")).toBe(false);
  });
});
