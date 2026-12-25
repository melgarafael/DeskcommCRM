import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "./route";
import { DELETE, PUT } from "./[id]/route";

const m = vi.hoisted(() => ({ from: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "empresa" }, user: { id: "gestor" } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({
  assistenteHabilitado: async () => true,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: m.from }) }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));

it.each([true, false])(
  "só confirma e audita a gravação que encontrou a versão esperada (%s)",
  async (encontrou) => {
    const id = "cccccccc-1111-4000-8000-000000000001";
    const versao = "2026-11-01T10:00:00.000001+00:00";
    const q = {
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: async () => ({ data: encontrou ? { id } : null, error: null }),
    };
    m.from.mockReturnValue(q);
    m.audit.mockClear();
    const req = new NextRequest("http://localhost/api/v1/assistente-gerencial/espacos/" + id, {
      method: "PUT",
      headers: { "X-Editor-Org": "empresa", "X-Editor-User": "gestor" },
      body: JSON.stringify({
        name: "Teste",
        graph: { nodes: [], edges: [] },
        viewport: { x: 0, y: 0, zoom: 1 },
        connection_style: "angular",
        versao_esperada: versao,
      }),
    });
    const resposta = await PUT(req, { params: Promise.resolve({ id }) });
    expect(q.eq.mock.calls).toEqual([
      ["organization_id", "empresa"],
      ["id", id],
      ["updated_at", versao],
    ]);
    expect(resposta.status).toBe(encontrou ? 200 : 409);
    expect(m.audit).toHaveBeenCalledTimes(encontrou ? 1 : 0);
  },
);

const headers = { "X-Editor-Org": "empresa", "X-Editor-User": "gestor" };
const url = "http://localhost/api/v1/assistente-gerencial/espacos";
const espaco = {
  name: "Minha ideia",
  graph: {
    nodes: [{ id: "um", position: { x: 413, y: -57 }, data: { label: "Início" } }],
    edges: [],
  },
  viewport: { x: 10, y: 20, zoom: 1.5 },
  connection_style: "suave",
};

it("só cria na empresa da sessão e mantém posição e zoom sem campos de execução", async () => {
  vi.clearAllMocks();
  const gravar = (dados: unknown, org = "empresa") =>
    POST(
      new NextRequest(url, {
        method: "POST",
        headers: { ...headers, "X-Editor-Org": org },
        body: JSON.stringify(dados),
      }),
    );
  expect((await gravar(espaco, "outra")).status).toBe(409);
  expect((await gravar({ ...espaco, organization_id: "outra" })).status).toBe(422);
  expect((await gravar({ ...espaco, graph: { ...espaco.graph, publicar: true } })).status).toBe(
    422,
  );
  expect(m.from).not.toHaveBeenCalled();
  const q = {
    insert: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    single: async () => ({ data: { id: "mapa" }, error: null }),
  };
  m.from.mockReturnValue(q);
  expect((await gravar(espaco)).status).toBe(201);
  expect(q.insert).toHaveBeenCalledWith({
    ...espaco,
    organization_id: "empresa",
    created_by: "gestor",
  });
  expect(m.audit).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "studio.space_created",
      organizationId: "empresa",
      resourceId: "mapa",
    }),
  );
});

it.each([true, false])(
  "excluir compara a versão e só audita uma remoção real (%s)",
  async (encontrou) => {
    vi.clearAllMocks();
    const id = "cccccccc-1111-4000-8000-000000000001",
      versao = "2026-12-25T10:15:00Z";
    const q = {
      delete: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: async () => ({ data: encontrou ? { id } : null, error: null }),
    };
    m.from.mockReturnValue(q);
    const remover = (v: string) =>
      DELETE(
        new NextRequest(url + "/" + id, {
          method: "DELETE",
          headers: { ...headers, "X-Draft-Version": v },
        }),
        { params: Promise.resolve({ id }) },
      );
    expect((await remover("")).status).toBe(422);
    expect(q.delete).not.toHaveBeenCalled();
    expect((await remover(versao)).status).toBe(encontrou ? 200 : 409);
    expect(q.eq.mock.calls).toEqual([
      ["updated_at", versao],
      ["organization_id", "empresa"],
      ["id", id],
    ]);
    expect(m.audit).toHaveBeenCalledTimes(encontrou ? 1 : 0);
  },
);
