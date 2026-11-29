import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  audit: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  remove: vi.fn(),
  assistenteHabilitado: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.support }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/assistente-gerencial/studio/modulo", () => ({
  assistenteHabilitado: mocks.assistenteHabilitado,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
import { GET, PUT, DELETE } from "./[surface]/[id]/route";

const id = "cccccccc-1111-4000-8000-000000000001";
const org = "cccccccc-1111-4000-8000-000000000002";
const context = () => ({ params: Promise.resolve({ surface: "studio", id }) });
const req = () =>
  new NextRequest("http://localhost/api/v1/assistente-gerencial/historico/studio/" + id, {
    method: "PUT",
    body: JSON.stringify({ messages: [{ role: "user", content: "Olá" }] }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.role.mockResolvedValue({ ok: true, org: { orgId: org }, user: { id } });
  mocks.support.mockResolvedValue(null);
  mocks.assistenteHabilitado.mockResolvedValue(true);
  mocks.rpc.mockResolvedValue({ data: "2030-01-01T00:00:00Z", error: null });
  mocks.from.mockImplementation((table: string) => {
    const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), delete: mocks.remove };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.maybeSingle.mockResolvedValue({
      data:
        table === "studio_spaces"
          ? { id }
          : {
              messages: [{ role: "user", content: "Vencida" }],
              expires_at: "2000-01-01T00:00:00Z",
            },
      error: null,
    });
    return query;
  });
});

describe("histórico autenticado dos canvases", () => {
  it("aceita clientes antigos e limita o texto gravado sem renovar o prazo", async () => {
    const messages = Array.from({ length: 48 }, (_, i) => ({ role: "assistant", content: i + "-".repeat(3000) }));
    const r = new NextRequest("http://localhost/api/v1/assistente-gerencial/historico/studio/" + id, {
      method: "PUT", body: JSON.stringify({ messages }),
    });
    expect((await PUT(r, context())).status).toBe(200);
    const salvas = mocks.rpc.mock.calls[0]![1].p_messages;
    expect(salvas).toHaveLength(12);
    expect(salvas[0].content).toHaveLength(2000);
    expect(salvas[0].content.startsWith("36")).toBe(true);
  });
  it("GET oculta o vencido sem realizar escrita ou auditoria de mutação", async () => {
    const response = await GET(req(), context());
    expect(response.status).toBe(200);
    expect((await response.json()).data.messages).toEqual([]);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("não expõe histórico de Studio quando o módulo não está instalado", async () => {
    mocks.assistenteHabilitado.mockResolvedValue(false);
    expect((await GET(req(), context())).status).toBe(404);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("PUT usa a organização da sessão, a operação atômica e a auditoria", async () => {
    expect((await PUT(req(), context())).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("fn_salvar_historico_canvas", {
      p_organization_id: org,
      p_surface: "studio",
      p_resource_id: id,
      p_messages: [{ role: "user", content: "Olá" }],
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "assistant.history_saved", organizationId: org }),
    );
  });
  it("suporte somente leitura não chega ao banco na escrita", async () => {
    mocks.support.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await PUT(req(), context())).status).toBe(403);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("recurso de outra empresa é recusado antes da operação", async () => {
    mocks.from.mockReturnValue({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      maybeSingle: async () => ({ data: null, error: null }),
    });
    expect((await PUT(req(), context())).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

it("DELETE também recusa suporte somente leitura antes de resolver o banco", async () => {
  mocks.support.mockResolvedValue(new Response(null, { status: 403 }));
  expect((await DELETE(req(), context())).status).toBe(403);
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
});
