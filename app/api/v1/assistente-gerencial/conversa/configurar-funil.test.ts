vi.mock("@/lib/assistente-gerencial/studio/modulo", () => ({ assistenteHabilitado: async () => true }));
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PACOTE_PADRAO } from "@/lib/onboarding/pacotes-de-funil";

const mocks = vi.hoisted(() => ({ modelo: vi.fn(), db: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: org }, user: { id: org, idioma: "pt-BR" } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/assistente-gerencial/escolha", () => ({
  escolhaPermitida: async () => "permitida",
}));
vi.mock("@/lib/assistente-gerencial/modelo", () => ({ responderComIaDaEmpresa: mocks.modelo }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.db }));
import { POST } from "./route";

const org = "cccccccc-1111-4000-8000-000000000001";
function pedir(organizacao: string) {
  return POST(
    new NextRequest("http://localhost/api/v1/assistente-gerencial/conversa", {
      method: "POST",
      body: JSON.stringify({
        escolha: { provider: "teste", model: "teste" },
        mensagens: [{ role: "user", content: "Organize meu funil" }],
        configuracao_funil: { organizacao_da_aba: organizacao, quadro: PACOTE_PADRAO.proposta },
      }),
    }),
  );
}
beforeEach(() => vi.resetAllMocks());
it("recusa a organização trocada sem gerar a proposta", async () => {
  expect((await pedir("cccccccc-1111-4000-8000-000000000002")).status).toBe(409);
  expect(mocks.modelo).not.toHaveBeenCalled();
});
it("devolve a pergunta do assistente sem carregar métricas nem executar a proposta", async () => {
  const pergunta = "Quando o cliente pode fechar?";
  mocks.modelo.mockResolvedValue({ result: { text: JSON.stringify({ pergunta }) } });
  const resposta = await pedir(org);
  expect(resposta.status).toBe(200);
  expect((await resposta.json()).data).toEqual({ pergunta });
  expect(mocks.db).not.toHaveBeenCalled();
  expect(mocks.modelo.mock.calls[0]![0]).not.toHaveProperty("tools");
});
