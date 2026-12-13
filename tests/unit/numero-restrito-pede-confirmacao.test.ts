/**
 * RECONECTAR UM NÚMERO RESTRITO PEDE CONFIRMAÇÃO — E NÃO CHAMA O WAHA (#5892).
 *
 * As três portas que religam a sessão (`reconnect`, `qr`, `pairing-code`) são
 * dirigidas pelo handler REAL, com dublês de autenticação, banco e transporte.
 * O que se prova, caso a caso:
 *
 *   - com o número restrito (`status_reason = envio_restrito_463/475`) e SEM
 *     `confirmar_restrito`, as três respondem 409 `numero_restrito` e o WAHA
 *     NÃO é chamado — nem `stop`/`start`, nem `/auth/qr`, nem
 *     `/auth/request-code`;
 *   - com `confirmar_restrito`, o caminho de sempre continua (200), e a
 *     auditoria de `channel.reconnected` registra a escolha;
 *   - número sem restrição não muda: a guarda não engoliu o caminho bom.
 *
 * O `ate` sai do que a linha conhece (`metadata.restricao_ate`) e é `null`
 * quando o prazo não foi medido — a tela não inventa data.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthUser } from "@/lib/auth/types";

const h = vi.hoisted(() => ({
  role: vi.fn(),
  mfa: vi.fn(),
  support: vi.fn(),
  createClient: vi.fn(),
  createAdmin: vi.fn(),
  waha: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  requireRole: h.role,
}));
vi.mock("@/lib/auth/server", () => ({
  mfaEmDivida: h.mfa,
  requireAuth: vi.fn(),
  loadAuthUser: vi.fn(),
  orgAtivaSemPortao: vi.fn(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.support }));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.createAdmin }));
vi.mock("@/lib/grupos/sincronizar-filtro", () => ({
  sincronizarRecebimentoDeGrupos: vi.fn(async () => "sincronizado"),
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/waha/client", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getWahaClient: h.waha,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const CANAL = "44444444-4444-4444-8444-444444444444";
/** Outro canal, para não esbarrar no balde de rate limit do primeiro. */
const CANAL2 = "55555555-5555-4555-8555-555555555555";
const NOME_SESSAO = "org_22222222";
const PRAZO = "2026-12-20T18:00:00.000Z";

type Linha = Record<string, unknown>;

interface Registro {
  escritas: Array<{ table: string; patch: Linha }>;
  linhas: Linha[];
}

function canalRestrito(over: Linha = {}): Linha {
  return {
    id: CANAL,
    organization_id: ORG,
    provider: "waha",
    waha_session_name: NOME_SESSAO,
    display_name: "Vendas",
    phone_number: "+5531999998888",
    status: "WORKING",
    status_reason: "envio_restrito_463",
    metadata: null,
    archived_at: null,
    ...over,
  };
}

/**
 * Banco de mentira: aplica os filtros de verdade e guarda as escritas.
 *
 * É o mínimo que as três rotas usam — `select`, `update`, `eq`, `in`,
 * `order`, `limit`, `maybeSingle`. O `rpc` devolve sucesso vazio: a vaga do
 * plano (`fn_vaga_ao_reviver_canal`) não é o assunto daqui.
 */
