vi.mock("@/lib/assistente-gerencial/studio/modulo", () => ({ assistenteHabilitado: async () => true }));
import { beforeEach, expect, it, vi } from "vitest";
const org = "22222222-2222-4222-8222-222222222222";
const tipo = "33333333-3333-4333-8333-333333333333";
const pessoa = "44444444-4444-4444-8444-444444444444";
const m = vi.hoisted(() => ({ papel: vi.fn(), suporte: vi.fn(), from: vi.fn(), alterar: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.papel }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.suporte }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: m.from }) }));
vi.mock(import("@/lib/agenda/tipos-de-agendamento"), async (original) => ({
  ...(await original()),
  alterarTipoDeAgendamento: m.alterar,
}));
import { POST } from "./route";

function confirmar(empresa = org) {
  return POST(
    new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({
        organizacao_da_proposta: empresa,
        tipo_id: tipo,
        responsavel_id: pessoa,
      }),
    }),
  );
}
function consulta(data: unknown, error: unknown = null) {
  const cadeia = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({ data, error }),
  };
  m.from.mockReturnValueOnce(cadeia);
  return cadeia;
}
beforeEach(() => {
  vi.resetAllMocks();
  m.papel.mockResolvedValue({ ok: true, org: { orgId: org }, user: { id: "operador" } });
  m.alterar.mockResolvedValue({ ok: true, data: { id: tipo } });
});
it("recusa outra organização, suporte de leitura e papel revogado antes da escrita", async () => {
  expect((await confirmar(pessoa)).status).toBe(409);
  m.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await confirmar()).status).toBe(403);
  m.papel.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
  expect((await confirmar()).status).toBe(403);
  expect(m.from).not.toHaveBeenCalled();
});
it("revalida a equipe e recusa membro ausente ou revogado", async () => {
  const equipe = consulta(null);
  expect((await confirmar()).status).toBe(422);
  expect(equipe.eq).toHaveBeenCalledWith("organization_id", org);
  expect(equipe.is).toHaveBeenCalledWith("revoked_at", null);
  expect(m.alterar).not.toHaveBeenCalled();
});
it.each([pessoa, null])("confere a linha após gravar com o ator real (%s)", async (dono) => {
  consulta({ user_id: pessoa });
  const releitura = consulta({ default_owner_user_id: dono });
  const resposta = await confirmar();
  expect((await resposta.json()).data.confirmado).toBe(dono === pessoa);
  expect(m.alterar).toHaveBeenCalledWith(
    expect.anything(),
    { organizationId: org, actor: { type: "user", id: "operador" }, apiTokenId: null },
    { id: tipo, default_owner_user_id: pessoa },
    "ativo_sem_responsavel",
  );
  expect(releitura.eq).toHaveBeenCalledWith("id", tipo);
  expect(releitura.eq).toHaveBeenCalledWith("organization_id", org);
});
