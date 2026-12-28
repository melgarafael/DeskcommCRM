import { beforeEach, expect, it, vi } from "vitest";
import { PACOTE_PADRAO } from "@/lib/onboarding/pacotes-de-funil";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  modelo: vi.fn(),
  habilitado: vi.fn(),
  limite: vi.fn(),
  suporte: vi.fn(),
  papel: vi.fn(),
  estado: vi.fn(),
}));
vi.mock("@/app/actions/onboarding/_shared", () => ({ loadOnboardingState: mocks.estado }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.papel }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({
  assistenteHabilitado: mocks.habilitado,
}));
vi.mock("@/lib/assistente-gerencial/limite", () => ({ limiteDeMensagens: mocks.limite }));
vi.mock("@/lib/assistente-gerencial/modelo", () => ({ responderComIaDaEmpresa: mocks.modelo }));
const org = "cccccccc-1111-4000-8000-000000000001",
  usuario = "cccccccc-1111-4000-8000-000000000002";
const quadro = PACOTE_PADRAO.proposta;
const mensagens = [{ role: "user", content: "Organize as etapas de encomenda da oficina." }];
function pedir(extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/v1/assistente-gerencial/funil", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        organizacao_da_aba: org,
        usuario_da_aba: usuario,
        quadro,
        mensagens,
        ...extra,
      }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.estado.mockResolvedValue({ onboardedAt: null });
  mocks.habilitado.mockResolvedValue(true);
  mocks.papel.mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario, idioma: "pt-BR" },
  });
  mocks.limite.mockResolvedValue({ allowed: true });
});
it.each([{ organizacao_da_aba: usuario }, { usuario_da_aba: org }])(
  "recusa aba com outra identidade %j",
  async (extra) => {
    expect((await pedir(extra)).status).toBe(409);
    expect(mocks.modelo).not.toHaveBeenCalled();
  },
);
it("não aceita escolha de provedor no navegador", async () => {
  expect((await pedir({ escolha: { model: "teste" } })).status).toBe(422);
  expect(mocks.modelo).not.toHaveBeenCalled();
});
it("bloqueia suporte somente leitura, papel insuficiente, módulo desligado e limite compartilhado", async () => {
  mocks.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await pedir()).status).toBe(403);
  mocks.papel.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
  expect((await pedir()).status).toBe(403);
  mocks.habilitado.mockResolvedValueOnce(false);
  expect((await pedir()).status).toBe(404);
  mocks.limite.mockResolvedValueOnce({ allowed: false });
  expect((await pedir()).status).toBe(429);
  expect(mocks.limite).toHaveBeenCalledWith(org, usuario, "conversa");
  expect(mocks.modelo).not.toHaveBeenCalled();
});
it.each([{ pergunta: "Quando a encomenda fica pronta?" }, { quadro }])(
  "propõe ou pergunta sem ferramentas de gravação",
  async (retorno) => {
    mocks.modelo.mockResolvedValue({ result: { text: JSON.stringify(retorno) } });
    const res = await pedir();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(retorno);
    const params = mocks.modelo.mock.calls[0]![0];
    expect(params).toMatchObject({
      organizationId: org,
      conversa: "conversa",
      messages: [{ role: "user", content: JSON.stringify({ quadro_atual: quadro }) }, ...mensagens],
    });
    expect(params).not.toHaveProperty("tools");
    expect(params).not.toHaveProperty("escolha");
  },
);
it("recusa instruções de gravação no retorno da IA", async () => {
  mocks.modelo.mockResolvedValue({ result: { text: JSON.stringify({ quadro, aplicar: true }) } });
  expect((await pedir()).status).toBe(422);
});

it("reserva a proposta ao administrador da sessão em implantação", async () => {
  mocks.estado.mockResolvedValueOnce({ onboardedAt: "2026-01-01" });
  expect((await pedir()).status).toBe(409);
  expect(mocks.papel).toHaveBeenCalledWith(
    "admin",
    expect.objectContaining({ allowPlatformAdmin: false }),
  );
  expect(mocks.estado).toHaveBeenCalledWith(org);
  expect((await pedir({}, { authorization: "Bearer teste" })).status).toBe(404);
  mocks.papel.mockResolvedValueOnce({
    ok: true,
    org: { orgId: org },
    user: { id: usuario, support: { status: "active" } },
  });
  expect((await pedir()).status).toBe(404);
  expect(mocks.modelo).not.toHaveBeenCalled();
  expect(mocks.limite).not.toHaveBeenCalled();
});