function makeDb(sessions: Linha[]): Registro {
  const registro: Registro = { escritas: [], linhas: sessions };

  class Q implements PromiseLike<unknown> {
    private filtros: Array<[string, unknown]> = [];
    private colunas = "";
    private unica = false;

    constructor(
      private readonly table: string,
      private readonly op: "select" | "update",
      private readonly patch: Linha | null = null,
    ) {}

    select(cols?: string): this {
      this.colunas = cols ?? "";
      return this;
    }
    eq(col: string, val: unknown): this {
      this.filtros.push([col, val]);
      return this;
    }
    in(col: string, val: unknown[]): this {
      this.filtros.push([col, val]);
      return this;
    }
    is(col: string, val: unknown): this {
      this.filtros.push([col, val]);
      return this;
    }
    neq(col: string, val: unknown): this {
      this.filtros.push([col, { nao: val }]);
      return this;
    }
    order(): this {
      return this;
    }
    limit(): this {
      return this;
    }
    maybeSingle(): this {
      this.unica = true;
      return this;
    }
    single(): this {
      this.unica = true;
      return this;
    }

    private casam(): Linha[] {
      return registro.linhas.filter((l) =>
        this.filtros.every(([c, v]) => {
          if (v !== null && typeof v === "object" && !Array.isArray(v) && "nao" in v) {
            return (l[c] ?? null) !== (v as { nao: unknown }).nao;
          }
          return Array.isArray(v) ? v.includes(l[c]) : (l[c] ?? null) === v;
        }),
      );
    }

    private executar(): { data: unknown; error: unknown } {
      if (this.op === "select") {
        // Projeta as colunas pedidas, como o PostgREST: coluna que a rota não
        // selecionou chega `undefined` — senão o dublê esconderia um select
        // que esqueceu `status` e a régua passaria por acaso.
        const cols = this.colunas.split(",").map((c) => c.trim()).filter(Boolean);
        const projetar = (l: Linha): Linha =>
          cols.length === 0 || cols.includes("*")
            ? l
            : Object.fromEntries(cols.map((c) => [c, l[c]]));
        const achadas = this.casam().map(projetar);
        return { data: this.unica ? (achadas[0] ?? null) : achadas, error: null };
      }
      registro.escritas.push({ table: this.table, patch: this.patch ?? {} });
      const casadas = this.casam();
      for (const l of casadas) Object.assign(l, this.patch ?? {});
      return { data: null, error: null };
    }

    then<R1 = unknown, R2 = never>(
      onOk?: ((v: { data: unknown; error: unknown }) => R1 | PromiseLike<R1>) | null,
      onErr?: ((r: unknown) => R2 | PromiseLike<R2>) | null,
    ): PromiseLike<R1 | R2> {
      return Promise.resolve(this.executar()).then(onOk, onErr);
    }
  }

  const client = {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => ({
      select: (cols?: string) => new Q(table, "select").select(cols),
      update: (patch: Linha) => new Q(table, "update", patch),
    }),
  };

  h.createClient.mockResolvedValue(client as never);
  h.createAdmin.mockReturnValue(client as never);
  return registro;
}

function transporte() {
  const cliente = {
    stopSession: vi.fn(async () => undefined),
    logoutSession: vi.fn(async () => undefined),
    startSession: vi.fn(async () => ({ status: "STARTING" })),
    getVerifiedSession: vi.fn(async () => ({ status: "SCAN_QR_CODE" })),
  };
  h.waha.mockReturnValue(cliente as never);
  return cliente;
}

const requisicaoDeReconexao = (corpo: unknown = {}) =>
  new NextRequest(`http://localhost/api/v1/channel-sessions/${CANAL}/reconnect`, {
    method: "POST",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });

const ctx = (id = CANAL) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  process.env.WAHA_API_BASE_URL = "http://waha.local";
  process.env.WAHA_API_KEY = "chave-de-teste";

  const user: AuthUser = {
    id: USER,
    email: "a@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG, organization_name: "Org", role: "admin" }],
  };
  h.role.mockResolvedValue({
    ok: true,
    user,
    org: { orgId: ORG, name: "Org", role: "admin", org_status: "active" },
  });
  h.mfa.mockResolvedValue(false);
  h.support.mockResolvedValue(null);
  h.audit.mockResolvedValue(undefined);
});

