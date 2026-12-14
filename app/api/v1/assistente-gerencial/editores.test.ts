// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { limiteDeMensagens } from "@/lib/assistente-gerencial/limite";
import { responderComIaDaEmpresa } from "@/lib/assistente-gerencial/modelo";
import { POST as conversa } from "./conversa/route";
import { POST as fluxo } from "./fluxo/route";
import { POST as automacao } from "./automacao/route";
import { GET as historico } from "./historico/[surface]/[id]/route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/limite", () => ({ limiteDeMensagens: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
const org = "22222222-2222-4222-8222-222222222222";
const usuario = "33333333-3333-4333-8333-333333333333";
const id = "44444444-4444-4444-8444-444444444444";
const comum = {
  organizacao_da_aba: org,
  usuario_da_aba: usuario,
  mensagens: [{ role: "user", content: "O que acontece aqui?" }],
};
const cenarios = [
  { post: conversa, recurso: "metrics", dados: { caminho: "/app/inbox", conversa_id: id } },
  {
    post: fluxo,
    recurso: "followup_flows",
    dados: { flow_id: id, grafo: { nodes: [], edges: [] } },
  },
  {
    post: automacao,
    recurso: "automation_rules",
    dados: { regra_id: null, nome: "Regra", desenho: { caixas: [], ligacoes: [] } },
  },
];

function pedido(dados: unknown) {
  return new NextRequest("http://localhost/api/v1/assistente-gerencial", {
    method: "POST",
    body: JSON.stringify(dados),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: usuario, idioma: "pt-BR" },
    org: { orgId: org, role: "manager" },
  } as never);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
  vi.mocked(limiteDeMensagens).mockResolvedValue({ allowed: true } as never);
});

describe.each(cenarios)("$recurso", ({ post, recurso, dados }) => {
  it("exige o recurso no servidor mesmo para uma chamada direta", async () => {
    vi.mocked(requireRole).mockResolvedValueOnce({
      ok: false,
      response: fail("forbidden", "Sem acesso.", 403),
    });
    expect((await post(pedido({ ...dados, ...comum }))).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(
      "manager",
      expect.objectContaining({ resource: recurso }),
    );
    expect(responderComIaDaEmpresa).not.toHaveBeenCalled();
  });

  it("recusa suporte somente leitura, módulo desligado e excesso de chamadas antes do modelo", async () => {
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(
      fail("forbidden", "Somente leitura.", 403),
    );
    expect((await post(pedido({ ...dados, ...comum }))).status).toBe(403);
    vi.mocked(assistenteHabilitado).mockResolvedValueOnce(false);
    expect((await post(pedido({ ...dados, ...comum }))).status).toBe(404);
    vi.mocked(limiteDeMensagens).mockResolvedValueOnce({ allowed: false } as never);
    expect((await post(pedido({ ...dados, ...comum }))).status).toBe(429);
    expect(responderComIaDaEmpresa).not.toHaveBeenCalled();
  });

  it("recusa aba antiga de outra empresa ou pessoa e escolha local de modelo", async () => {
    for (const campo of ["organizacao_da_aba", "usuario_da_aba"]) {
      expect((await post(pedido({ ...dados, ...comum, [campo]: id }))).status).toBe(409);
    }
    expect((await post(pedido({ ...dados, ...comum, escolha: { model: "externo" } }))).status).toBe(
      422,
    );
    expect(responderComIaDaEmpresa).not.toHaveBeenCalled();
  });
});

it("uma aba antiga também não recupera a conversa depois da troca de usuário", async () => {
  const ctx = { params: Promise.resolve({ surface: "followup", id }) };
  const request = new Request("http://localhost", {
    headers: { "X-Editor-Org": org, "X-Editor-User": id },
  });
  expect((await historico(request, ctx)).status).toBe(409);
});
