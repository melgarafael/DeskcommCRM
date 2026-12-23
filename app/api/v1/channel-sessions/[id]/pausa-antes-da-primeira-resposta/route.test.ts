/**
 * Rota da opção POR CONEXÃO de não pausar a IA antes da primeira resposta do
 * contato (#6779): GET lê o estado, PATCH `{ ligado: boolean }` grava pela RPC
 * atômica (só a chave nova no metadata) e audita com ação própria.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  audit: vi.fn(async () => undefined),
  requireSupportWrite: vi.fn<() => Promise<Response | null>>(async () => null),
  requireRole: vi.fn(),
  createAdminClient: vi.fn(),
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.requireSupportWrite }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.requireRole }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.createAdminClient }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: deps.resolveAuthDual,
  tetoDeEscritaDoToken: deps.tetoDeEscritaDoToken,
}));

import { GET, PATCH } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const USUARIO = "33333333-3333-4333-8333-333333333333";

const ctx = (id = CANAL) => ({ params: Promise.resolve({ id }) });

function req(corpo?: unknown) {
  return new NextRequest(
    `http://localhost/api/v1/channel-sessions/${CANAL}/pausa-antes-da-primeira-resposta`,
    corpo === undefined
      ? { method: "GET" }
      : {
          method: "PATCH",
          body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
        },
  );
}

interface Estado {
  metadata: Record<string, unknown> | null;
  erroLeitura: unknown;
  rpcRetorno: { data: unknown; error: { message: string } | null };
  rpcChamadas: Array<{ nome: string; args: Record<string, unknown> }>;
  filtros: Array<[string, unknown]>;
}

let estado: Estado;

function bancoFalso() {
  const sessao = {
    select: (colunas: string) => {
      estado.filtros.push(["select", colunas]);
      return sessao;
    },
    eq: (col: string, val: unknown) => {
      estado.filtros.push([col, val]);
      return sessao;
    },
    is: (col: string, val: unknown) => {
      estado.filtros.push([col, val]);
      return sessao;
    },
    maybeSingle: async () =>
      estado.erroLeitura
        ? { data: null, error: estado.erroLeitura }
        : { data: estado.metadata === null ? null : { metadata: estado.metadata }, error: null },
  };
  return {
    from: (tabela: string) => {
      expect(tabela).toBe("channel_sessions");
      return sessao;
    },
    rpc: vi.fn(async (nome: string, args: Record<string, unknown>) => {
      estado.rpcChamadas.push({ nome, args });
      return estado.rpcRetorno;
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  estado = {
    metadata: {},
    erroLeitura: null,
    rpcRetorno: { data: 1, error: null },
    rpcChamadas: [],
    filtros: [],
  };
  deps.requireSupportWrite.mockResolvedValue(null);
  deps.requireRole.mockResolvedValue({
    ok: true,
    user: { id: USUARIO, full_name: "Ana Silva", email: "ana@exemplo.com", idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  });
  deps.createAdminClient.mockImplementation(() => bancoFalso());
  deps.resolveAuthDual.mockResolvedValue({
    ok: true,
    via: "token",
    organizationId: ORG,
    supabase: bancoFalso(),
    actor: { type: "api_token", id: USUARIO },
  });
});

describe("GET …/pausa-antes-da-primeira-resposta", () => {
  it("lê o estado pela sessão de admin, dentro da organização e sem arquivados", async () => {
    estado.metadata = { nao_pausar_antes_da_primeira_resposta: true, disabled: true };
    const r = await GET(req(), ctx());

    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ data: { ligado: true } });
    expect(deps.requireRole).toHaveBeenCalledWith(
      "admin",
      expect.objectContaining({ resource: "channel_sessions", allowPlatformAdmin: "leitura" }),
    );
    expect(estado.filtros).toContainEqual(["organization_id", ORG]);
    expect(estado.filtros).toContainEqual(["id", CANAL]);
    expect(estado.filtros).toContainEqual(["archived_at", null]);
  });

  it("desligada quando a chave está ausente, nula ou não é booleano `true`", async () => {
    for (const metadata of [
      {},
      { nao_pausar_antes_da_primeira_resposta: false },
      { nao_pausar_antes_da_primeira_resposta: "true" },
      { nao_pausar_antes_da_primeira_resposta: 1 },
      { nao_pausar_antes_da_primeira_resposta: null },
    ]) {
      estado.metadata = metadata;
      const r = await GET(req(), ctx());
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ data: { ligado: false } });
    }
  });

  it("token dsk_… (via resolveAuthDual) lê com escopo mcp:read e papel admin", async () => {
    estado.metadata = { nao_pausar_antes_da_primeira_resposta: true };
    const comBearer = new NextRequest(
      `http://localhost/api/v1/channel-sessions/${CANAL}/pausa-antes-da-primeira-resposta`,
      { headers: { authorization: "Bearer dsk_teste" } },
    );
    const r = await GET(comBearer, ctx());

    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ data: { ligado: true } });
    expect(deps.resolveAuthDual).toHaveBeenCalledWith(
      comBearer,
      expect.objectContaining({ resource: "channel_sessions", role: "admin", scope: "mcp:read" }),
    );
    expect(deps.tetoDeEscritaDoToken).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true }),
      "channel_sessions",
      expect.any(String),
    );
    expect(deps.requireRole).not.toHaveBeenCalled();
  });

  it("recusa do token devolve a resposta da autenticação sem ler o banco", async () => {
    const negado = new Response(JSON.stringify({ error: { code: "forbidden" } }), {
      status: 403,
    });
    deps.resolveAuthDual.mockResolvedValue({ ok: false, response: negado });
    const comBearer = new NextRequest(
      `http://localhost/api/v1/channel-sessions/${CANAL}/pausa-antes-da-primeira-resposta`,
      { headers: { authorization: "Bearer dsk_teste" } },
    );
    const r = await GET(comBearer, ctx());
    expect(r.status).toBe(403);
    expect(deps.createAdminClient).not.toHaveBeenCalled();
  });

  it("id que não é uuid → 422 sem consultar o banco", async () => {
    const r = await GET(req(), ctx("nao-uuid"));
    expect(r.status).toBe(422);
    expect(estado.filtros).toEqual([]);
  });

  it("canal inexistente/arquivado/fora da organização → 404", async () => {
    estado.metadata = null;
    const r = await GET(req(), ctx());
    expect(r.status).toBe(404);
  });

  it("erro de leitura → 500", async () => {
    estado.erroLeitura = { message: "falhou" };
    const r = await GET(req(), ctx());
    expect(r.status).toBe(500);
  });
});

describe("PATCH …/pausa-antes-da-primeira-resposta", () => {
  it("liga: chama a RPC atômica com a org da sessão e audita a ação própria", async () => {
    const r = await PATCH(req({ ligado: true }), ctx());

    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ data: { ligado: true } });
    expect(estado.rpcChamadas).toEqual([
      {
        nome: "fn_definir_pausa_antes_da_primeira_resposta",
        args: { p_org: ORG, p_canal: CANAL, p_ligado: true },
      },
    ]);
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.pausa_antes_da_primeira_resposta_ligada",
        actorUserId: USUARIO,
        organizationId: ORG,
        resourceType: "channel_session",
        resourceId: CANAL,
        metadata: { ligado: true },
      }),
    );
  });

  it("desliga: audita a ação própria de desligar", async () => {
    const r = await PATCH(req({ ligado: false }), ctx());

    expect(r.status).toBe(200);
    expect(estado.rpcChamadas[0]!.args).toEqual({ p_org: ORG, p_canal: CANAL, p_ligado: false });
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.pausa_antes_da_primeira_resposta_desligada",
        metadata: { ligado: false },
      }),
    );
  });

  it("RPC devolve 0 (canal de outra organização, inexistente ou arquivado) → 404 sem audit", async () => {
    estado.rpcRetorno = { data: 0, error: null };
    const r = await PATCH(req({ ligado: true }), ctx());
    expect(r.status).toBe(404);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("RPC com erro → 500 sem audit", async () => {
    estado.rpcRetorno = { data: null, error: { message: "sem função" } };
    const r = await PATCH(req({ ligado: true }), ctx());
    expect(r.status).toBe(500);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["string 'true' não liga", JSON.stringify({ ligado: "true" })],
    ["1 não liga", JSON.stringify({ ligado: 1 })],
    ["corpo vazio", JSON.stringify({})],
    ["null", "null"],
    ["campo extra", JSON.stringify({ ligado: true, extra: 1 })],
  ])("%s → 422 sem chamar a RPC", async (_caso, corpo) => {
    const r = await PATCH(req(corpo), ctx());
    expect(r.status).toBe(422);
    expect(estado.rpcChamadas).toEqual([]);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("id que não é uuid → 422 sem chamar a RPC", async () => {
    const r = await PATCH(req({ ligado: true }), ctx("nao-uuid"));
    expect(r.status).toBe(422);
    expect(estado.rpcChamadas).toEqual([]);
  });

  it("suporte em escrita restrita é recusado antes de tocar no banco", async () => {
    deps.requireSupportWrite.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "support_readonly" } }), { status: 403 }),
    );
    const r = await PATCH(req({ ligado: true }), ctx());
    expect(r.status).toBe(403);
    expect(estado.rpcChamadas).toEqual([]);
    expect(deps.requireRole).not.toHaveBeenCalled();
  });

  it("sem papel admin, devolve a recusa do requireRole", async () => {
    deps.requireRole.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), {
        status: 403,
      }),
    });
    const r = await PATCH(req({ ligado: true }), ctx());
    expect(r.status).toBe(403);
    expect(estado.rpcChamadas).toEqual([]);
  });
});