describe("POST /channel-sessions/[id]/reconnect — número restrito", () => {
  it("⭐ sem confirmar_restrito: 409 numero_restrito e o transporte nem é acionado", async () => {
    const db = makeDb([canalRestrito()]);
    const waha = transporte();
    const { POST } = await import("@/app/api/v1/channel-sessions/[id]/reconnect/route");

    const res = await POST(requisicaoDeReconexao(), ctx());
    const corpo = await res.json();

    expect(res.status).toBe(409);
    expect(corpo.error.code).toBe("numero_restrito");
    expect(corpo.error.details).toEqual({ ate: null, codigo: "463" });
    expect(waha.stopSession).not.toHaveBeenCalled();
    expect(waha.startSession).not.toHaveBeenCalled();
    expect(waha.logoutSession).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(db.escritas).toEqual([]);
  });

  it("o prazo conhecido vai no corpo (e o código do capping é o 475)", async () => {
    makeDb([canalRestrito({ status_reason: "envio_restrito_475", metadata: { restricao_ate: PRAZO } })]);
    transporte();
    const { POST } = await import("@/app/api/v1/channel-sessions/[id]/reconnect/route");

    const corpo = await (await POST(requisicaoDeReconexao(), ctx())).json();

    expect(corpo.error.details).toEqual({ ate: PRAZO, codigo: "475" });
  });

  it("⭐ com confirmar_restrito: true reconecta, e a auditoria registra a escolha", async () => {
    const db = makeDb([canalRestrito()]);
    const waha = transporte();
    const { POST } = await import("@/app/api/v1/channel-sessions/[id]/reconnect/route");

    const res = await POST(requisicaoDeReconexao({ confirmar_restrito: true, force: true }), ctx());

    expect(res.status).toBe(200);
    expect(waha.stopSession).toHaveBeenCalledWith(NOME_SESSAO);
    expect(waha.logoutSession).toHaveBeenCalledWith(NOME_SESSAO);
    expect(waha.startSession).toHaveBeenCalledWith(NOME_SESSAO);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.reconnected",
        metadata: expect.objectContaining({ confirmou_restricao: true, force: true }),
      }),
    );
    expect(db.linhas[0]?.status_reason).toBeNull();
  });

  it("número sem restrição continua reconectando como antes", async () => {
    makeDb([canalRestrito({ status_reason: null })]);
    const waha = transporte();
    const { POST } = await import("@/app/api/v1/channel-sessions/[id]/reconnect/route");

    const res = await POST(requisicaoDeReconexao(), ctx());

    expect(res.status).toBe(200);
    expect(waha.startSession).toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.not.objectContaining({ confirmou_restricao: true }) }),
    );
  });
});

describe("GET /channel-sessions/[id]/qr — número restrito", () => {
  const requisicao = (query = "") =>
    new NextRequest(`http://localhost/api/v1/channel-sessions/${CANAL}/qr${query}`);

  it("⭐ sem confirmar_restrito: 409 e o QR não é pedido ao WAHA", async () => {
    makeDb([canalRestrito()]);
    const buscar = vi.fn(async (_url: string) => new Response("nao-devia"));
    vi.stubGlobal("fetch", buscar);
    const { GET } = await import("@/app/api/v1/channel-sessions/[id]/qr/route");

    const res = await GET(requisicao(), ctx());
    const corpo = await res.json();

    expect(res.status).toBe(409);
    expect(res.headers.get("x-channel-state")).toBe("numero_restrito");
    expect(corpo.error.code).toBe("numero_restrito");
    expect(corpo.error.details).toEqual({ ate: null, codigo: "463" });
    expect(buscar).not.toHaveBeenCalled();
  });

  it("com ?confirmar_restrito=true o QR é buscado no transporte", async () => {
    makeDb([canalRestrito()]);
    const buscar = vi.fn(
      async (_url: string) =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    );
    vi.stubGlobal("fetch", buscar);
    const { GET } = await import("@/app/api/v1/channel-sessions/[id]/qr/route");

    const res = await GET(requisicao("?confirmar_restrito=true"), ctx());

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(buscar).toHaveBeenCalledWith(
      expect.stringContaining("/auth/qr"),
      expect.anything(),
    );
  });
});

