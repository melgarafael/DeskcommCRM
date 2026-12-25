import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const org = "22222222-2222-4222-8222-222222222222";
const user = "33333333-3333-4333-8333-333333333333";
const m = vi.hoisted(() => ({
  habilitado: vi.fn(),
  negado: vi.fn(),
  ia: vi.fn(),
  limite: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: org }, user: { id: user, idioma: "pt-BR" } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.negado }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: m.habilitado }));
vi.mock("@/lib/assistente-gerencial/limite", () => ({ limiteDeMensagens: m.limite }));
vi.mock("@/lib/assistente-gerencial/modelo", () => ({ responderComIaDaEmpresa: m.ia }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: m.from, rpc: m.rpc }),
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({ tool: (t: unknown) => t }));
function pedir(extra = {}) {
  return POST(
    new NextRequest("http://localhost/api/v1/assistente-gerencial/mapa", {
      method: "POST",
      body: JSON.stringify({
        organizacao_da_aba: org,
        usuario_da_aba: user,
        espaco_id: null,
        mapa: { nodes: [], edges: [] },
        mensagens: [{ role: "user", content: "Crie duas ideias conectadas" }],
        ...extra,
      }),
    }),
  );
}
const chamada = {
  toolName: "editar_mapa",
  input: {
    operacoes: [
      { tipo: "criar", ref: "novo_a", label: "Início" },
      { tipo: "criar", ref: "novo_b", pai: "novo_a", label: "Fim" },
    ],
  },
};
beforeEach(() => {
  vi.resetAllMocks();
  m.habilitado.mockResolvedValue(true);
  m.limite.mockResolvedValue({ allowed: true });
  m.ia.mockResolvedValue({ result: { toolCalls: [chamada] } });
});
it("propõe duas ideias conectadas sem salvar nem executar", async () => {
  const res = await pedir();
  expect(res.status).toBe(200);
  const { data } = await res.json();
  expect(data.edicao.rascunho.nodes).toHaveLength(2);
  expect(data.edicao.rascunho.edges).toHaveLength(1);
  expect(m.from).not.toHaveBeenCalled();
  expect(m.rpc).not.toHaveBeenCalled();
  expect(m.ia).toHaveBeenCalledWith(
    expect.objectContaining({ organizationId: org, conversa: "conversa" }),
  );
  expect(Object.keys(m.ia.mock.calls[0]![0].tools)).toEqual(["editar_mapa"]);
});
it("bloqueia suporte de leitura, módulo desligado, excesso, troca de conta e modelo arbitrário", async () => {
  m.negado.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await pedir()).status).toBe(403);
  m.habilitado.mockResolvedValueOnce(false);
  expect((await pedir()).status).toBe(404);
  m.limite.mockResolvedValueOnce({ allowed: false });
  expect((await pedir()).status).toBe(429);
  expect((await pedir({ usuario_da_aba: org })).status).toBe(409);
  expect((await pedir({ modelo: "externo" })).status).toBe(422);
  expect(m.ia).not.toHaveBeenCalled();
});
it("nega um mapa ausente na organização antes do modelo e grava só o par da pessoa em mapa salvo", async () => {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi
      .fn()
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: { id: user } }),
  };
  m.from.mockReturnValue(q);
  expect((await pedir({ espaco_id: user })).status).toBe(404);
  expect(q.eq).toHaveBeenCalledWith("organization_id", org);
  expect(m.ia).not.toHaveBeenCalled();
  m.ia.mockResolvedValueOnce({ result: { text: "Veja o mapa" } });
  m.rpc.mockResolvedValueOnce({ data: "2026-12-25T12:00:00Z" });
  const { data } = await (await pedir({ espaco_id: user })).json();
  expect(data.edicao).toBeNull();
  expect(m.rpc).toHaveBeenCalledWith(
    "fn_anexar_conversa_editor",
    expect.objectContaining({
      p_org: org,
      p_user: user,
      p_surface: "studio",
      p_id: user,
      p_resposta: "Veja o mapa",
    }),
  );
});
it("recusa duplicidade e um lote parcialmente inválido", async () => {
  m.ia.mockResolvedValueOnce({ result: { toolCalls: [chamada, chamada] } });
  expect((await pedir()).status).toBe(422);
  m.ia.mockResolvedValueOnce({
    result: {
      toolCalls: [
        {
          ...chamada,
          input: {
            operacoes: [...chamada.input.operacoes, { tipo: "excluir", id: "inexistente" }],
          },
        },
      ],
    },
  });
  expect((await pedir()).status).toBe(422);
  expect(m.rpc).not.toHaveBeenCalled();
});
