/** Aplicar uma melhoria do agente: a conexão direta com o banco só é pedida com o módulo Trabalhadores instalado. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ instalado: false, aplicar: vi.fn(), pool: vi.fn(), conferir: vi.fn() }));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => m.instalado }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: m.pool }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: async () => ({ ok: true, organizationId: "org", actor: { type: "user", id: "pessoa" } }),
  tetoDeEscritaDoToken: async () => null,
}));
vi.mock("@/lib/ai/apply-proposal", async (original) => ({
  ...(await original<object>()),
  applyProposal: m.aplicar,
}));

vi.mock("@/lib/trabalhadores/ensaio/protegidas", () => ({ exigirQueNadaSegureAMelhoria: m.conferir }));

import { RecusaDeProposta } from "@/lib/trabalhadores/propostas/comum";
import { POST } from "@/app/api/v1/ai/agents/[id]/proposals/[pid]/apply/route";

const id = "a1000000-0000-4000-8000-000000000001";
const aplicar = () =>
  POST(new NextRequest("http://crm.exemplo.com/x", { method: "POST" }), { params: Promise.resolve({ id, pid: id }) });
const conexao = (query = vi.fn(async () => ({ rows: [] }))) => ({ connect: async () => ({ query, release: () => undefined }) });

beforeEach(() => {
  vi.clearAllMocks();
  m.instalado = true;
  m.aplicar.mockResolvedValue({ ok: true, versionId: "v", versionNumber: 2 });
});

describe("aplicar melhoria do agente", () => {
  it("sem o módulo, aplica sem pedir conexão direta", async () => {
    m.instalado = false;
    m.pool.mockImplementation(() => { throw new Error("SUPABASE_DB_URL ausente"); });
    expect((await aplicar()).status).toBe(200);
    expect(m.pool).not.toHaveBeenCalled();
    expect(m.conferir).not.toHaveBeenCalled();
  });

  it("com o módulo, a leitura e a gravação ficam dentro da trava", async () => {
    const query = vi.fn(async (..._: unknown[]) => ({ rows: [] }));
    m.pool.mockReturnValue(conexao(query as never));
    m.aplicar.mockImplementation(async () => {
      expect(String(query.mock.calls.at(-1)?.[0])).toContain("pg_advisory_xact_lock");
      return { ok: true, versionId: "v", versionNumber: 2 };
    });
    expect((await aplicar()).status).toBe(200);
  });

  it.each([
    ["variável ausente", () => { throw new Error("SUPABASE_DB_URL ausente"); }],
    ["banco fora do ar", () => ({ connect: async () => { throw new Error("ECONNREFUSED"); } })],
  ])("com o módulo e %s: 503 no formato da API, e nada aplicado", async (_, pool) => {
    m.pool.mockImplementation(pool);
    const r = await aplicar();
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "unavailable" } });
    expect(m.aplicar).not.toHaveBeenCalled();
  });

  it("com o módulo, a pergunta protegida que segura o agente recusa com o código e o teste, e nada é aplicado", async () => {
    m.pool.mockReturnValue(conexao());
    m.conferir.mockRejectedValueOnce(new RecusaDeProposta("ensaio_piorou_caso_protegido", { ensaio_id: "teste" }, "Frase da melhoria."));
    const r = await aplicar();
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({
      error: { code: "trabalhadores_ensaio_piorou_caso_protegido", message: "Frase da melhoria.", details: { ensaio_id: "teste" } },
    });
    expect(m.conferir).toHaveBeenCalledWith(expect.anything(), "org", id, id);
    expect(m.aplicar).not.toHaveBeenCalled();
  });

  it("erro depois de começar não vira \"nada foi aplicado\"", async () => {
    m.pool.mockReturnValue(conexao());
    m.aplicar.mockRejectedValue(new Error("caiu no meio"));
    await expect(aplicar()).rejects.toThrow("caiu no meio");
  });
});