describe("número restrito DESVINCULADO (sessão fora de WORKING, motivo velho)", () => {
  // Ninguém limpa `envio_restrito_*` quando a sessão sai de WORKING. O número
  // que caiu precisa parear de novo — e as três portas não podem travá-lo.
  for (const status of ["SCAN_QR_CODE", "FAILED"]) {
    it(`⭐ ${status}: o QR é pedido ao WAHA, sem 409`, async () => {
      makeDb([canalRestrito({ status })]);
      const buscar = vi.fn(
        async (_url: string) =>
          new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
      );
      vi.stubGlobal("fetch", buscar);
      const { GET } = await import("@/app/api/v1/channel-sessions/[id]/qr/route");

      const res = await GET(
        new NextRequest(`http://localhost/api/v1/channel-sessions/${CANAL}/qr`),
        ctx(),
      );

      expect(res.status).toBe(200);
      expect(buscar).toHaveBeenCalledWith(expect.stringContaining("/auth/qr"), expect.anything());
    });

    it(`⭐ ${status}: o código de pareamento é pedido ao WAHA, sem 409`, async () => {
      // Canal próprio por status: o balde de rate limit é por canal.
      const id = status === "FAILED" ? "66666666-6666-4666-8666-666666666666" : "77777777-7777-4777-8777-777777777777";
      makeDb([canalRestrito({ id, status })]);
      transporte();
      const buscar = vi.fn(
        async (_url: string) =>
          new Response(JSON.stringify({ code: "ABCD1234" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
      vi.stubGlobal("fetch", buscar);
      const { POST } = await import("@/app/api/v1/channel-sessions/[id]/pairing-code/route");

      const res = await POST(
        new Request(`http://localhost/api/v1/channel-sessions/${id}/pairing-code`, {
          method: "POST",
          body: JSON.stringify({ phone_number: "+55 31 99999-8888" }),
          headers: { "content-type": "application/json" },
        }),
        ctx(id),
      );

      expect(res.status).toBe(200);
      expect(buscar).toHaveBeenCalledWith(
        expect.stringContaining("/auth/request-code"),
        expect.anything(),
      );
    });

    it(`⭐ ${status}: reconectar segue sem pedir confirmação`, async () => {
      makeDb([canalRestrito({ status })]);
      const waha = transporte();
      const { POST } = await import("@/app/api/v1/channel-sessions/[id]/reconnect/route");

      const res = await POST(requisicaoDeReconexao(), ctx());

      expect(res.status).toBe(200);
      expect(waha.startSession).toHaveBeenCalledWith(NOME_SESSAO);
    });
  }
});

describe("POST /channel-sessions/[id]/pairing-code — número restrito", () => {
  const requisicao = (corpo: unknown) =>
    new Request(`http://localhost/api/v1/channel-sessions/${CANAL}/pairing-code`, {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json" },
    });

  it("⭐ sem confirmar_restrito: 409 e nenhum código é pedido ao WAHA", async () => {
    makeDb([canalRestrito()]);
    const waha = transporte();
    const buscar = vi.fn(async (_url: string) => new Response("nao-devia"));
    vi.stubGlobal("fetch", buscar);
    const { POST } = await import("@/app/api/v1/channel-sessions/[id]/pairing-code/route");

    const res = await POST(requisicao({ phone_number: "+55 31 99999-8888" }), ctx());
    const corpo = await res.json();

    expect(res.status).toBe(409);
    expect(corpo.error.code).toBe("numero_restrito");
    expect(corpo.error.details).toEqual({ ate: null, codigo: "463" });
    expect(waha.getVerifiedSession).not.toHaveBeenCalled();
    expect(buscar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("com confirmar_restrito: true o código é pedido (caminho de sempre)", async () => {
    makeDb([canalRestrito()]);
    const waha = transporte();
    const buscar = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify({ code: "ABCD1234" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", buscar);
    const { POST } = await import("@/app/api/v1/channel-sessions/[id]/pairing-code/route");

    const res = await POST(
      requisicao({ phone_number: "+55 31 99999-8888", confirmar_restrito: true }),
      ctx(),
    );

    expect(res.status).toBe(200);
    expect((await res.json()).data.code).toBe("ABCD-1234");
    expect(waha.getVerifiedSession).toHaveBeenCalledWith(NOME_SESSAO);
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(buscar).toHaveBeenCalledWith(
      expect.stringContaining("/auth/request-code"),
      expect.anything(),
    );
  });

  it("número sem restrição não muda: o código sai sem confirmação nenhuma", async () => {
    makeDb([canalRestrito({ id: CANAL2, status_reason: null })]);
    transporte();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "WXYZ9876" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const { POST } = await import("@/app/api/v1/channel-sessions/[id]/pairing-code/route");

    const res = await POST(requisicao({ phone_number: "+55 31 99999-8888" }), ctx(CANAL2));

    expect(res.status).toBe(200);
    expect((await res.json()).data.code).toBe("WXYZ-9876");
  });
});
